/**
 * Top Agency Travel – pages with their own address, for Google and link previews.
 *   /trips/<id>, /ar/trips/<id>, /de/… /fr/… /ru/… /zh/…  -> the same index.html, with this trip's
 *   title, description, canonical link, language and photo already in the <head>.
 *   /ar, /de, /fr, /ru, /zh                              -> the home page in that language.
 *   /sitemap.xml                                         -> every page, every language.
 * Trip texts come from the ROWS list inside index.html, so there is one place to edit trips.
 * Nothing here reads the Blob store (no cost); the page itself still applies the owner's dashboard changes.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ORIGIN = "https://topagencytravel.com";
const LANGS = ["en", "ar", "de", "fr", "ru", "zh"];
let CACHE = null;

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
      trips[r[0]] = { img: r[4], en: { t: r[6], len: r[10], hl: r[12] }, ar: { t: r[7], len: r[11], hl: r[13] } };
    }
    for (const l of LANGS) T[l] = ctx.T[l];
  } catch (e) { console.error("page data", e); }
  const W = {};
  const m = /const IMGW=\{([^}]*)\}/.exec(html);
  if (m) for (const kv of m[1].split(",")) { const [k, v] = kv.split(":"); W[k] = +v; }
  CACHE = { html, trips, T, W };
  return CACHE;
}

const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pagePath = (lang, id) => (lang === "en" ? "" : "/" + lang) + (id ? "/trips/" + id : "") || "/";

function render(lang, id) {
  const { html, trips, T, W } = load();
  const d = T[lang] || T.en;
  const t = id ? trips[id] : null;
  if (!html || !d) return { status: 500, body: html || "" };
  let title = d.siteTitle, desc = d.metaDesc, img = "s_pyrgroup";
  if (t) {
    const x = lang === "ar" ? t.ar : t.en; /* de/fr/ru/zh trip texts are translated in the browser */
    title = x.t + " – Top Agency Travel";
    desc = [x.t + ": " + x.hl.slice(0, 3).join(lang === "ar" ? "، " : ", ") + ".", x.len ? x.len + "." : "", d.descTail].filter(Boolean).join(" ");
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
  if (lang === "ar")
    out = out.replace('<link rel="preload" as="font"', '<link rel="preload" as="font" type="font/woff2" href="/fonts/cairo-arabic.woff2" crossorigin>\n<link rel="preload" as="font"');
  if (id && !t) out = out.replace("<head>", '<head>\n<meta name="robots" content="noindex">');
  return { status: id && !t ? 404 : 200, body: out };
}

function sitemap() {
  const { trips } = load();
  const urls = [""].concat(Object.keys(trips));
  const items = [];
  for (const id of urls) for (const l of LANGS) {
    const alts = LANGS.map(x => `<xhtml:link rel="alternate" hreflang="${x}" href="${ORIGIN + pagePath(x, id)}"/>`).join("");
    items.push(`<url><loc>${ORIGIN + pagePath(l, id)}</loc>${alts}</url>`);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' + items.join("\n") + "\n</urlset>\n";
}

module.exports = (req, res) => {
  const q = new URL(req.url, "http://x").searchParams;
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800");
  if (q.get("sitemap")) {
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.end(sitemap());
    return;
  }
  const lang = LANGS.includes(q.get("lang")) ? q.get("lang") : "en";
  const id = /^[a-z0-9-]{1,80}$/.test(q.get("id") || "") ? q.get("id") : "";
  const r = render(lang, id);
  res.statusCode = r.status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(r.body);
};
module.exports.render = render;
module.exports.sitemap = sitemap;
