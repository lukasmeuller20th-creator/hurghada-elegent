/**
 * Top Agency Travel – pages with their own address, for Google and link previews.
 *   /trips/<id>, /de/trips/<id>, /fr/… and 8 more      -> the same index.html, with this trip's
 *   title, description, canonical link, language and photo already in the <head>.
 *   /de, /fr, /ru, /zh, /it, /es, /pl, /cs, /ro, /nl      -> the home page in that language.
 *   /sitemap.xml                                         -> every page, every language.
 * English is the main language. Trip texts come from the ROWS list inside index.html, their translations from i18n/<lang>.js.
 * Old Arabic addresses (/ar, /ar/trips/<id>) are redirected to the English page in vercel.json.
 * The owner's dashboard changes are read from /api/sheet?a=trips (kept 1 minute at Vercel's edge, so the Blob store is
 * read at most about once a minute) and put into the page: a dashboard change shows within about 2 minutes,
 * the new price shows from the first paint, and trips added in the dashboard get a real page.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ORIGIN = "https://topagencytravel.com";
/* written out one by one so that Vercel puts these files next to the function */
const I18N = {
  de: require("../i18n/de.js"), fr: require("../i18n/fr.js"), ru: require("../i18n/ru.js"), zh: require("../i18n/zh.js"),
  it: require("../i18n/it.js"), es: require("../i18n/es.js"), pl: require("../i18n/pl.js"), cs: require("../i18n/cs.js"),
  ro: require("../i18n/ro.js"), nl: require("../i18n/nl.js")
};
const LANGS = ["en"].concat(Object.keys(I18N));
let CACHE = null;
let OVER = { at: 0, data: {} };

function load() {
  if (CACHE) return CACHE;
  let html = "";
  for (const p of [path.join(process.cwd(), "index.html"), path.join(__dirname, "..", "index.html")]) {
    try { html = fs.readFileSync(p, "utf8"); break; } catch (_) {}
  }
  const trips = {};
  const T = {};
  try {
    /* run only the data part of the page script (trip list + texts), not the page code */
    const a = html.indexOf("const INC={"), b = html.indexOf("const TRIPS=");
    const c = html.indexOf("const T={"), d = html.indexOf("const LANGS=");
    const ctx = {};
    vm.runInNewContext(html.slice(a, b) + "\n;this.ROWS=ROWS;\n" + html.slice(c, d) + "\n;this.T=T;", ctx, { timeout: 1000 });
    for (const r of ctx.ROWS) {
      trips[r[0]] = { img: r[4], price: r[5], unit: (r[14] && r[14].unit) || "pp", en: { t: r[6], len: r[10], hl: r[12] } };
    }
    T.en = ctx.T.en;
    for (const l in I18N) T[l] = I18N[l].ui;
  } catch (e) { console.error("page data", e); }
  const W = {};
  const m = /const IMGW=\{([^}]*)\}/.exec(html);
  if (m) for (const kv of m[1].split(",")) { const [k, v] = kv.split(":"); W[k] = +v; }
  CACHE = { html, trips, T, W };
  return CACHE;
}

