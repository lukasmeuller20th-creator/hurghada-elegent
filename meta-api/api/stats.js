// GET /api/stats?days=7|30
// Reads Facebook page, Instagram and ad-account numbers, then writes a plain
// Egyptian-Arabic analysis with recommendations. Read-only: changes nothing.
import { authed, send, cfg, gget, soft, findAssets, plainError } from "./_meta.js";

const RESULT_TYPES = [
  ["onsite_conversion.messaging_conversation_started_7d", "محادثة واتساب/ماسنجر"],
  ["lead", "عميل محتمل"],
  ["offsite_conversion.fb_pixel_purchase", "حجز من الموقع"],
  ["landing_page_view", "زيارة للموقع"],
  ["link_click", "ضغطة على اللينك"],
  ["post_engagement", "تفاعل"]
];
const ymd = d => d.toISOString().slice(0, 10);
const num = x => (x == null || x === "" ? 0 : Number(x) || 0);

function pickResult(actions) {
  const a = Object.fromEntries((actions || []).map(x => [x.action_type, num(x.value)]));
  for (const [k, label] of RESULT_TYPES) if (a[k] > 0) return { type: k, label, count: a[k] };
  return { type: "", label: "نتيجة", count: 0 };
}

function row(r) {
  const res = pickResult(r.actions);
  const spend = num(r.spend);
  return {
    id: r.campaign_id || "", name: r.campaign_name || "الحساب كله",
    spend, impressions: num(r.impressions), reach: num(r.reach), clicks: num(r.inline_link_clicks || r.clicks),
    ctr: num(r.inline_link_click_ctr || r.ctr), cpc: num(r.cost_per_inline_link_click || r.cpc), frequency: num(r.frequency),
    result: res, cpr: res.count ? spend / res.count : null
  };
}

async function igInsights(igId, token, since, until, notes) {
  const out = {};
  for (const m of ["reach", "profile_views", "accounts_engaged", "total_interactions", "views"]) {
    const r = await soft(() => gget(`/${igId}/insights`, { metric: m, period: "day", metric_type: "total_value", since, until }, token), notes, "إنستجرام " + m);
    const v = r?.data?.[0]?.total_value?.value;
    if (v != null) out[m] = num(v);
  }
  return out;
}

async function pageInsights(pageId, token, since, until, notes) {
  const out = {};
  for (const m of ["page_impressions_unique", "page_post_engagements", "page_views_total", "page_media_view", "page_follows"]) {
    const r = await soft(() => gget(`/${pageId}/insights`, { metric: m, period: "day", since, until }, token), null, "");
    const vals = r?.data?.[0]?.values;
    if (vals?.length) out[m] = m === "page_follows" ? num(vals.at(-1).value) : vals.reduce((s, v) => s + num(v.value), 0);
  }
  if (!Object.keys(out).length) notes.push("فيسبوك: Meta مرجعتش أرقام للصفحة (ممكن صلاحية read_insights ناقصة).");
  return out;
}

