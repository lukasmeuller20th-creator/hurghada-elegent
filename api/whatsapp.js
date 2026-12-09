// Hurghada Elegant — WhatsApp AI booking agent (official WhatsApp Cloud API).
// New file: nothing else on the site changes. It reads the same trips and writes the same bookings as the website.
//
// Vercel env vars (Settings → Environment Variables):
//   WA_TOKEN            permanent access token (System User) with whatsapp_business_messaging
//   WA_PHONE_ID         Phone number ID from WhatsApp Manager / App dashboard
//   WA_VERIFY_TOKEN     any secret word you type when you connect the webhook in Meta
//   WA_APP_SECRET       App secret (App settings → Basic) — used to check that requests really come from Meta
//   ANTHROPIC_API_KEY   already used by the site chat
//   SUPABASE_SERVICE_KEY  Supabase → Project settings → API → service_role / secret key (server only, never in the page)
//   GROUP_BOT_URL       e.g. https://YOUR-VPS-DOMAIN:8787   (the small group bot on the VPS)
//   GROUP_BOT_SECRET    any long secret word, the same one on the VPS bot
// Optional:
//   WA_FLOW_ID          ID of the published booking form (WhatsApp Flow). Without it the agent asks the details in chat.
//   WA_PICKUP_TEMPLATE  name of the approved pickup template (default: pickup_time)
//   WA_MODEL            Claude model (default: claude-sonnet-5-5)
//   HUMAN_PAUSE_HOURS   how long the robot stays quiet after a person answers from the app (default 12)
//   BIG_GROUP           from how many people a booking goes to a person (default 10)

import crypto from "node:crypto";
import { loadTrips, inLang, SITE } from "./_lib.js";

export const config = { api: { bodyParser: false } };

const SB_URL = "https://menutaudynvwvvebsfkk.supabase.co";
const GRAPH = `https://graph.facebook.com/${process.env.WA_GRAPH_VERSION || "v23.0"}`;
const MODEL = process.env.WA_MODEL || "claude-sonnet-5-5";
const PAUSE_H = +(process.env.HUMAN_PAUSE_HOURS || 12);
const BIG = +(process.env.BIG_GROUP || 10);
const TZ = "Africa/Cairo";

// ---------- small helpers ----------
const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const L2 = l => (l === "en" ? "en" : "fr");
const money = (n, lang) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(".", lang === "en" ? "." : ",")) + " €";
const todayCairo = (plus = 0) => {
  const d = new Date(Date.now() + plus * 864e5);
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
};
const fmtDate = (iso, lang) => {
  try { return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "fr-FR", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(iso + "T12:00:00Z")); }
  catch { return iso; }
};
const T = {
  fr: { book: "Réserver", info: "Plus d'infos", adult: "adulte", kid: "enfant -50%", req: "Prix sur demande", voucher: "Voir mon voucher",
    form: "Réserver", formBody: "Choisissez la date, le nombre de personnes et votre hôtel 👇", menuT: "Nos excursions", menuB: "Choisissez une catégorie 👇", menuBtn: "Voir la liste",
    voice: "Merci pour votre message 🙏 Pouvez-vous l'écrire en texte ? Je réponds tout de suite.", handoff: "Je transmets votre demande à notre conseillère, elle vous répond ici même très vite 🙏",
    thanksPickup: "Parfait, merci ! 🙏 À demain, bonne excursion ! 🌊", err: "Désolé, un petit souci technique. Notre conseillère vous répond ici même très vite 🙏" },
  en: { book: "Book now", info: "More info", adult: "adult", kid: "child -50%", req: "Price on request", voucher: "See my voucher",
    form: "Book", formBody: "Pick the date, number of people and your hotel 👇", menuT: "Our excursions", menuB: "Choose a category 👇", menuBtn: "See the list",
    voice: "Thanks for your message 🙏 Could you type it as text? I'll answer right away.", handoff: "I'm passing your request to our advisor, she'll answer you right here very soon 🙏",
    thanksPickup: "Perfect, thank you! 🙏 See you tomorrow, enjoy your trip! 🌊", err: "Sorry, a small technical issue. Our advisor will answer you right here very soon 🙏" }
};
const CATS = { sea: ["🌊 Mer & îles", "🌊 Sea & islands"], desert: ["🏜️ Désert & safari", "🏜️ Desert & safari"], culture: ["🏛️ Culture & villes", "🏛️ Culture & cities"],
  family: ["👨‍👩‍👧 Famille", "👨‍👩‍👧 Family"], diving: ["🤿 Plongée", "🤿 Diving"], private: ["🛥️ Privé", "🛥️ Private"], wellness: ["💆 Bien-être", "💆 Wellness"], transfer: ["🚐 Transferts", "🚐 Transfers"] };

