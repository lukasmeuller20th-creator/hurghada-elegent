// GET /api/drafts — lists the office's draft ads and whether each is still paused.
import { authed, send, cfg, gget, plainError } from "./_meta.js";
import { PREFIX } from "./draft.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "method" });
  if (!authed(req, res)) return;
  const c = cfg();
  if (!c.act) return send(res, 200, { drafts: [] });
  try {
    const r = await gget(`/${c.act}/ads`, {
      fields: "name,status,effective_status,created_time,adset{daily_budget,targeting},creative{body,title,link_url,object_story_spec}",
      filtering: [{ field: "name", operator: "CONTAIN", value: PREFIX.trim() }], limit: 50
    });
    const drafts = (r.data || []).map(a => {
      const ld = a.creative?.object_story_spec?.link_data || {};
      return {
        id: a.id, name: a.name.replace(PREFIX, ""), status: a.status, effective: a.effective_status, at: a.created_time,
        text: ld.message || a.creative?.body || "", headline: ld.name || a.creative?.title || "", link: ld.link || a.creative?.link_url || "",
        daily: a.adset?.daily_budget ? Number(a.adset.daily_budget) / 100 : null,
        countries: a.adset?.targeting?.geo_locations?.countries || [],
        review: `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${c.act.slice(4)}&selected_ad_ids=${a.id}`
      };
    });
    send(res, 200, { drafts });
  } catch (e) { send(res, 502, { error: "meta", msg: plainError(e) }); }
}
