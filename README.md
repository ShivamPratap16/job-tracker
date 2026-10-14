# Job Hunt Tracker

Tracks every job application (status, sent date, follow-up date, notes, history). You can edit it in the browser,
and Claude can edit it from the terminal through the same API.

- `public/index.html`: the tracker page (password-protected)
- `api/applications.js`: one Vercel function: `GET`, `POST`, `PATCH`, `DELETE /api/applications`
- `lib/store.js`: Neon Postgres (or Upstash Redis) in production, `data/local-db.json` locally
- `data/seed.js`: starting data (87 companies, imported 2026-10-14)
- `scripts/tracker.mjs`: CLI used by Claude to make changes

## Vercel environment variables

| Name | Value |
|---|---|
| `APP_TOKEN` | Any long random password. You type it once on the page. |
| `DATABASE_URL` | Added automatically when you connect **Neon Postgres** (free plan) under the project's **Storage** tab. |

Upstash Redis (`KV_REST_API_URL`, `KV_REST_API_TOKEN`) also works. Without a database the API refuses to run on Vercel.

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

## Automatic capture

- **Gmail sync** (`scripts/gmail-sync.gs`, a Google Apps Script in your own Google account): every 15 minutes it sends new
  application confirmations (LinkedIn, Naukri, Indeed, Greenhouse, Lever, Workday, …), replies and bounces to
  `POST /api/ingest`. The server (`lib/ingest.js`) adds portal applications as `applied`, moves cold-email rows to
  `replied` / `interview` / `rejected` / `offer` / `bounced`, ignores job alerts, never moves a status backwards, and skips
  messages it has already seen. Setup steps are at the top of the script.
- **Share button**: the site is an installable app (`manifest.webmanifest`). On Android, install it from Chrome, then use
  *Share → Job Tracker* in the LinkedIn or X app. Shared posts become `lead` rows (`/share.html`).
- **Bookmarklet**: the "Save to tracker" button in the page's *Capture* panel does the same on a laptop.
- **Claude**: `npm run tracker -- leads` lists leads to process; `npm run tracker -- ingest emails.json` pushes emails
  Claude read through the Gmail connector.

## Chrome extension (laptop)

`extension/` saves the current page with one click or **Alt+Shift+S** and shows a small notice in the page (no popup).
Install: `chrome://extensions` → Developer mode → **Load unpacked** → pick the `extension` folder.
It needs `extension/config.js` (git-ignored; copy `config.example.js` and put your APP_TOKEN in it).

## Gmail drafts with your resume

The Apps Script also turns every queued email (status `to_send` with a `draft`) into a Gmail draft with the resume from
Google Drive attached (`RESUME_FILE_ID` script property), saves the draft link on the row ("Open draft in Gmail"), and
marks the row `sent` once an email to that address shows up in Sent. If Claude rewrites an email, the old draft is
deleted and a new one is made. Run `makeDraftsNow` in the script editor to skip the 15-minute wait.
`scripts/simulate-gmail-script.cjs` runs the script locally with Gmail and Drive faked.
