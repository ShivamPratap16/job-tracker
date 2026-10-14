# Job Hunt Tracker

Tracks every job application (status, sent date, follow-up date, notes, history). You can edit it in the browser,
and Claude can edit it from the terminal through the same API.

- `public/index.html`: the tracker page (password-protected)
- `api/applications.js`: one Vercel function: `GET`, `POST`, `PATCH`, `DELETE /api/applications`
- `lib/store.js`: Upstash Redis in production, `data/local-db.json` locally
- `data/seed.js`: starting data (87 companies, imported 2026-10-14)
- `scripts/tracker.mjs`: CLI used by Claude to make changes

## Vercel environment variables

| Name | Value |
|---|---|
| `APP_TOKEN` | Any long random password. You type it once on the page. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Added automatically when you connect an **Upstash Redis** database under the project's **Storage** tab. |

Without the Redis variables the API falls back to a file, which does **not** persist on Vercel.

## Local

```sh
APP_TOKEN=dev npm run dev        # http://localhost:3000
npm test
```

## CLI (how Claude updates it)

Create `.env.local` (git-ignored):

```
TRACKER_URL=https://<your-app>.vercel.app
TRACKER_TOKEN=<same as APP_TOKEN>
```

```sh
npm run tracker -- list sent
npm run tracker -- set ksolves status=interview "notes=Round 1 on 20 Oct, 11am"
npm run tracker -- add company="Acme" email=hr@acme.com city=Pune
```

Statuses: `to_send, sent, replied, interview, offer, rejected, bounced, closed`.
Follow-up is due 6 working days after `sentAt` while the status is `sent`.