/* dashboard changes, cached in memory; any problem = no changes, the page still works */
async function overrides(host) {
  if (Date.now() - OVER.at < 30000) return OVER.data;
  try {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch("https://" + host + "/api/sheet?a=trips", { signal: ctl.signal });
    clearTimeout(timer);
    const j = await r.json();
    if (!j || !Array.isArray(j.trips)) throw new Error("no trips");
    const data = {};
    for (const row of j.trips) if (row && row.id) { const o = Object.assign({}, row); delete o.id; data[row.id] = o; }
    OVER = { at: Date.now(), data };
  } catch (e) { OVER = { at: Date.now(), data: OVER.data }; }
  return OVER.data;
}
const isOff = o => String((o && o.active) || "yes").toLowerCase() === "no";
const bars = v => String(v || "").split("|").map(x => x.trim()).filter(Boolean);
/* the owner's trip description: paragraphs separated by new lines */
const txt = v => String(v || "").split("\n").map(x => x.trim()).filter(Boolean).join("\n");
const clip = (s, n) => s.length <= n ? s : s.slice(0, s.lastIndexOf(" ", n - 1) > n / 2 ? s.lastIndexOf(" ", n - 1) : n - 1) + "…";
/* the built-in trips with the owner's changes on top, plus the trips the owner added */
function tripsWith(over) {
  const { trips } = load();
  const out = {};
  for (const id of Object.keys(trips)) {
    const o = over[id];
    if (isOff(o)) continue;
    const b = trips[id];
    out[id] = !o ? b : {
      img: o.image && /^[a-z_0-9]+$/.test(o.image) ? o.image : b.img,
      price: o.price !== undefined && o.price !== "" && !isNaN(+o.price) ? +o.price : b.price, unit: o.unit || b.unit,
      en: { t: o.title_en || b.en.t, len: o.length_en || b.en.len, hl: bars(o.highlights_en).length ? bars(o.highlights_en) : b.en.hl, desc: txt(o.desc_en) }
    };
  }
  for (const id of Object.keys(over)) {
    const o = over[id];
    if (trips[id] || isOff(o) || !o.title_en || o.price === "" || isNaN(+o.price) || !/^[a-z0-9-]{1,80}$/.test(id)) continue;
    const en = { t: o.title_en, len: o.length_en || "", hl: bars(o.highlights_en), desc: txt(o.desc_en) };
    out[id] = { img: "redsea", price: +o.price, unit: o.unit || "pp", en };
  }
  return out;
}

const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
/* the trip's words in this language; a text with no translation yet (the owner's own) stays in English here and is translated live in the browser */
function words(lang, t) {
  const m = I18N[lang], f = s => (m && m.x[s]) || s;
  return { t: f(t.en.t), len: f(t.en.len), hl: t.en.hl.map(f), desc: t.en.desc };
}
const pagePath = (lang, id) => (lang === "en" ? "" : "/" + lang) + (id ? "/trips/" + id : "") || "/";

