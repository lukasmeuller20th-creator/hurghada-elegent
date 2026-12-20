# لوحة Meta لمكتب Hurghada Elegant

Small Vercel project (Root Directory: `meta-api`). Reads Facebook page, Instagram and ad numbers
and creates **paused** draft ads only. Nothing here turns an ad on.

Environment variables (Vercel → Settings → Environment Variables):
- `META_TOKEN` — System user token (never put it in code or chat)
- `META_AD_ACCOUNT` — e.g. `act_1234567890`
- `OFFICE_PASSWORD` — password for the dashboard, 8+ characters
- optional: `META_PAGE_ID`, `META_IG_ID`, `META_API_VERSION` (default v24.0), `META_DSA_NAME`

Endpoints (all need header `x-office-key`): `GET /api/stats?days=7|30`, `POST /api/draft`, `GET /api/drafts`.
