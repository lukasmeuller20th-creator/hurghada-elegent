// Shared helpers: password check and Meta Graph API calls.
// The Meta token lives only in Vercel's environment settings (META_TOKEN),
// never in this code, the page, or the browser.
import { timingSafeEqual, createHash } from "node:crypto";

export const V = process.env.META_API_VERSION || "v24.0";
const G = `https://graph.facebook.com/${V}`;

export function cfg() {
  const token = (process.env.META_TOKEN || "").trim();
  let act = (process.env.META_AD_ACCOUNT || "").trim();
  if (act && !act.startsWith("act_")) act = "act_" + act.replace(/\D/g, "");
  return { token, act, pageId: (process.env.META_PAGE_ID || "").trim(), igId: (process.env.META_IG_ID || "").trim() };
}

const h = s => createHash("sha256").update(String(s)).digest();
export function authed(req, res) {
  const pw = process.env.OFFICE_PASSWORD || "";
  if (pw.length < 8) { send(res, 500, { error: "setup", msg: "حط OFFICE_PASSWORD في إعدادات Vercel (8 حروف على الأقل)." }); return false; }
  const got = req.headers["x-office-key"] || "";
  if (!timingSafeEqual(h(got), h(pw))) { send(res, 401, { error: "auth", msg: "كلمة السر غلط." }); return false; }
  const c = cfg();
  if (!c.token) { send(res, 500, { error: "setup", msg: "حط META_TOKEN في إعدادات Vercel." }); return false; }
  return true;
}

export function send(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

export class MetaError extends Error {
  constructor(e, status) { super(e?.message || "Meta error"); this.meta = e || {}; this.status = status; }
}

// GET from Graph. token defaults to the system-user token.
export async function gget(path, params = {}, token) {
  const u = new URL(G + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") u.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  u.searchParams.set("access_token", token || cfg().token);
  const r = await fetch(u, { headers: { Accept: "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new MetaError(j.error, r.status);
  return j;
}

// POST to Graph (form-encoded, as Meta expects).
export async function gpost(path, params = {}, token) {
  const b = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") b.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  b.set("access_token", token || cfg().token);
  const r = await fetch(G + path, { method: "POST", body: b });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new MetaError(j.error, r.status);
  return j;
}

// Run without throwing; returns null on failure and records why.
export async function soft(fn, notes, label) {
  try { return await fn(); } catch (e) { if (Array.isArray(notes)) notes.push(label + ": " + plainError(e)); return null; }
}

export function plainError(e) {
  const m = e?.meta || {};
  if (m.code === 190) return "المفتاح (token) مش شغال أو اتلغى. اعمل واحد جديد.";
  if (m.code === 10 || m.code === 200 || m.code === 3 || /permission/i.test(m.message || "")) return "صلاحية ناقصة في المفتاح: " + (m.message || "");
  if (m.code === 17 || m.code === 4 || m.code === 80004) return "Meta طالبة نستنى شوية (كتير طلبات). جرّب بعد دقايق.";
  return (m.error_user_msg || m.message || e?.message || "خطأ غير معروف").slice(0, 300);
}

// Find the Facebook page + Instagram account the token can see.
export async function findAssets() {
  const c = cfg();
  const r = await gget("/me/accounts", { fields: "id,name,access_token,instagram_business_account{id,username}", limit: 50 });
  const pages = r.data || [];
  const page = (c.pageId && pages.find(p => p.id === c.pageId)) || pages[0] || null;
  const igId = c.igId || page?.instagram_business_account?.id || "";
  return { page, pages: pages.map(p => ({ id: p.id, name: p.name })), igId };
}

export async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let s = "";
  for await (const ch of req) { s += ch; if (s.length > 20000) break; }
  try { return JSON.parse(s || "{}"); } catch { return {}; }
}
