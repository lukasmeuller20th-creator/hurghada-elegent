/**
 * Top Agency Travel – backend on Vercel (replaces the Google Apps Script link).
 * Same contract as apps-script/Code.gs, so index.html and admin.html only point SHEET_API at "/api/sheet":
 *   GET  /api/sheet?a=trips            -> { trips: [rows changed in the dashboard] }   (public)
 *   GET  /api/sheet?photo=photos/x.jpg -> the trip photo                                 (public)
 *   POST {ref, trip_id, ...}           -> saves a booking from the website              (public)
 *   POST {admin:"setup"|"login"|"data"|"status"|"trip"|"photo", pass, ...}             (owner)
 * Storage: a PRIVATE Vercel Blob store connected to this project (Vercel adds the credentials itself).
 * Files: db/bookings.json, db/trips.json (dashboard changes on top of api/_seed-trips.json), db/auth.json, photos/*.
 */
const crypto = require("crypto");
const { get, put, BlobPreconditionFailedError } = require("@vercel/blob");
const SEED = require("./_seed-trips.json");

const STATUSES = ["New", "Confirmed", "Paid", "Cancelled"];
const BOOK_TEXT = ["trip_id", "trip", "trip_date", "currency", "name", "phone", "email", "country", "hotel", "notes", "language"];
const TRIP_EDITABLE = ["active","popular","price","currency","unit","category","destination","duration","image","images","title_en","title_ar","place_en","place_ar","length_en","length_ar","highlights_en","highlights_ar","deleted","desc_en","desc_ar","inc_en","inc_ar","exc_en","exc_ar","child_price"];
/* longer texts: photo list, the trip description, highlights and what is included */
const MAXLEN = { images: 5000, desc_en: 4000, desc_ar: 4000, highlights_en: 2000, highlights_ar: 2000, inc_en: 2000, inc_ar: 2000, exc_en: 2000, exc_ar: 2000 };
const ACCESS = "private";
let BASE = ""; /* this backend's own address, so photo links work from any site */