// ---------- Supabase (server key, docs table used by the site) ----------
// Without SUPABASE_SERVICE_KEY (test mode): conversation memory stays in the function's memory,
// and bookings are saved through the same public route the website uses (guest_put).
const SB_PUBLIC = "sb_publishable_9AOh9WJsEVEAN1GEtE6knA_KL9Vy9cq";
const HAS_SB = () => !!process.env.SUPABASE_SERVICE_KEY;
const MEM = new Map();
const sbH = () => ({ apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`, "content-type": "application/json" });
async function sbGet(col, id) {
  if (!HAS_SB()) return MEM.has(col + "/" + id) ? JSON.parse(JSON.stringify(MEM.get(col + "/" + id))) : null;
  const r = await fetch(`${SB_URL}/rest/v1/docs?col=eq.${encodeURIComponent(col)}&id=eq.${encodeURIComponent(id)}&select=data`, { headers: sbH() });
  if (!r.ok) throw new Error("supabase get " + r.status);
  const a = await r.json(); return a[0] ? a[0].data : null;
}
async function sbPut(col, id, data) {
  if (!HAS_SB()) {
    MEM.set(col + "/" + id, data);
    if (col !== "bookings") return;
    const r = await fetch(`${SB_URL}/rest/v1/rpc/guest_put`, { method: "POST",
      headers: { apikey: SB_PUBLIC, Authorization: `Bearer ${SB_PUBLIC}`, "content-type": "application/json" },
      body: JSON.stringify({ p_col: col, p_id: id, p_data: data }) });
    if (!r.ok) console.error("guest_put", r.status, (await r.text()).slice(0, 200));
    return;
  }
  const r = await fetch(`${SB_URL}/rest/v1/docs?on_conflict=col,id`, { method: "POST", headers: { ...sbH(), Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([{ col, id, data, updated_at: new Date().toISOString() }]) });
  if (!r.ok) throw new Error("supabase put " + r.status + " " + (await r.text()).slice(0, 200));
}
async function sbFind(col, field, value) {
  if (!HAS_SB()) return [...MEM].filter(([k, d]) => k.startsWith(col + "/") && String(d[field]) === String(value)).map(([k, d]) => ({ id: k.split("/")[1], data: d }));
  const r = await fetch(`${SB_URL}/rest/v1/docs?col=eq.${col}&data->>${field}=eq.${encodeURIComponent(value)}&select=id,data&order=updated_at.desc&limit=10`, { headers: sbH() });
  return r.ok ? r.json() : [];
}

// ---------- WhatsApp send ----------
async function wa(body) {
  const r = await fetch(`${GRAPH}/${process.env.WA_PHONE_ID}/messages`, { method: "POST",
    headers: { Authorization: `Bearer ${process.env.WA_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) console.error("wa send error", r.status, JSON.stringify(d).slice(0, 300));
  return d;
}
const sendText = (to, text) => wa({ to, type: "text", text: { body: clip(text, 4000), preview_url: false } });
const sendButtons = (to, body, buttons, header) => wa({ to, type: "interactive", interactive: {
  type: "button", ...(header ? { header } : {}), body: { text: clip(body, 1024) },
  action: { buttons: buttons.slice(0, 3).map(b => ({ type: "reply", reply: { id: clip(b.id, 256), title: clip(b.title, 20) } })) } } });
const sendCta = (to, body, text, url) => wa({ to, type: "interactive", interactive: { type: "cta_url", body: { text: clip(body, 1024) },
  action: { name: "cta_url", parameters: { display_text: clip(text, 20), url } } } });
const markRead = id => wa({ status: "read", message_id: id, typing_indicator: { type: "text" } }).catch(() => null);

async function notifyGroup(text, bookingId = "") {
  if (!process.env.GROUP_BOT_URL) return;
  try {
    await fetch(process.env.GROUP_BOT_URL.replace(/\/$/, "") + "/notify", { method: "POST",
      headers: { "content-type": "application/json", "x-bot-secret": process.env.GROUP_BOT_SECRET || "" },
      body: JSON.stringify({ text, bookingId }) });
  } catch (e) { console.error("group bot unreachable", e.message); }
}

// ---------- trips ----------
let TRIPS = null, TRIPS_AT = 0;
async function trips() { if (!TRIPS || Date.now() - TRIPS_AT > 5 * 60e3) { TRIPS = await loadTrips(); TRIPS_AT = Date.now(); } return TRIPS; }
const tName = (t, lang) => inLang(t, L2(lang)).name;

async function sendTripCard(to, t, lang) {
  const X = inLang(t, L2(lang)), U = T[L2(lang)];
  const price = t.request ? `💬 ${U.req}` : `💶 ${t.price} € / ${U.adult} · ${U.kid}`;
  const body = `*${X.name}*\n${clip(X.short, 420)}\n\n${price}\n⏱ ${t.dur || ""}`;
  const header = t.photos && t.photos[0] ? { type: "image", image: { link: t.photos[0] } } : undefined;
  return sendButtons(to, body, [{ id: "book:" + t.id, title: U.book }, { id: "info:" + t.id, title: U.info }], header);
}
async function sendCategoryList(to, lang) {
  const U = T[L2(lang)], all = await trips();
  const cats = [...new Set(all.map(t => t.cat))].filter(c => CATS[c]).slice(0, 10);
  return wa({ to, type: "interactive", interactive: { type: "list", header: { type: "text", text: U.menuT }, body: { text: U.menuB },
    action: { button: U.menuBtn, sections: [{ title: clip(U.menuT, 24), rows: cats.map(c => ({ id: "cat:" + c, title: clip(CATS[c][lang === "en" ? 1 : 0], 24),
      description: clip(all.filter(t => t.cat === c).map(t => tName(t, lang)).join(" · "), 72) })) }] } } });
}
async function sendCategoryTrips(to, cat, lang) {
  const all = (await trips()).filter(t => t.cat === cat);
  const U = T[L2(lang)];
  return wa({ to, type: "interactive", interactive: { type: "list", body: { text: CATS[cat] ? CATS[cat][lang === "en" ? 1 : 0] : U.menuT },
    action: { button: U.menuBtn, sections: [{ title: clip(U.menuT, 24), rows: all.slice(0, 10).map(t => ({ id: "trip:" + t.id, title: clip(tName(t, lang), 24),
      description: clip((t.request ? U.req : `${t.price} € · ${t.dur || ""}`) + " · " + inLang(t, L2(lang)).short, 72) })) }] } } });
}
async function sendBookingForm(to, t, lang) {
  const U = T[L2(lang)];
  if (!process.env.WA_FLOW_ID) return false;
  await wa({ to, type: "interactive", interactive: { type: "flow", header: { type: "text", text: clip(`${U.form} · ${tName(t, lang)}`, 60) },
    body: { text: U.formBody }, action: { name: "flow", parameters: { flow_message_version: "3", flow_id: process.env.WA_FLOW_ID,
      flow_cta: clip(U.form, 20), flow_token: `book:${t.id}:${Date.now()}`, flow_action: "navigate",
      flow_action_payload: { screen: "BOOKING", data: { trip_id: t.id, trip_name: clip(tName(t, lang), 60),
        price_note: t.request ? "" : `${t.price} € / ${U.adult} · ${U.kid}`, min_date: todayCairo(1), lang: L2(lang) } } } } } });
  return true;
}

// ---------- booking ----------
function newId() { const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; return "TR-" + [...crypto.randomBytes(5)].map(x => A[x % A.length]).join(""); }
async function createBooking(state, waId, profileName, a) {
  const all = await trips(), t = all.find(x => x.id === a.trip_id);
  const lang = L2(a.lang || state.lang);
  if (!t) return { ok: false, error: "unknown trip_id" };
  if (t.request) return { ok: false, error: "price on request: hand over to a person" };
  const adults = Math.max(1, Math.min(50, parseInt(a.adults) || 1)), children = Math.max(0, parseInt(a.children) || 0), infants = Math.max(0, parseInt(a.infants) || 0);
  if (adults + children >= BIG) return { ok: false, error: `group of ${adults + children}: hand over to a person` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date || "") || a.date < todayCairo(1)) return { ok: false, error: "date must be YYYY-MM-DD, from tomorrow (" + todayCairo(1) + ")" };
  if (!String(a.hotel || "").trim()) return { ok: false, error: "hotel missing" };
  const total = Math.round((t.price * adults + t.price * 0.5 * children) * 100) / 100;
  const id = newId(), name = clip(String(a.name || profileName || "").trim() || "Client WhatsApp", 80);
  const b = { id, tripId: t.id, date: a.date, slot: t.time || "", option: "shared", adults, children, infants, addons: [],
    name, phone: "+" + waId, waId, email: "", hotel: clip(a.hotel, 120), zone: "", room: clip(a.room || "", 20), glang: lang === "en" ? "English" : "Français",
    pay: "cash", total, deposit: 0, status: "booked", collected: false, commPaid: false, checkedIn: false, pickup: "", driver: "", car: "",
    ref: "", source: "whatsapp", lang, note: clip(a.note || "", 300), created: new Date().toISOString() };
  await sbPut("bookings", id, b);
  state.bookings = [...(state.bookings || []), id].slice(-10);
  const U = T[lang];
  const msg = lang === "en"
    ? `✅ *Booking confirmed!*\n\n🎫 ${id}\n📍 ${tName(t, lang)}\n📅 ${fmtDate(b.date, lang)}\n👥 ${adults} adult(s)${children ? ` · ${children} child(ren)` : ""}${infants ? ` · ${infants} baby` : ""}\n🏨 ${b.hotel}${b.room ? " · " + b.room : ""}\n💶 Total: ${money(total, "en")} — cash at pickup\n\nWe'll send your pickup time the evening before. Free cancellation up to 24 h before.`
    : `✅ *Réservation confirmée !*\n\n🎫 ${id}\n📍 ${tName(t, lang)}\n📅 ${fmtDate(b.date, lang)}\n👥 ${adults} adulte(s)${children ? ` · ${children} enfant(s)` : ""}${infants ? ` · ${infants} bébé(s)` : ""}\n🏨 ${b.hotel}${b.room ? " · " + b.room : ""}\n💶 Total : ${money(total, "fr")} — paiement en espèces à la prise en charge\n\nL'heure de prise en charge vous sera envoyée la veille au soir. Annulation gratuite jusqu'à 24 h avant.`;
  await sendCta(waId, msg, U.voucher, `${SITE}/#pass-${id}`);
  await notifyGroup([`🆕 حجز واتساب ${id}`, `👤 ${name} · +${waId}`, `🚤 ${tName(t, "en")} · ${b.date}`, `🏨 ${b.hotel}${b.room ? " " + b.room : ""}`,
    `👥 ${adults}+${children}${infants ? "+" + infants + " INF" : ""} · 💶 €${total} كاش`, `🗣️ ${b.glang}`, `↩️ رد على الرسالة دي بميعاد البيك أب (مثلاً 07:30)`].join("\n"), id);
  return { ok: true, id, total, sent_confirmation_to_customer: true };
}
async function handOff(state, waId, profileName, reason, lang) {
  state.pausedUntil = Date.now() + PAUSE_H * 3600e3;
  await sendText(waId, T[L2(lang)].handoff);
  await notifyGroup(`🙋 عميل محتاج حد يرد عليه\n👤 ${profileName || ""} · +${waId}\n📝 ${reason}\n➡️ ردي عليه من أبلكيشن واتساب بيزنس على رقم الشركة`);
  return { ok: true, robot_paused_hours: PAUSE_H };
}

