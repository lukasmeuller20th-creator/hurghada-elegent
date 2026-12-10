-- Hurghada Elegant — security update 2 (Dec 2026). Run once in Supabase SQL Editor.
-- Safe to run again. Fixes: fake low prices, cancelling other people's bookings,
-- guessing ticket codes, public discount codes, booking spam.

create extension if not exists pgcrypto with schema extensions;

-- 0) small helper tables (guests cannot read or write them directly)
create table if not exists public.guest_hits (ip text not null, kind text not null, at timestamptz not null default now());
create index if not exists guest_hits_ip_at on public.guest_hits (ip, kind, at);
alter table public.guest_hits enable row level security;
revoke all on public.guest_hits from anon, authenticated;

-- caller IP as seen by Supabase
create or replace function public._caller_ip() returns text language sql stable as $$
  select coalesce(split_part(coalesce(current_setting('request.headers', true)::json->>'x-forwarded-for', ''), ',', 1), '');
$$;

-- list price of a trip: owner's price from the dashboard first, else the base catalogue
create or replace function public._trip_price(p_trip text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(
    nullif((select (data->>'price')::numeric from public.docs where col = 'tripcfg' and id = p_trip), 0),
    ('{"orangebay":35,"speedboat":45,"safari":30,"dive":55,"luxor":75,"cairo":229,"stars":35,"submarine":25}'::jsonb ->> p_trip)::numeric,
    case when exists (select 1 from public.docs where col = 'tripcfg' and id = p_trip) then 0 end,
    case when p_trip in ('cairoroad','cairo2d','alacarte','prestige','familypack','dolphinswim','citytour','horse','hammam','elgouna','giftun','aquarium','airport','dolphinshow','hulahula') then 0 end
  );
$$;

-- 1) guest writes, with price check, owner check and per-IP limits
create or replace function public.guest_put(p_col text, p_id text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare cur jsonb; d jsonb := p_data; recent int; v_ip text := public._caller_ip(); is_bot boolean := false;
  price numeric; a int; c int; floor_total numeric; gift_ok numeric := 0; pts_eur numeric := 0;
  same_owner boolean;
begin
  if p_col not in ('bookings','waitlist','members','gifts','outbox') then raise exception 'not allowed'; end if;
  if p_id !~ '^[A-Za-z0-9_-]{3,40}$' then raise exception 'not allowed'; end if;
  if jsonb_typeof(d) <> 'object' or length(d::text) > 8000 then raise exception 'not allowed'; end if;
  select count(*) into recent from public.docs where col = p_col and updated_at > now() - interval '10 minutes';
  if recent > 300 then raise exception 'too many requests'; end if;

  select data into cur from public.docs where col = p_col and id = p_id;
  if cur is null then
    -- per-IP limit for new records: 8 every 10 minutes, 30 a day
    -- the WhatsApp robot proves itself with a key (only its hash is stored here) and skips the per-IP limit
    is_bot := coalesce(d->>'botKey','') <> '' and encode(extensions.digest(d->>'botKey', 'sha256'), 'hex') = '__BOT_KEY_SHA256__';
    d := d - 'botKey';
    if v_ip <> '' and not is_bot then
      if (select count(*) from public.guest_hits h where h.ip = v_ip and h.kind = p_col and h.at > now() - interval '10 minutes') >= 8
         or (select count(*) from public.guest_hits h where h.ip = v_ip and h.kind = p_col and h.at > now() - interval '1 day') >= 30
      then raise exception 'too many requests'; end if;
      insert into public.guest_hits(ip, kind) values (v_ip, p_col);
      delete from public.guest_hits where at < now() - interval '2 days';
    end if;

    if p_col = 'bookings' then
      a := coalesce((d->>'adults')::int, 0); c := coalesce((d->>'children')::int, 0);
      if a < 1 or a > 60 or c < 0 or c > 60 or coalesce((d->>'infants')::int, 0) not between 0 and 30 then raise exception 'not allowed'; end if;
      price := public._trip_price(d->>'tripId');
      if price is null then raise exception 'not allowed'; end if;
      -- gift card: only counts if the code really exists, is paid and has that balance
      if coalesce((d->>'giftUsed')::numeric, 0) > 0 then
        select least((d->>'giftUsed')::numeric, coalesce((g.data->>'balance')::numeric, 0)) into gift_ok
        from public.docs g where g.col = 'gifts' and g.id = upper(coalesce(d->>'promo','')) and coalesce((g.data->>'unpaid')::boolean, false) = false;
        gift_ok := coalesce(gift_ok, 0);
      end if;
      pts_eur := least(coalesce((d->>'ptsUsed')::numeric, 0) / 20, price * (a + c * 0.5) * 0.2);
      -- lowest honest total: list price − biggest promo/season discount (30% kept) − real gift card − points
      floor_total := greatest(0, round(price * (a + c * 0.5) * 0.3 - gift_ok - pts_eur, 2) - 1);
      if coalesce((d->>'total')::numeric, -1) < floor_total or (d->>'total')::numeric > 100000
         or coalesce((d->>'deposit')::numeric, 0) < 0 or coalesce((d->>'deposit')::numeric, 0) > (d->>'total')::numeric
      then raise exception 'price check failed'; end if;
      d := d || jsonb_build_object('id', p_id, 'status', 'booked', 'collected', false, 'commPaid', false, 'checkedIn', false, 'driver', '', 'car', '', 'listPrice', price);
    elsif p_col = 'gifts' then
      d := d || jsonb_build_object('code', upper(p_id), 'unpaid', true);
    elsif p_col = 'waitlist' then
      d := d || jsonb_build_object('id', p_id, 'status', 'waiting');
    elsif p_col = 'outbox' then
      d := d || jsonb_build_object('id', p_id, 'status', 'queued');
    elsif p_col = 'members' then
      d := d || jsonb_build_object('id', p_id);
    end if;
    insert into public.docs(col, id, data) values (p_col, case when p_col='gifts' then upper(p_id) else p_id end, d);
    return;
  end if;

  if p_col = 'bookings' then
    -- changes only from the booking's owner (same WhatsApp number, last 8 digits)
    same_owner := length(regexp_replace(coalesce(cur->>'phone',''),'\D','','g')) >= 8
      and right(regexp_replace(coalesce(cur->>'phone',''),'\D','','g'),8) = right(regexp_replace(coalesce(d->>'phone',''),'\D','','g'),8);
    if not same_owner then return; end if;
    update public.docs set data = cur
      || case when d->>'status' = 'cancelled' and cur->>'status' in ('booked','confirmed') then jsonb_build_object('status','cancelled') else '{}'::jsonb end
      || case when d ? 'review' and cur->>'status' = 'done' then jsonb_build_object('review', jsonb_build_object(
             'stars', least(5, greatest(1, coalesce((d->'review'->>'stars')::int, 5))),
             'text', left(coalesce(d->'review'->>'text',''), 1000))) else '{}'::jsonb end
      || case when (d->>'photoPack')::boolean is true and coalesce((cur->>'photoPack')::boolean,false) = false
             then jsonb_build_object('photoPack', true, 'total', coalesce((cur->>'total')::numeric,0) + 15) else '{}'::jsonb end,
      updated_at = now()
    where col = p_col and id = p_id;
  elsif p_col = 'gifts' then
    if coalesce((cur->>'unpaid')::boolean,false) then return; end if;
    if (d->>'balance')::numeric >= 0 and (d->>'balance')::numeric < (cur->>'balance')::numeric then
      update public.docs set data = cur || jsonb_build_object('balance', (d->>'balance')::numeric), updated_at = now()
      where col = p_col and id = p_id;
    end if;
  elsif p_col = 'members' then
    if right(regexp_replace(coalesce(cur->>'phone',''),'\D','','g'),8) = right(regexp_replace(coalesce(d->>'phone',''),'\D','','g'),8) then
      update public.docs set data = d || jsonb_build_object('id', p_id), updated_at = now() where col = p_col and id = p_id;
    end if;
  end if;
end $$;

-- 2) opening a ticket: max 10 wrong tries per booking per hour and 30 per IP per hour
create or replace function public.get_booking(p_id text, p_key text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r jsonb; v_ip text := public._caller_ip();
begin
  if (select count(*) from public.guest_hits where kind = 'bk:' || upper(p_id) and at > now() - interval '1 hour') >= 10
     or (v_ip <> '' and (select count(*) from public.guest_hits h where h.ip = v_ip and h.kind like 'bk:%' and h.at > now() - interval '1 hour') >= 30)
  then return null; end if;
  select data into r from public.docs
  where col = 'bookings' and id = upper(p_id)
    and length(coalesce(p_key,'')) = 4
    and right(regexp_replace(coalesce(data->>'phone',''),'\D','','g'), 4) = p_key;
  if r is null then insert into public.guest_hits(ip, kind) values (v_ip, 'bk:' || upper(p_id)); end if;
  return r;
end $$;

-- 3) discount codes: no longer public, checked one code at a time
drop policy if exists "public read catalog" on public.docs;
create policy "public read catalog" on public.docs for select to anon, authenticated
  using (col in ('tripcfg','settings','gallery'));
create or replace function public.get_campaign(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('code', data->>'code', 'discount', data->'discount') from public.docs
  where col = 'campaigns' and length(coalesce(p_code,'')) >= 3 and upper(data->>'code') = upper(p_code) limit 1;
$$;

revoke all on function public.guest_put(text,text,jsonb), public.get_booking(text,text), public.get_campaign(text),
  public._trip_price(text), public._caller_ip() from public;
grant execute on function public.guest_put(text,text,jsonb), public.get_booking(text,text), public.get_campaign(text) to anon, authenticated;
