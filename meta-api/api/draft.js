// POST /api/draft
// Creates a DRAFT ad: campaign + ad set + ad, all PAUSED.
// Nothing here can switch an ad on or spend money. The owner reviews the
// draft and turns it on himself in Meta Ads Manager.
import { authed, send, cfg, gget, gpost, findAssets, readBody, plainError } from "./_meta.js";

export const PREFIX = "مسودة مكتب · ";
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "method" });
  if (!authed(req, res)) return;
  const c = cfg();
  if (!c.act) return send(res, 400, { error: "setup", msg: "حط META_AD_ACCOUNT في إعدادات Vercel." });
  const b = await readBody(req);
  const name = clean(b.name, 80) || "إعلان جديد";
  const text = clean(b.text, 1500), headline = clean(b.headline, 120);
  const link = clean(b.link, 500);
  const countries = (Array.isArray(b.countries) ? b.countries : []).map(x => String(x).toUpperCase()).filter(x => /^[A-Z]{2}$/.test(x)).slice(0, 25);
  const ageMin = Math.max(18, Math.min(65, Number(b.age_min) || 25)), ageMax = Math.max(ageMin, Math.min(65, Number(b.age_max) || 60));
  const daily = Number(b.daily_budget);
  if (!text || !/^https:\/\//.test(link)) return send(res, 400, { error: "input", msg: "اكتب كلام الإعلان، ولينك يبدأ بـ https:// (الموقع أو wa.me)." });
  if (!countries.length) return send(res, 400, { error: "input", msg: "اختار دولة واحدة على الأقل." });
  if (!(daily >= 1 && daily <= 20000)) return send(res, 400, { error: "input", msg: "الميزانية اليومية لازم تبقى بين 1 و20000." });

  const made = {};
  try {
    const { page } = await findAssets();
    if (!page) return send(res, 400, { error: "setup", msg: "المفتاح مش شايف صفحة فيسبوك، فمش هقدر أعمل إعلان باسمها." });

    let image_hash = "";
    if (/^https:\/\//.test(b.image_url || "")) {
      const r = await fetch(b.image_url, { redirect: "follow" });
      const type = r.headers.get("content-type") || "";
      if (!r.ok || !/^image\/(jpeg|png|webp)/.test(type)) return send(res, 400, { error: "input", msg: "لينك الصورة مش بيفتح صورة JPG أو PNG." });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 8e6) return send(res, 400, { error: "input", msg: "الصورة أكبر من 8 ميجا." });
      const up = await gpost(`/${c.act}/adimages`, { bytes: buf.toString("base64") });
      image_hash = Object.values(up.images || {})[0]?.hash || "";
    }

    const camp = await gpost(`/${c.act}/campaigns`, {
      name: PREFIX + name, objective: "OUTCOME_TRAFFIC", status: "PAUSED",
      special_ad_categories: [], is_adset_budget_sharing_enabled: false
    });
    made.campaign = camp.id;

    const who = clean(process.env.META_DSA_NAME || page.name || "Hurghada Elegant", 100);
    const set = await gpost(`/${c.act}/adsets`, {
      name: PREFIX + name, campaign_id: camp.id, status: "PAUSED",
      daily_budget: Math.round(daily * 100), billing_event: "IMPRESSIONS", optimization_goal: "LINK_CLICKS",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      targeting: { geo_locations: { countries }, age_min: ageMin, age_max: ageMax, targeting_automation: { advantage_audience: 0 } },
      dsa_beneficiary: who, dsa_payor: who
    });
    made.adset = set.id;

    const link_data = { link, message: text };
    if (headline) link_data.name = headline;
    if (image_hash) link_data.image_hash = image_hash;
    link_data.call_to_action = { type: /wa\.me|whatsapp/i.test(link) ? "WHATSAPP_MESSAGE" : "BOOK_NOW", value: { link } };
    const cr = await gpost(`/${c.act}/adcreatives`, { name: PREFIX + name, object_story_spec: { page_id: page.id, link_data } });
    made.creative = cr.id;

    const ad = await gpost(`/${c.act}/ads`, { name: PREFIX + name, adset_id: set.id, creative: { creative_id: cr.id }, status: "PAUSED" });
    made.ad = ad.id;

    const check = await gget(`/${ad.id}`, { fields: "status,effective_status" }).catch(() => ({}));
    send(res, 200, { ok: true, made, status: check.status || "PAUSED", review: `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${c.act.slice(4)}&selected_ad_ids=${ad.id}` });
  } catch (e) {
    send(res, 502, { error: "meta", msg: plainError(e), made, note: Object.keys(made).length ? "اللي اتعمل قبل الغلطة متوقف ومش بيصرف." : "" });
  }
}