// ---------- Claude agent ----------
const TOOLS = [
  { name: "show_trip_cards", description: "Send 1 to 4 trip cards (photo, short text, price, buttons 'Book' and 'More info'). Use when the guest asks what you offer, or for suggestions.",
    input_schema: { type: "object", properties: { trip_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 4 } }, required: ["trip_ids"] } },
  { name: "show_categories", description: "Send the full menu of excursion categories as a list the guest can tap.", input_schema: { type: "object", properties: {} } },
  { name: "open_booking_form", description: "Send the in-WhatsApp booking form for one trip. Returns form_sent=false if no form is configured: then ask the missing details yourself in chat.",
    input_schema: { type: "object", properties: { trip_id: { type: "string" } }, required: ["trip_id"] } },
  { name: "create_booking", description: "Create a confirmed booking once you have ALL details and the guest said yes to the summary. Sends the confirmation and voucher to the guest automatically.",
    input_schema: { type: "object", properties: { trip_id: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" }, adults: { type: "integer" }, children: { type: "integer", description: "4-11 years, 50% price" },
      infants: { type: "integer", description: "0-3 years, free" }, hotel: { type: "string" }, room: { type: "string" }, name: { type: "string" }, note: { type: "string" } },
      required: ["trip_id", "date", "adults", "hotel", "name"] } },
  { name: "hand_over", description: "Pass the conversation to a human advisor (complaint, special request, group of " + BIG + "+ people, price-on-request trip, guest asks for a person, or anything you cannot do).",
    input_schema: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] } },
  { name: "send_buttons", description: "Send a short message with up to 3 quick-reply buttons (titles max 20 characters).",
    input_schema: { type: "object", properties: { text: { type: "string" }, buttons: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 } }, required: ["text", "buttons"] } }
];