function analyze({ days, cur, prev, camps, currency, ig, igPrev, page, top }) {
  const A = [], money = v => `${v.toFixed(v < 10 ? 2 : 0)} ${currency}`;
  if (cur) {
    if (cur.spend === 0) A.push({ k: "tip", t: `مفيش صرف على الإعلانات آخر ${days} يوم. لو عايز حجوزات من برة، ابدأ بإعلان واحد بميزانية صغيرة.` });
    else {
      A.push({ k: "info", t: `صرفنا ${money(cur.spend)} آخر ${days} يوم، ووصلنا لـ ${cur.reach.toLocaleString("en")} شخص، وجبنا ${cur.result.count} ${cur.result.label}${cur.cpr ? ` بتكلفة ${money(cur.cpr)} للواحدة` : ""}.` });
      if (prev && prev.cpr && cur.cpr) {
        const ch = (cur.cpr - prev.cpr) / prev.cpr * 100;
        if (ch > 20) A.push({ k: "bad", t: `تكلفة النتيجة غليت ${ch.toFixed(0)}% عن الفترة اللي قبلها. غالبًا الإعلانات قدمت أو الجمهور زهق، جرّب صور أو فيديو جديد.` });
        else if (ch < -15) A.push({ k: "good", t: `تكلفة النتيجة نزلت ${Math.abs(ch).toFixed(0)}% عن الفترة اللي قبلها. كمّل على نفس الخط.` });
      }
      if (cur.ctr && cur.ctr < 0.8) A.push({ k: "warn", t: `نسبة الضغط ${cur.ctr.toFixed(2)}% وده قليل (المعقول فوق 1%). أول ثانيتين في الفيديو وأول سطر في الكلام محتاجين يتغيروا، وحط السعر باليورو واضح.` });
    }
  }
  const live = camps.filter(c => c.spend > 0);
  if (live.length > 1) {
    const withRes = live.filter(c => c.cpr);
    if (withRes.length) {
      const best = withRes.reduce((a, b) => (a.cpr <= b.cpr ? a : b));
      A.push({ k: "good", t: `أحسن حملة: «${best.name}»، النتيجة فيها بـ ${money(best.cpr)}. ممكن تزوّد ميزانيتها 20% بس، مش أكتر مرة واحدة.` });
    }
    for (const c of live) {
      if (!c.result.count && c.spend >= (currency === "EGP" ? 300 : 10)) A.push({ k: "bad", t: `«${c.name}» صرفت ${money(c.spend)} ومجابتش أي نتيجة. أنصح نوقفها أو نغيّر الإعلان فيها.` });
      else if (c.frequency > 3.5) A.push({ k: "warn", t: `«${c.name}» نفس الناس شافتها ${c.frequency.toFixed(1)} مرة. الجمهور زهق، غيّر الإعلان أو وسّع الجمهور.` });
    }
  }
  if (ig && Object.keys(ig).length) {
    if (ig.reach != null && igPrev?.reach) {
      const ch = (ig.reach - igPrev.reach) / igPrev.reach * 100;
      A.push({ k: ch >= 0 ? "good" : "warn", t: `وصول إنستجرام ${ch >= 0 ? "زاد" : "قل"} ${Math.abs(ch).toFixed(0)}% عن الفترة اللي قبلها (${ig.reach.toLocaleString("en")} شخص).` });
    }
    if (ig.profile_views != null && ig.reach) {
      const r = ig.profile_views / ig.reach * 100;
      if (r < 2) A.push({ k: "tip", t: `قليل من اللي بيشوفونا بيدخلوا البروفايل (${r.toFixed(1)}%). حط في البايو سعر يبدأ من وزرار واتساب واضح، وثبّت 3 ريلز بأسعار.` });
    }
  }
  if (top) A.push({ k: "tip", t: `أحسن بوست على إنستجرام الفترة دي (${top.likes} لايك و${top.comments} كومنت): «${(top.caption || "").slice(0, 60)}». اعمل زيه، أو حوّله لإعلان.` });
  if (!A.length) A.push({ k: "info", t: "لسه مفيش أرقام كفاية نحللها. أول ما يبقى فيه صرف أو بوستات هتظهر التوصيات هنا." });
  return A;
}