/* ---------- blob helpers ---------- */
async function readJson(path, fresh) {
  /* identity: a compressed answer carries a weak version tag (W/"..."), which the store then refuses on save */
  const r = await get(path, { access: ACCESS, useCache: !fresh, headers: { "accept-encoding": "identity" } });
  if (!r || r.statusCode !== 200) return { data: null, etag: null };
  const text = await new Response(r.stream).text();
  return { data: JSON.parse(text), etag: String(r.blob.etag || "").replace(/^W\//, "") || null };
}
async function writeJson(path, data, etag) {
  const opts = { access: ACCESS, contentType: "application/json", addRandomSuffix: false, cacheControlMaxAge: 60 };
  if (etag) { opts.allowOverwrite = true; opts.ifMatch = etag; } else opts.allowOverwrite = false; /* create only if it doesn't exist yet */
  return put(path, JSON.stringify(data), opts);
}
const isConflict = e => e instanceof BlobPreconditionFailedError || /already exists/i.test(String(e && e.message));
/* read-modify-write with optimistic locking, so two bookings at the same moment never overwrite each other */
async function update(path, empty, fn) {
  for (let i = 0; i < 6; i++) {
    const cur = await readJson(path, true);
    const data = cur.data == null ? empty() : cur.data;
    const res = fn(data);
    if (res && res.skip) return res;
    try { await writeJson(path, data, cur.etag); return res || { ok: true }; }
    catch (e) {
      /* someone else wrote first: try again on top of their version */
      if (!isConflict(e) && !(cur.etag == null && (await readJson(path, true)).etag)) throw e;
      await sleep(150 + Math.random() * 400);
    }
  }
  throw new Error("busy");
}
/* the owner's child price for a trip: a number of euros, or "" = the site's usual rule (half the adult price) */
const childPrice = v => { const x = String(v == null ? "" : v).trim(); const n = Number(x); return x === "" || !isFinite(n) || n < 0 ? "" : String(Math.round(n * 100) / 100); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = (v, max) => String(v == null ? "" : v).slice(0, max || 600).trim();

/* ---------- trips ---------- */
async function tripOverrides(fresh) { return (await readJson("db/trips.json", fresh)).data || {}; }
/* a photo field holds site photo names or links only; a photo's raw data (cut short when saved by mistake) is dropped */
const photoList = v => String(v == null ? "" : v).split("|").map(x => x.trim()).filter(x => x && !/^data:/i.test(x)).join("|");
function cleanPhotos(o) {
  const r = Object.assign({}, o);
  if (r.images !== undefined) r.images = photoList(r.images);
  if (/^data:/i.test(String(r.image || ""))) delete r.image; /* back to the site's own cover */
  return r;
}
/* every trip is priced in euro, whatever an older dashboard save says */
const EUR = { currency: "EUR" };
function mergedTrips(over) {
  const rows = SEED.map(r => Object.assign({}, r, cleanPhotos(over[r.id]), EUR));
  for (const id of Object.keys(over)) if (!SEED.some(r => r.id === id)) rows.push(Object.assign({ id }, cleanPhotos(over[id]), EUR));
  return rows;
}
/* the website only needs the trips the owner changed; the rest is already in the page */
function publicTrips(over) {
  return Object.keys(over).map(id => Object.assign({}, SEED.find(r => r.id === id) || {}, cleanPhotos(over[id]), { id }, EUR));
}

/* ---------- password ---------- */
const hash = (p, salt) => crypto.scryptSync(String(p), salt, 32).toString("hex");
const fails = { n: 0, until: 0 };
async function checkPass(d) {
  const auth = (await readJson("db/auth.json", true)).data;
  if (!auth) {
    if (d.admin !== "setup") return { error: "no_password_set" };
    const np = String(d.newPass || "");
    if (np.length < 6) return { error: "short_password" };
    const salt = crypto.randomBytes(16).toString("hex");
    try { await writeJson("db/auth.json", { salt, hash: hash(np, salt), created: new Date().toISOString() }); }
    catch (e) { if (isConflict(e) || (await readJson("db/auth.json", true)).data) return { error: "already_set" }; throw e; }
    return { ok: true, done: true };
  }
  if (Date.now() < fails.until) return { error: "locked" };
  const given = Buffer.from(hash(String(d.pass || ""), auth.salt), "hex");
  if (!crypto.timingSafeEqual(given, Buffer.from(auth.hash, "hex"))) {
    fails.n++; if (fails.n >= 20) { fails.until = Date.now() + 600000; fails.n = 0; }
    await sleep(1500);
    return { error: "wrong_password" };
  }
  return { ok: true };
}

/* ---------- actions ---------- */
function cairoNow() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
  const g = t => (p.find(x => x.type === t) || {}).value;
  return `${g("year")}-${g("month")}-${g("day")} ${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}
/* spam guard for the public booking form: a few bookings per visitor, a daily ceiling, and only real-looking bookings.
   This keeps the free storage allowance (about 2,000 saves a month) for real customers. */
const RATE = new Map(); /* visitor -> times of recent bookings (kept per server instance) */
const RATE_MAX = 5, RATE_WIN = 10 * 60 * 1000, DAY_MAX = 60;
function tooMany(ip) {
  const now = Date.now(), list = (RATE.get(ip) || []).filter(t => now - t < RATE_WIN);
  if (list.length >= RATE_MAX) { RATE.set(ip, list); return true; }
  list.push(now); RATE.set(ip, list);
  if (RATE.size > 5000) RATE.clear();
  return false;
}
async function addBooking(d, ip) {
  /* Arabic and Persian digits in the phone become 0-9 */
  if (d.phone) d.phone = String(d.phone).replace(/[٠-٩]/g, c => c.charCodeAt(0) - 1632).replace(/[۰-۹]/g, c => c.charCodeAt(0) - 1776);
  const ref = String(d.ref || "");
  if (!/^TAT-[A-Z0-9]{5}$/.test(ref)) return { error: "bad_ref" };
  if (d.website) return { ok: true }; /* filled hidden field = robot: answer ok, save nothing */
  const phoneDigits = String(d.phone || "").replace(/\D/g, "").length;
  if (str(d.name, 300).length < 2 || phoneDigits < 6 || phoneDigits > 20 || !/^[a-z0-9-]{2,80}$/.test(String(d.trip_id || ""))) return { error: "bad_booking" };
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(d.trip_date || ""))) return { error: "bad_booking" };
  if (tooMany(ip || "?")) return { error: "too_many" };
  const row = { timestamp: cairoNow(), ref };
  for (const k of BOOK_TEXT) row[k] = str(d[k], k === "notes" ? 1500 : 300);
  row.trip_date = row.trip_date.slice(0, 10);
  for (const k of ["adults", "children", "total"]) { const n = Number(d[k]); row[k] = String(isFinite(n) ? n : 0); }
  row.status = "New";
  return update("db/bookings.json", () => [], list => {
    if (list.some(b => b.ref === ref)) return { ok: true, dup: true, skip: true };
    /* the same person sending the same trip and date again (for example after going back) is not a new booking */
    const same = list.find(b => b.status === "New" && b.trip_id === row.trip_id && b.trip_date === row.trip_date && b.phone === row.phone && b.adults === row.adults && b.children === row.children);
    if (same) return { ok: true, dup: true, ref: same.ref, skip: true };
    const today = row.timestamp.slice(0, 10);
    if (list.filter(b => String(b.timestamp || "").slice(0, 10) === today).length >= DAY_MAX) return { error: "too_many", skip: true };
    list.push(row);
  });
}
async function admin(d) {
  const auth = await checkPass(d);
  if (auth.error || auth.done) return auth;
  const a = d.admin;
  if (a === "login" || a === "setup") return { ok: true };
  if (a === "data") {
    const [b, over] = await Promise.all([readJson("db/bookings.json", true), tripOverrides(true)]);
    return { ok: true, bookings: (b.data || []).slice().reverse(), trips: mergedTrips(over) };
  }
  if (a === "status") {
    const ref = String(d.ref || ""), st = String(d.status || "");
    if (!STATUSES.includes(st)) return { error: "bad_status" };
    return update("db/bookings.json", () => [], list => {
      const b = list.find(x => x.ref === ref);
      if (!b) return { error: "not_found", skip: true };
      b.status = st;
    });
  }
  if (a === "trip") {
    const t = d.trip || {}, id = String(t.id || "").trim();
    if (!/^[a-z0-9-]{2,60}$/.test(id)) return { error: "bad_id" };
    if (/(^|\|)\s*data:/i.test(String(t.image || "") + "|" + String(t.images || ""))) return { error: "photo_not_uploaded" };
    return update("db/trips.json", () => ({}), over => {
      const o = over[id] || (over[id] = {});
      for (const k of TRIP_EDITABLE) if (t[k] !== undefined) o[k] = k === "price" ? String(Number(t[k]) || 0) : k === "child_price" ? childPrice(t[k]) : str(t[k], MAXLEN[k] || 600);
      if (o.currency !== undefined) o.currency = "EUR";
    });
  }
  if (a === "photo") {
    const id = String(d.id || ""), data = String(d.data || "");
    if (!/^[a-z0-9-]{2,60}$/.test(id)) return { error: "bad_id" };
    const m = data.match(/^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!m || data.length > 4000000) return { error: "bad_image" };
    const ext = m[2] === "jpeg" ? "jpg" : m[2];
    const name = `photos/${id}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${ext}`;
    await put(name, Buffer.from(m[3], "base64"), { access: ACCESS, contentType: m[1], addRandomSuffix: false });
    return { ok: true, url: BASE + "/api/sheet?photo=" + name };
  }
  return { error: "unknown_action" };
}

/* ---------- http ---------- */
async function body(req) {
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return JSON.stringify(req.body);
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks).toString("utf8");
}
/* the site and /admin may live on another Vercel project or domain than this backend */
const ORIGIN_OK = /^https:\/\/((www\.)?topagencytravel\.com|[a-z0-9-]+\.vercel\.app)$/;
function cors(req, res) {
  const o = req.headers.origin || "";
  if (ORIGIN_OK.test(o)) { res.setHeader("Access-Control-Allow-Origin", o); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}
function send(res, code, obj, cache) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", cache || "no-store");
  res.end(JSON.stringify(obj));
}
module.exports = async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    cors(req, res);
    if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
    BASE = "https://" + String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
    if (req.method === "GET") {
      const photo = url.searchParams.get("photo");
      if (photo) {
        if (!/^photos\/[a-z0-9-]+\.(jpg|png|webp)$/.test(photo)) return send(res, 404, { error: "not_found" });
        const r = await get(photo, { access: ACCESS });
        if (!r || r.statusCode !== 200) return send(res, 404, { error: "not_found" });
        res.statusCode = 200;
        res.setHeader("Content-Type", r.blob.contentType);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable"); /* photo names never change */
        return res.end(Buffer.from(await new Response(r.stream).arrayBuffer()));
      }
      if (url.searchParams.get("a") === "trips") return send(res, 200, { trips: publicTrips(await tripOverrides(false)) }, "public, max-age=0, s-maxage=60, stale-while-revalidate=600");
      return send(res, 200, { ok: true });
    }
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    let d; try { d = JSON.parse(await body(req)); } catch (e) { return send(res, 400, { error: "bad_request" }); }
    if (!d || typeof d !== "object") return send(res, 400, { error: "bad_request" });
    const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const out = d.admin ? await admin(d) : await addBooking(d, ip);
    if (out) { delete out.skip; delete out.done; }
    return send(res, 200, out);
  } catch (e) {
    const noStore = /No blob credentials|store.*not.*found/i.test(String(e && e.message));
    console.error(e);
    const full = /suspended|quota|limit/i.test(String(e && e.name) + " " + String(e && e.message));
    const busy = String(e && e.message) === "busy" || isConflict(e);
    return send(res, 200, { error: noStore ? "no_storage" : full ? "storage_limit" : busy ? "busy" : "server" });
  }
};