async function systemPrompt(lang) {
  const all = await trips();
  const cat = all.map(t => { const X = inLang(t, "fr"); return `${t.id}: ${X.name} | ${t.cat} | ${t.request ? "PRICE ON REQUEST" : t.price + " €/adult"} | ${t.dur || ""} | ${clip(X.short, 160)}`; }).join("\n");
  return `You are the WhatsApp booking assistant of Hurghada Elegant, an excursion agency in Hurghada, Egypt, for French-speaking guests.
Today is ${todayCairo()} (Cairo time). Bookings are possible from ${todayCairo(1)}.
LANGUAGE: answer in French by default. If the guest writes in English, answer in English. Any other language: answer in English. Use "vous". Warm, elegant, short (max ~70 words per message, WhatsApp style, a few emojis, *bold* with single asterisks).
WHAT WE PROMISE: guide francophone, hotel pickup included, fixed price with no haggling, pay cash at pickup (no online payment), free cancellation up to 24 h before.
PRICES: adults = catalogue price. Children 4-11 = 50%. Babies 0-3 = free. Never invent trips, prices, times or policies. Only the catalogue below.
PICKUP TIME: never give one. Say it is sent the evening before.
BOOKING: when the guest wants a trip, call open_booking_form. If it returns form_sent=false, collect in chat: date, adults, children (ages), hotel (+room if they want), full name. Then show a short summary with the total and ask to confirm with send_buttons (e.g. "Confirmer" / "Modifier"). Only after a clear yes call create_booking. After create_booking succeeds, don't repeat the details: the guest already got them.
HAND OVER (call hand_over, then stop): complaint or problem, special/private request, group of ${BIG}+ people, PRICE ON REQUEST trips, guest wants to talk to a person, same-day booking, anything you are unsure about.
When the guest asks what we offer, prefer show_trip_cards with 3-4 matching trips or show_categories.
CATALOGUE (id: name | type | price | duration | description):
${cat}`;
}