export default async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "method" });
  if (!authed(req, res)) return;
  const days = Number(req.query?.days) === 30 ? 30 : 7;
  const notes = [], c = cfg();
  const now = new Date(), end = new Date(now - 864e5), start = new Date(now - days * 864e5), pStart = new Date(now - 2 * days * 864e5), pEnd = new Date(now - (days + 1) * 864e5);
  const tr = { since: ymd(start), until: ymd(end) }, ptr = { since: ymd(pStart), until: ymd(pEnd) };
  const unix = d => Math.floor(d / 1000);
  try {
    const assets = await soft(findAssets, notes, "الصفحات");
    const page = assets?.page || null, igId = assets?.igId || "";
    const pTok = page?.access_token;

    const F = "campaign_id,campaign_name,spend,impressions,reach,clicks,inline_link_clicks,ctr,inline_link_click_ctr,cpc,cost_per_inline_link_click,frequency,actions";
    let account = null, cur = null, prev = null, camps = [], currency = "";
    if (c.act) {
      account = await soft(() => gget(`/${c.act}`, { fields: "name,currency,account_status,amount_spent" }), notes, "حساب الإعلانات");
      currency = account?.currency || "";
      const [a, b, k] = await Promise.all([
        soft(() => gget(`/${c.act}/insights`, { fields: F.replace("campaign_id,campaign_name,", ""), time_range: tr }), notes, "إعلانات الفترة"),
        soft(() => gget(`/${c.act}/insights`, { fields: F.replace("campaign_id,campaign_name,", ""), time_range: ptr }), notes, "إعلانات الفترة اللي قبلها"),
        soft(() => gget(`/${c.act}/insights`, { level: "campaign", fields: F, time_range: tr, limit: 100, sort: "spend_descending" }), notes, "الحملات")
      ]);
      cur = a?.data?.[0] ? row(a.data[0]) : (a ? row({}) : null);
      prev = b?.data?.[0] ? row(b.data[0]) : null;
      camps = (k?.data || []).map(row);
    } else notes.push("حساب الإعلانات: حط META_AD_ACCOUNT في إعدادات Vercel (الرقم اللي بيبدأ بـ act_).");

    let pageInfo = null, pageIns = {}, igInfo = null, ig = {}, igPrev = {}, posts = [], top = null;
    if (page) {
      pageInfo = await soft(() => gget(`/${page.id}`, { fields: "name,fan_count,followers_count,link" }, pTok), notes, "صفحة فيسبوك");
      pageIns = await pageInsights(page.id, pTok, unix(start), unix(now), notes);
    } else notes.push("صفحة فيسبوك: المفتاح مش شايف أي صفحة. اتأكد إن الصفحة متضافة للـ System user.");
    if (igId) {
      igInfo = await soft(() => gget(`/${igId}`, { fields: "username,followers_count,media_count" }), notes, "إنستجرام");
      ig = await igInsights(igId, null, unix(start), unix(now), notes);
      igPrev = await igInsights(igId, null, unix(pStart), unix(start), []);
      const m = await soft(() => gget(`/${igId}/media`, { fields: "caption,like_count,comments_count,timestamp,media_type,permalink", limit: 25 }), notes, "بوستات إنستجرام");
      posts = (m?.data || []).filter(p => new Date(p.timestamp) >= start).map(p => ({ caption: p.caption || "", likes: num(p.like_count), comments: num(p.comments_count), type: p.media_type, url: p.permalink, at: p.timestamp }));
      top = posts.slice().sort((a, b) => b.likes + 3 * b.comments - (a.likes + 3 * a.comments))[0] || null;
    } else if (page) notes.push("إنستجرام: مش لاقي حساب إنستجرام بيزنس مربوط بالصفحة.");

    const analysis = analyze({ days, cur, prev, camps, currency: currency || "", ig, igPrev, page: pageIns, top });
    send(res, 200, {
      days, range: tr, at: new Date().toISOString(),
      account: account ? { id: c.act, name: account.name, currency, status: account.account_status } : null,
      totals: cur, previous: prev, campaigns: camps,
      page: pageInfo ? { id: page.id, name: pageInfo.name, fans: pageInfo.fan_count, followers: pageInfo.followers_count, ...pageIns } : null,
      instagram: igInfo ? { id: igId, username: igInfo.username, followers: igInfo.followers_count, media: igInfo.media_count, ...ig } : null,
      posts: posts.slice(0, 10), analysis, notes
    });
  } catch (e) {
    console.error("stats failed", e);
    send(res, 502, { error: "meta", msg: plainError(e) });
  }
}