function render(lang, id, over) {
  over = over || {};
  const { html, T, W } = load();
  const trips = tripsWith(over);
  const d = T[lang] || T.en;
  const t = id ? trips[id] : null;
  if (!html || !d) return { status: 500, body: html || "" };
  let title = d.siteTitle, desc = d.metaDesc, img = "s_pyrgroup";
  if (t) {
    const x = words(lang, t), dot = d.dot || ".";
    title = x.t + " – Top Agency Travel";
    desc = lang === "en" && x.desc ? clip(x.desc.replace(/\s+/g, " "), 160)
      : [x.t + ": " + x.hl.slice(0, 3).join(d.sep || ", ") + dot, x.len ? x.len + dot : "", d.descTail].filter(Boolean).join(" ");
    if (/^[a-z_0-9]+$/.test(t.img)) img = t.img;
  }
  const url = ORIGIN + pagePath(lang, t ? id : "");
  const alt = LANGS.map(l => `<link rel="alternate" hreflang="${l}" href="${ORIGIN + pagePath(l, t ? id : "")}">`).join("")
    + `<link rel="alternate" hreflang="x-default" href="${ORIGIN + pagePath("en", t ? id : "")}">`;
  let out = html
    .replace(/<html lang="en" dir="ltr">/, `<html lang="${lang}" dir="${d.dir || "ltr"}">`)
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*/, "$1" + esc(desc))
    .replace(/(<meta property="og:title" content=")[^"]*/, "$1" + esc(title))
    .replace(/(<meta property="og:description" content=")[^"]*/, "$1" + esc(desc))
    .replace(/(<link rel="canonical" href=")[^"]*/, "$1" + url)
    .replace(/(<meta property="og:url" content=")[^"]*/, "$1" + url)
    .replace(/(<meta property="og:image" content=")[^"]*/, `$1${ORIGIN}/img/${img}.webp`)
    .replace(/<!--alt-->[\s\S]*?<!--\/alt-->/, `<!--alt-->${alt}<!--/alt-->`);
  if (t) /* on a trip page the big photo is the trip's own, not the home slideshow */
    out = out.replace(/<link rel="preload" as="image" id="pl-hero"[^>]*>/,
      `<link rel="preload" as="image" id="pl-hero" href="/img/${img}.webp" imagesrcset="/img/${img}-s.webp 480w, /img/${img}.webp ${W[img] || 1000}w" imagesizes="(max-width:900px) 100vw, 760px" fetchpriority="high">`);
  if (lang !== "en") /* the site's own words in this language are in the page itself, before any script runs */
    out = out.replace(/(data-t="(\w+)"[^>]*>)[^<]*(?=<)/g, (m, a, k) => typeof d[k] === "string" ? a + esc(d[k]) : m);
  if (lang === "pl" || lang === "cs" || lang === "ro") /* letters like ł, ř, ș */
    out = out.replace('<link rel="preload" as="font"', '<link rel="preload" as="font" type="font/woff2" href="/fonts/outfit-latin-ext.woff2" crossorigin>\n<link rel="preload" as="font"');
  if (t) {
    /* the trip's own words are in the page itself, not only added later by the page script, so search engines read them in every language */
    const x = words(lang, t);
    out = out.replace('<h1 id="bTitle">Trip</h1>', () => `<h1 id="bTitle">${esc(x.t)}</h1>`)
      .replace('<ul class="list ok" id="bHl"></ul>', () => `<ul class="list ok" id="bHl">${x.hl.map(h => `<li>${esc(h)}</li>`).join("")}</ul>`);
    if (x.desc && lang === "en")
      out = out.replace('<div class="panel tdesc hide" id="bDescP"><div id="bDesc"></div></div>', () => `<div class="panel tdesc" id="bDescP"><div id="bDesc">${x.desc.split("\n").map(p => `<p>${esc(p)}</p>`).join("")}</div></div>`);
    const ld = { "@context": "https://schema.org", "@type": "TouristTrip", name: x.t, description: desc, url, image: `${ORIGIN}/img/${img}.webp`, inLanguage: lang,
      provider: { "@type": "TravelAgency", name: "Top Agency Travel", url: ORIGIN, telephone: "+201098563744" } };
    if (t.price > 0) ld.offers = { "@type": "Offer", price: String(t.price), priceCurrency: "EUR", availability: "https://schema.org/InStock", url };
    out = out.replace("</head>", () => '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, "\\u003c") + "</script>\n</head>");
  }
  if (id && !t) out = out.replace("<head>", '<head>\n<meta name="robots" content="noindex">');
  /* the owner's dashboard changes, so the page shows them from the first paint (read by index.html) */
  const rows = Object.keys(over).map(k => { const o = Object.assign({}, over[k], { id: k }); for (const f of Object.keys(o)) if (f.endsWith("_ar")) delete o[f]; return o; });
  let add = "";
  if (I18N[lang]) add += "<script>(self.TATL=self.TATL||{})." + lang + "=(" + I18N[lang].src + ")()</script>\n";
  if (rows.length) { const data = JSON.stringify(rows).replace(/</g, "\\u003c"); add += '<script type="application/json" id="tat-trips">' + data + "</script>\n"; }
  if (add) out = out.replace("<script>", () => add + "<script>");
  return { status: id && !t ? 404 : 200, body: out };
}

function sitemap(over) {
  const trips = tripsWith(over || {});
  const urls = [""].concat(Object.keys(trips));
  const items = [];
  for (const id of urls) for (const l of LANGS) {
    const alts = LANGS.map(x => `<xhtml:link rel="alternate" hreflang="${x}" href="${ORIGIN + pagePath(x, id)}"/>`).join("");
    items.push(`<url><loc>${ORIGIN + pagePath(l, id)}</loc>${alts}</url>`);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' + items.join("\n") + "\n</urlset>\n";
}

module.exports = async (req, res) => {
  const q = new URL(req.url, "http://x").searchParams;
  /* kept 1 minute at Vercel's edge, so a dashboard change reaches the page within about 2 minutes */
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=86400");
  const host = /^[a-z0-9-]+\.vercel\.app$/.test(String(req.headers.host || "")) ? req.headers.host : "topagencytravel.com";
  const over = await overrides(host);
  if (q.get("sitemap")) {
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.end(sitemap(over));
    return;
  }
  const lang = LANGS.includes(q.get("lang")) ? q.get("lang") : "en";
  const id = /^[a-z0-9-]{1,80}$/.test(q.get("id") || "") ? q.get("id") : "";
  const r = render(lang, id, over);
  res.statusCode = r.status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(r.body);
};
module.exports.render = render;
module.exports.sitemap = sitemap;