async function claude(system, messages) {
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL, max_tokens: 700, system, tools: TOOLS, messages }) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error?.message || "anthropic " + r.status);
  return d;
}

function detectLang(state, userText) {
  if (!userText || userText.startsWith("[")) return;
  const fr = /\b(bonjour|bonsoir|merci|je|vous|oui|salut|est-ce|excursions?|réserver|combien)\b/i.test(userText);
  const en = /\b(hello|hi|thanks|thank|please|the|you|want|book|how much|trip)\b/i.test(userText);
  if (fr) state.lang = "fr"; else if (en) state.lang = "en";
}

// Menu mode: used when ANTHROPIC_API_KEY is not set. Buttons, lists and trip cards, no free conversation.
async function menuReply(state, waId, profileName, text, id) {
  detectLang(state, text);
  const lang = L2(state.lang), all = await trips();
  const M = lang === "en"
    ? { hi: "Hello 👋 Welcome to *Hurghada Elegant*!\nExcursions in the Red Sea and the desert, hotel pickup included, cash at pickup.\nWhat would you like?", trips: "🌊 Our excursions", prices: "💶 Our prices", human: "👤 Talk to us",
        book: n => `Great choice: *${n}* 🙌\nSend us the *date*, the *number of adults and children* and your *hotel*. Our advisor confirms right away here.`, pricesT: "💶 *Our prices* (per adult · children 4-11: -50%)" }
    : { hi: "Bonjour 👋 Bienvenue chez *Hurghada Elegant* !\nExcursions en mer Rouge et dans le désert, *100% en français*, prise en charge à l'hôtel, paiement en espèces sur place.\nQue souhaitez-vous ?", trips: "🌊 Nos excursions", prices: "💶 Nos prix", human: "👤 Un conseiller",
        book: n => `Excellent choix : *${n}* 🙌\nEnvoyez-nous la *date*, le *nombre d'adultes et d'enfants* et votre *hôtel*. Notre conseillère confirme tout de suite ici.`, pricesT: "💶 *Nos prix* (par adulte · enfants 4-11 ans : -50 %)" };
  const tr = x => all.find(t => t.id === x);
  if (id === "menu:trips") return sendCategoryList(waId, lang);
  if (id === "menu:prices") {
    const lines = all.filter(t => !t.request).slice(0, 15).map(t => `• ${tName(t, lang)} — *${t.price} €*`).join("\n");
    return sendButtons(waId, clip(M.pricesT + "\n\n" + lines, 1000), [{ id: "menu:trips", title: M.trips }, { id: "menu:human", title: M.human }]);
  }
  if (id === "menu:human") return handOff(state, waId, profileName, "طلب يكلم حد (وضع القايمة)", lang);
  if (id.startsWith("info:") && tr(id.slice(5))) {
    const t = tr(id.slice(5)), X = inLang(t, lang);
    const hi = (X.hi || []).slice(0, 5).map(h => "✔️ " + h).join("\n");
    return sendButtons(waId, clip(`*${X.name}*\n${X.short}\n\n${hi}\n\n⏱ ${t.dur || ""}${t.request ? "" : `\n💶 ${t.price} €`}`, 1000),
      [{ id: "book:" + t.id, title: T[lang].book }, { id: "menu:trips", title: M.trips }]);
  }
  if (id.startsWith("book:") && tr(id.slice(5))) {
    await sendText(waId, M.book(tName(tr(id.slice(5)), lang)));
    state.pausedUntil = Date.now() + PAUSE_H * 3600e3;
    return notifyGroup(`🙋 عميل عايز يحجز: ${tName(tr(id.slice(5)), "en")}\n👤 ${profileName || ""} · +${waId}\n➡️ ردي عليه وكمّلي الحجز`);
  }
  return sendButtons(waId, M.hi, [{ id: "menu:trips", title: M.trips }, { id: "menu:prices", title: M.prices }, { id: "menu:human", title: M.human }]);
}

async function runAgent(state, waId, profileName, userText) {
  detectLang(state, userText);
  const lang = state.lang || "fr";
  state.history = [...(state.history || []), { role: "user", content: userText }].slice(-20);
  while (state.history.length && state.history[0].role !== "user") state.history.shift();
  const msgs = [];
  for (const m of state.history) { // merge turns of the same role (the API wants user/assistant alternating)
    if (msgs.length && msgs[msgs.length - 1].role === m.role) msgs[msgs.length - 1].content += "\n" + m.content;
    else msgs.push({ role: m.role, content: m.content });
  }
  const system = await systemPrompt(lang);
  const notes = [];
  for (let step = 0; step < 5; step++) {
    const d = await claude(system, msgs);
    msgs.push({ role: "assistant", content: d.content });
    const texts = d.content.filter(c => c.type === "text").map(c => c.text.trim()).filter(Boolean);
    const uses = d.content.filter(c => c.type === "tool_use");
    // send any text the model wrote before its tools
    for (const tx of texts) { await sendText(waId, tx); notes.push(tx); }
    if (!uses.length || d.stop_reason !== "tool_use") break;
    const results = [];
    let stop = false;
    for (const u of uses) {
      let out;
      try {
        const all = await trips();
        if (u.name === "show_trip_cards") {
          const ids = (u.input.trip_ids || []).filter(id => all.find(t => t.id === id)).slice(0, 4);
          for (const id of ids) await sendTripCard(waId, all.find(t => t.id === id), state.lang);
          out = { sent: ids }; notes.push(`[cartes envoyées: ${ids.join(", ")}]`);
        } else if (u.name === "show_categories") { await sendCategoryList(waId, state.lang); out = { sent: true }; notes.push("[menu des catégories envoyé]"); }
        else if (u.name === "open_booking_form") {
          const t = all.find(x => x.id === u.input.trip_id);
          if (!t) out = { error: "unknown trip_id" };
          else if (t.request) out = { error: "PRICE ON REQUEST trip: call hand_over" };
          else { const sent = await sendBookingForm(waId, t, state.lang); out = { form_sent: sent }; if (sent) { notes.push(`[formulaire envoyé: ${t.id}]`); stop = true; } }
        } else if (u.name === "create_booking") {
          out = await createBooking(state, waId, profileName, { ...u.input, lang: state.lang });
          if (out.ok) { notes.push(`[réservation créée ${out.id}, total ${out.total} €, confirmation envoyée]`); stop = true; }
        } else if (u.name === "hand_over") { out = await handOff(state, waId, profileName, u.input.reason, state.lang); notes.push("[transmis à une conseillère]"); stop = true; }
        else if (u.name === "send_buttons") {
          await sendButtons(waId, u.input.text, (u.input.buttons || []).map((b, i) => ({ id: "btn:" + i + ":" + clip(b, 20), title: b })));
          out = { sent: true }; notes.push(u.input.text + " [" + u.input.buttons.join(" | ") + "]"); stop = true;
        } else out = { error: "unknown tool" };
      } catch (e) { out = { error: String(e.message || e) }; }
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out) });
    }
    msgs.push({ role: "user", content: results });
    if (stop) break;
  }
  if (notes.length) state.history.push({ role: "assistant", content: notes.join("\n") });
  state.history = state.history.slice(-20);
}

// ---------- incoming ----------
async function handleMessage(m, contact) {
  const waId = m.from, profileName = contact?.profile?.name || "";
  const state = (await sbGet("wa", waId)) || { waId, lang: "fr", history: [], seen: [] };
  if ((state.seen || []).includes(m.id)) return; // Meta retry
  state.seen = [...(state.seen || []), m.id].slice(-30);
  state.name = state.name || profileName;
  state.last = Date.now();

  let text = "";
  if (m.type === "text") text = m.text.body;
  else if (m.type === "interactive" && m.interactive.type === "button_reply") text = "[bouton] " + m.interactive.button_reply.title + " {" + m.interactive.button_reply.id + "}";
  else if (m.type === "interactive" && m.interactive.type === "list_reply") text = "[liste] " + m.interactive.list_reply.title + " {" + m.interactive.list_reply.id + "}";
  else if (m.type === "interactive" && m.interactive.type === "nfm_reply") text = "[form]";
  else if (m.type === "button") text = "[bouton] " + (m.button.text || "") + " {" + (m.button.payload || "") + "}";
  else if (m.type === "location") text = `[position] ${m.location.name || ""} ${m.location.address || ""}`.trim();
  else text = "";

  const paused = state.pausedUntil && Date.now() < state.pausedUntil;
  if (paused) { // a person is handling this guest: just remember the message
    if (text) state.history = [...(state.history || []), { role: "user", content: text }].slice(-20);
    await sbPut("wa", waId, state); return;
  }
  await markRead(m.id);
  try {
    const all = await trips();
    const id = (m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || m.button?.payload || "");
    // deterministic shortcuts (fast, no AI)
    if (m.type === "interactive" && m.interactive.type === "nfm_reply") {
      const f = JSON.parse(m.interactive.nfm_reply.response_json || "{}");
      const out = await createBooking(state, waId, profileName, { trip_id: f.trip_id, date: f.date, adults: f.adults, children: f.children, infants: f.infants,
        hotel: f.hotel, room: f.room, name: f.name, lang: f.lang || state.lang });
      if (!out.ok) await runAgent(state, waId, profileName, `[formulaire reçu mais refusé: ${out.error}] ${JSON.stringify(f)}`);
      else state.history = [...(state.history || []), { role: "user", content: "[formulaire de réservation envoyé]" }, { role: "assistant", content: `[réservation créée ${out.id}, total ${out.total} €, confirmation envoyée]` }].slice(-20);
    } else if (id.startsWith("book:") && all.find(t => t.id === id.slice(5)) && !all.find(t => t.id === id.slice(5)).request && process.env.WA_FLOW_ID) {
      await sendBookingForm(waId, all.find(t => t.id === id.slice(5)), state.lang);
      state.history = [...(state.history || []), { role: "user", content: text }, { role: "assistant", content: `[formulaire envoyé: ${id.slice(5)}]` }].slice(-20);
    } else if (id.startsWith("cat:")) {
      await sendCategoryTrips(waId, id.slice(4), state.lang);
      state.history = [...(state.history || []), { role: "user", content: text }, { role: "assistant", content: `[liste envoyée: ${id.slice(4)}]` }].slice(-20);
    } else if (id.startsWith("trip:") && all.find(t => t.id === id.slice(5))) {
      await sendTripCard(waId, all.find(t => t.id === id.slice(5)), state.lang);
      state.history = [...(state.history || []), { role: "user", content: text }, { role: "assistant", content: `[carte envoyée: ${id.slice(5)}]` }].slice(-20);
    } else if (m.type === "button" && /confirm/i.test(id + " " + (m.button?.text || ""))) {
      const bk = (await sbFind("bookings", "waId", waId)).map(x => x.data).filter(b => b.pickup && b.date >= todayCairo() && b.status !== "cancelled")
        .sort((a, b) => a.date.localeCompare(b.date))[0];
      if (bk) { await sbPut("bookings", bk.id, { ...bk, pickupConfirmed: true }); await notifyGroup(`✅ العميل أكّد ميعاد البيك أب\n${bk.id} · ${bk.name} · ${bk.pickup}`, bk.id); }
      await sendText(waId, T[L2(state.lang)].thanksPickup);
    } else if (!text) {
      await sendText(waId, T[L2(state.lang)].voice);
    } else if (!process.env.ANTHROPIC_API_KEY) {
      await menuReply(state, waId, profileName, text, id);
    } else {
      await runAgent(state, waId, profileName, text);
    }
  } catch (e) {
    console.error("agent error", e);
    await sendText(waId, T[L2(state.lang)].err);
    await notifyGroup(`⚠️ الروبوت وقع في رسالة من +${waId}: ${String(e.message || e).slice(0, 150)}\nردي عليه من الأبلكيشن`);
    state.pausedUntil = Date.now() + PAUSE_H * 3600e3;
  }
  await sbPut("wa", waId, state);
}

// A person answered from the WhatsApp Business app (coexistence): robot stays quiet for this guest
async function handleEcho(e) {
  const waId = e.to; if (!waId) return;
  const state = (await sbGet("wa", waId)) || { waId, lang: "fr", history: [], seen: [] };
  state.pausedUntil = Date.now() + PAUSE_H * 3600e3;
  const tx = e.text?.body || (e.type ? `[${e.type}]` : "");
  if (tx) state.history = [...(state.history || []), { role: "assistant", content: "[conseillère] " + tx }].slice(-20);
  await sbPut("wa", waId, state);
}

// Ops replied with a pickup time in the group → tell the guest
async function pickup(req, res, body) {
  if (!process.env.GROUP_BOT_SECRET || req.headers["x-bot-secret"] !== process.env.GROUP_BOT_SECRET) return res.status(403).json({ error: "forbidden" });
  const { id = "", time = "" } = body;
  if (!/^TR-[A-Z0-9]{3,10}$/.test(id) || !/^\d{1,2}:\d{2}$/.test(time)) return res.status(400).json({ error: "bad request" });
  const b = await sbGet("bookings", id);
  if (!b) return res.status(404).json({ error: "not found" });
  const hhmm = time.padStart(5, "0");
  await sbPut("bookings", id, { ...b, pickup: hhmm });
  if (!b.waId) return res.status(200).json({ ok: true, whatsapp: false });
  const lang = L2(b.lang), t = (await trips()).find(x => x.id === b.tripId);
  const params = [b.name || "", t ? tName(t, lang) : b.tripId, fmtDate(b.date, lang), hhmm].map(text => ({ type: "text", text: clip(text, 60) }));
  const d = await wa({ to: b.waId, type: "template", template: { name: process.env.WA_PICKUP_TEMPLATE || "pickup_time", language: { code: lang === "en" ? "en" : "fr" },
    components: [{ type: "body", parameters: params }] } });
  return res.status(200).json({ ok: !d.error, sent: d.messages ? true : false, error: d.error?.message });
}

// Raw body is needed to check Meta's signature. Read the stream without touching req.body first.
async function rawBody(req) {
  if (!req.readableEnded) {
    const chunks = [];
    try { for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c); } catch {}
    if (chunks.length) return Buffer.concat(chunks).toString("utf8");
  }
  const b = req.body;
  if (typeof b === "string") return b;
  if (Buffer.isBuffer(b)) return b.toString("utf8");
  return b ? JSON.stringify(b) : "";
}

export default async function handler(req, res) {
  // Meta webhook check
  if (req.method === "GET") {
    const q = req.query || {};
    if (q["hub.mode"] === "subscribe" && q["hub.verify_token"] && q["hub.verify_token"] === process.env.WA_VERIFY_TOKEN) return res.status(200).send(q["hub.challenge"]);
    return res.status(403).send("forbidden");
  }
  if (req.method !== "POST") return res.status(405).end();
  const raw = await rawBody(req);
  let body = {}; try { body = JSON.parse(raw || "{}"); } catch { return res.status(400).end(); }
  if ((req.query || {}).action === "pickup") return pickup(req, res, body);

  // only accept requests signed by Meta
  const sig = String(req.headers["x-hub-signature-256"] || "");
  const good = "sha256=" + crypto.createHmac("sha256", process.env.WA_APP_SECRET || "").update(raw).digest("hex");
  if (!process.env.WA_APP_SECRET || sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) {
    console.error("bad signature: check WA_APP_SECRET (App settings → Basic → App secret)");
    return res.status(401).end();
  }

  try {
    for (const entry of body.entry || []) for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (ch.field === "messages") {
        if (v.metadata?.phone_number_id && process.env.WA_PHONE_ID && v.metadata.phone_number_id !== process.env.WA_PHONE_ID) continue;
        for (const m of v.messages || []) await handleMessage(m, (v.contacts || []).find(c => c.wa_id === m.from) || (v.contacts || [])[0]);
      } else if (ch.field === "smb_message_echoes") {
        for (const e of v.message_echoes || []) await handleEcho(e);
      }
    }
  } catch (e) { console.error("webhook error", e); }
  return res.status(200).json({ ok: true });
}
