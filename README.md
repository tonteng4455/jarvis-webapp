# jarvis-webapp — Phase 1 (Core Architecture, Auth, Quota, Manual Premium)

Scope of this phase, per what we agreed on:
- Supabase schema for tiers/quota (`users` table + trigger, reusing the
  existing `user_files` table — NOT a separate `files` table)
- LINE Login OAuth flow (separate channel from the Messaging API bot)
- (R2 presigned upload was removed — file storage is the user's own Google Drive, handled by the bot Worker)
- A manual admin console to grant Premium after a PromptPay QR payment
  (no payment gateway integration yet — that's a later phase, once a
  GB Prime Pay/Omise merchant account actually exists)
- The existing Cloudflare Worker (LINE bot) updated to read the SAME
  quota/usage numbers from `users`, so limits agree across bot + web

Explicitly OUT of scope for Phase 1 (per your message): the Notes/Files/
Calendar/Expense web UIs. This phase only makes premium tiers real; the
dashboard modules come in a later phase.

---

## 1) Run the SQL migration

Supabase → SQL Editor → paste `phase1_schema.sql` → Run.

This creates `users`, the `effective_quota_bytes()` / `is_user_premium()`
functions, and a trigger that keeps `users.used_storage_bytes` in sync
automatically every time a row is added to or removed from `user_files`
— from EITHER the LINE bot or the web app.

## 2) Create a LINE Login channel (separate from the Messaging API one)

1. developers.line.biz → your provider → **Create a new channel** →
   **LINE Login**
2. Note the **Channel ID** and **Channel secret** — these are different
   from the Messaging API channel's credentials, don't mix them up.
3. Under **LINE Login settings**, add a Callback URL:
   `https://<your-pages-domain>/api/auth/callback`
4. Scopes needed: `profile`, `openid` (defaults are fine)

## 2b) Sign in with Google too (optional, free)
People without LINE can sign in with Google, and one person can use both with the same data.
1. Run `accounts.sql` once in Supabase → SQL editor (table `user_identities` + function `merge_accounts`). Until then the LINE sign-in works exactly as before.
2. Google Cloud Console → APIs & Services → Credentials → **Create OAuth client ID → Web application**. Add the authorised redirect URI
   `https://<your site>/api/auth/google/callback`. On the OAuth consent screen the scopes `openid`, `email`, `profile` are enough (no Google review needed).
3. In Cloudflare add the variables `GOOGLE_LOGIN_CLIENT_ID` and `GOOGLE_LOGIN_CLIENT_SECRET` (and `GOOGLE_LOGIN_REDIRECT_URI` only if the site is served from a different host than the one in step 2).
A Google-only person has the key `google:<id>`; when they link LINE, everything moves to their LINE key (the bot keeps working untouched). Accounts are never joined automatically from a matching e-mail — the person has to link them, and confirm.

## 2c) Image library (run once)
Run `note_images.sql` in Supabase → SQL editor (adds `source` / `note_id` to `user_files`). Every picture a person takes or draws in a note then gets a row there, so the Files page
(“📝 รูปในโน้ต”, “🗂️ คลัง”, “⬆️ อัปโหลดจากเว็บ”) and the LINE bot (`หาไฟล์ …`) can find it, and it stays after it leaves a note until the person deletes it (Drive's bin, recoverable 30 days).
Paste the new `jarvis-line-bot.js` (bin instead of erase; file search). Until the SQL is run the app keeps working; the library just stays empty.

## 2d) Rename files + descriptions (run once)
Run `file_rename.sql` in Supabase → SQL editor (adds `original_name` and `description` to `user_files`). Until then renaming works (the name only, no first-name memory) and descriptions say they need the SQL.

## 2e) Repeating appointments (run once)

Run `event_recurrence.sql` in the Supabase SQL editor (project `ujyvvykxakgtbpwdnsnd`). It adds `recurrence_rule`, `recur_exdates` and `series_id` to `calendar_events`; safe to run twice. Until it is run, everything else works as before; typing "ทุก…" or choosing "ทำซ้ำ" on the web says the SQL is missing.

- A repeating appointment is ONE `calendar_events` row with a rule (a small RRULE subset: DAILY/WEEKLY/MONTHLY, INTERVAL, BYDAY incl. `2WE` / `-1FR`, BYMONTHDAY incl. `-1`, UNTIL, COUNT). Dates are expanded when read (bot lists, day view, daily summary; web `/api/calendar`), so there are no pre-made rows. In Google it is one recurring event (RRULE + EXDATE), so Google's own reminders fire on every date.
- "Only this time" = an exception date on the series (+ a separate row, `series_id`, when it was moved/changed); "this and the following" = the series is cut (`UNTIL`) and a new one starts when something is changed; "whole series" = the row itself.
- `lib/recur.js` is the single source of truth for the rule maths. The bot carries a generated copy (`tools/sync_recur.py` in the bot repo rewrites the `rc*` block of `jarvis-line-bot.js`) — change `lib/recur.js`, run the script, paste the bot file.
- The web never changes a series directly: `/api/calendar/[id]` (PATCH/DELETE with `scope` + `occ`) goes through the bot's `/internal/calendar-series-op`. Without a scope the API answers 409 `scope_required`.
- A repeating appointment always ends: with no end given it gets a default (every day → 3 months, every week → 6 months, every month → 1 year; `defaultUntil()` in `lib/recur.js`); the bot's card says so and offers "➕ ต่ออีก …" (op `extend`, also on the web: ➕ in the editor → PATCH `{ extend: true }`). Series made before this change keep no end and are not touched. The web form has no "never" option.
- Not supported (said so in chat): yearly repeats; changing the weekday of a multi-weekday series as a whole.

## 3) File storage

The web app no longer uses R2. Photos/files live in each user's own Google
Drive, written by the bot Worker. If a user hasn't connected Google, the
web app shows a "connect Google Drive" link (the Worker returns it as
`connectUrl`).

## 4) Configure environment variables

Copy `.env.example` to `.env.local` for local dev, and set the same
values in **Cloudflare Pages → your project → Settings → Environment
variables** for production. Generate `SESSION_SECRET` with:

```
openssl rand -hex 32
```

## 5) Install and deploy

```
npm install
npm run pages:build
npm run pages:deploy
```

(Or connect the repo to Cloudflare Pages directly for git-push deploys —
either works, `next-on-pages` handles the edge-runtime build either way.)

## 6) Add the "get my LINE userId" bot command

Already added to the Worker's `matchExplicitCommand` in this drop —
users can send "รหัสผู้ใช้" to the bot to get their own LINE userId,
which they send to you after paying via the PromptPay QR you show them
manually. You then paste it into `/admin` on the web app.

## 7) The manual Premium flow, end to end

1. You show the customer a PromptPay QR (personal QR from your banking
   app — no gateway integration exists yet, this is intentionally manual)
2. Customer pays, sends you a screenshot + their LINE userId (via the
   "รหัสผู้ใช้" command above)
3. You check the payment landed in your bank app
4. Go to `https://<your-pages-domain>/admin`, enter the admin password
   (`ADMIN_SECRET`), paste their LINE userId, submit
5. Their `users` row flips to `is_premium = true`, `premium_until` = now
   + 30 days, quota = 5GB — takes effect immediately on both the bot
   and any future web app upload, no redeploy needed

## Known gaps / decisions deferred to a later phase

- **No automatic renewal reminder** — premium_until just lapses silently
  right now; a scheduled check + LINE push reminder near expiry would be
  a good Phase 1.5 addition if you want it before real payment automation.
- **Quota check is check-then-act**, not atomic — fine at expected scale,
  flagged here so it isn't forgotten if usage grows a lot.
- **ADMIN_SECRET is a single shared password**, not tied to your own LINE
  account — acceptable since you're the only admin; revisit if that changes.
- Real gateway integration (GB Prime Pay/Omise webhook) is intentionally
  NOT built yet — swap the admin form's manual submit for a webhook
  handler once a merchant account exists; the `users` table/RPCs don't
  need to change for that, only how `is_premium`/`premium_until` get set.

## Phase 2 additions (this drop): Admin console + user dashboard

- **`/admin`** — password-gated user table: search by name/userId/phone,
  see tier + quota at a glance, Grant/Extend or Revoke Premium per row
  (replaces the old single-form version). Backed by
  `app/api/admin/users` (list) and `app/api/admin/revoke-premium`.
- **`/dashboard`** — the actual Premium/Free user-facing page:
  profile (from LINE Login), quota progress bar, a one-time phone
  number field, and a file list (view/delete) mirroring the bot's
  "📁 ไฟล์" menu — same `user_files` table, so a file from LINE shows
  up here and vice versa.
- **`/login`** — simple LINE Login entry point that `/dashboard`
  redirects to if there's no session.
- **Phone numbers**: LINE does NOT expose phone numbers through normal
  LINE Login — that requires a separate "LINE Profile+" corporate
  contract with LINE, not viable here. The dashboard instead asks the
  user to type it in ONCE (`/api/me/phone`); the admin console then has
  it on hand for every future Premium request without asking again.

Run `webapp_phone_number.sql` in Supabase before deploying this drop
(adds `users.phone_number`).

## User cap + waitlist (this drop)

- Total registered users is hard-capped (default 200, `USER_CAP`), enforced
  at the LINE "follow" event (someone adding the bot) in the Worker —
  existing users are never retroactively blocked.
- Each active Premium subscriber raises the cap by `PREMIUM_CAP_BONUS_SLOTS`
  (default 5). Granting Premium via `/admin` automatically checks the
  waitlist and promotes/notifies people, oldest-first, up to however
  much room just opened.
- **Set `USER_CAP` and `PREMIUM_CAP_BONUS_SLOTS` to the SAME values on
  both the Worker and this web app** — they're duplicated because each
  runtime does its own math (Worker enforces on follow, web app
  recomputes when granting Premium). Mismatched values won't break
  anything but will make the two sides disagree about how much room
  exists until you fix it.
- Requires `LINE_ACCESS_TOKEN` here too (same value as the Worker's) so
  this app can push the "you're in!" notification directly — this is
  the one thing the web app does that needs LINE Messaging API access
  outside of the bot itself.
- Run `waitlist.sql` in Supabase before deploying this drop.

## Local testing without LINE / Supabase / Drive

```
MOCK_MODE=1 NEXT_PUBLIC_MOCK_MODE=1 SESSION_SECRET=<32+ chars> npm run dev
```

Then open `/login` and use the "[test]" links (`/api/auth/dev-login?user=demo`
or `?user=nodrive` for a user without Google Drive). Data is in memory
(`dev/mockSupabase.js`, seeded by `dev/mockSeed.js`; Drive by
`dev/mockBot.js`). These paths are disabled when `NODE_ENV=production`, so
they cannot be reached on the deployed site.

## App features worth knowing (mobile-first)

- Bottom tab bar on phones (วันนี้ / โน้ต / งาน / นัดหมาย / เงิน / ไฟล์), top tabs on desktop
- `/dashboard/today` landing page: next appointments, open tasks, today's spending, recent notes, quick add and one search across everything
- Calendar: month grid + list; add / edit / cancel (syncs to Google Calendar via the bot Worker)
- Ledger: cards grouped by day, add / edit / delete
- Deletes can be undone for 6 seconds (the real DELETE only fires afterwards)
- PWA: `public/manifest.webmanifest` + `public/sw.js` (installable, notes list readable offline)
- Settings (avatar menu): theme (auto follows the phone), text size
- Optional env `NEXT_PUBLIC_LINE_OA_URL` adds an "open Jarvis in LINE" button on the Today page
- `POST /api/calendar` and `POST /api/expenses` insert rows directly — they assume the
  columns used in those routes exist (user_id, title, start_time, end_time, location,
  description, reminder_minutes, status / type, amount, category, memo).

## Teaching Jarvis (no AI)

`/dashboard/memory` lists what the person has taught the LINE bot ("จำไว้ว่า ทางด่วน = เดินทาง", reminders, locations)
and what it learned from their category corrections; they can add or forget entries there. Table: `user_lexicon`
(`jarvis-line-bot/user_lexicon.sql`, run once in Supabase). Rules are per person, plain data, and used by the bot
before the AI. The pages work without the table (they show a setup hint).

## 2f) Chat in the web app (`/dashboard/chat`)

The app opens on the chat page by default; the settings menu (top right) has "หน้าแรกเมื่อเปิดแอป" = 💬 แชท / 🏠 วันนี้, kept in the `jarvis_start` cookie (`lib/startPage.js`; a cookie, not localStorage, so the server can use it) — one choice per browser/device. `/`, the LINE / Google login redirects and a LIFF link with no `to` read it (default chat → `/dashboard/chat`); the bot's "เปิดเว็บแอป" buttons open `/` so they follow it too ( the dev-only `/api/auth/dev-login` still lands on `/dashboard/today` so the old Playwright suites keep working). "แชท" is the first tab of the bottom bar and the top bar (`NAV_TABS`), like notes / calendar / files; the 🏠 วันนี้ page is still a tab. The page is a chat like the LINE one. The web app has no brain of its own and uses no AI: `POST /api/chat` ({ text } or { postback: { data, params } }) calls the bot Worker's `/internal/chat`, which runs the very same handlers as a LINE message/button tap (same data, same conversation state, same daily AI quota) and returns the replies as LINE message objects instead of sending them to LINE. `app/dashboard/chat/_flex.jsx` draws them (flex bubble/carousel, box, text, button, image, separator; postback / message / uri / datetimepicker actions; quick-reply chips under the last answer). A LIFF link (`liff.line.me/…?to=/dashboard/…`) opens that page inside the app. History is kept in `localStorage` only (last 60 items) and is NOT linked with the LINE chat history (decided: the data is shared, the conversations are not; the page says so in a note). No image/file sending from the chat (use the Files page). Needs the new bot file (the `/internal/chat` route); without it the chat says it could not reach the bot.

## 2g) Running the same code under another name (e.g. "Friday")

One codebase, several bots. The name is a setting, not code:

- **Web app** — build variable `NEXT_PUBLIC_BRAND_NAME` (Cloudflare → the Worker's *Build* variables, not runtime ones: it is applied while building). `tools/brandLoader.cjs` (wired in `next.config.js`) replaces the capitalised "Jarvis" in `app/` and `lib/` — screens, guide text, page titles, the PWA manifest (`app/manifest.webmanifest/route.js`) — with it; unset or "Jarvis" = no change at all. Lower-case `jarvis` (storage keys, cookie names, addresses) is never touched. Only letters, digits, space and `. _ -` are kept (max 30). Check: `NEXT_PUBLIC_BRAND_NAME=Friday npm run dev`.
- **LINE bot** — variable `BOT_NAME` on the bot Worker (same rule: letters/digits/space/`. _ -`, max 30, default "Jarvis"). Everything the bot sends — LINE replies and pushes, the web chat's answers, web-push notifications, the privacy page, the Google Sheets file name — goes through `brandify()`. `GOOGLE_SITE_VERIFICATION` sets the Google verification tag of the privacy page (default = Jarvis's own; empty = no tag).
- Not covered by the name switch (set per instance): the LINE channels and their names / pictures (LINE console), the logo and PWA icons in `public/` (`logo-head.png`, `icon-*.png`, `apple-touch-icon.png`, favicons — replace the files for the other bot), the colours, the Worker / R2 / Supabase settings.
- Keep `BOT_NAME` (bot) and `NEXT_PUBLIC_BRAND_NAME` (web) the same.
- **Voice (man / woman):** Jarvis speaks as a man ("ครับ", "ผม"). `BOT_GENDER=female` (bot) and `NEXT_PUBLIC_BRAND_GENDER=female` (web, a build variable) make the same text read as a woman: "ครับ" → "ค่ะ" (at the end of a question "คะ", "นะครับ" → "นะคะ") and the bot's "ผม" → "ฉัน" (`BOT_PRONOUN` picks another word, e.g. ดิฉัน / หนู). The bot applies it to everything it sends (LINE replies and pushes, the web chat's answers, web-push notifications — also what the AI wrote); the web app applies it while building (`tools/persona.cjs`, via the same loader as the name). Limit: a person's own words that the bot shows back inside its cards (a note called "ขอบคุณครับ") are shown in the bot's voice too — what is stored is never changed. Default = male = no change.
- **Logo and icons per instance:** `brands/<instance>/brand.json` ({ "name", "gender" }) and `brands/<instance>/public/*` (`logo-head.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `favicon-48.png`, `favicon.ico`). `npm run deploy:<instance>` (`tools/deploy-instance.mjs`) lays these over `public/` for the build and puts the originals back afterwards, and sets the two build variables from `brand.json`. The LINE OA's own picture is set in the LINE console.

## Group space (web app for LINE groups)

Every LINE-verified member of a group can open that group's notes, tasks and appointments in the web app.

- The bot (`@bot เว็บ` in the group) sends a signed link; `/api/space/enter` stores cookie `jarvis_space=g:<groupId>` (httpOnly).
- `lib/space.js` `getSpaceSession` swaps the session owner to the group id (`lineUserId` = group, `actorId` = the real person) after the bot's `/internal/group-member` confirms membership with LINE (cached 5 min yes / 30 s no). Forged cookies show nothing.
- Hidden in a group space: expenses, contacts, personal settings. Rows show "เพิ่มโดย" from the `created_by` column (`group_created_by.sql`, optional — the code retries without it).
- Google-only web accounts (no LINE id) cannot enter group spaces.

- **⚙️ กลุ่ม tab** (`/dashboard/group`): Google of the group (connect / switch / disconnect through the bot's `/internal/group-settings`), the group's file-saving and quote switches, "my reminders for this group" (`group_push_optin`) and the 30-day trash (`/api/trash`; copies are made by `trashRow()` here and by the bot's `trashGroupRows()` for deletes from LINE). `group_trash.sql` creates `group_trash`, `group_push_optin`, `group_push_log` and `notes.updated_by`.
- **Edit conflicts** (group notes only): the editor sends `base_updated_at`; if someone else saved since, `PATCH /api/notes/:id` answers 409 and the page offers keep-mine-as-new-note / take-theirs / overwrite (`force: true`).
- Group reminders are sent by the bot's cron (Web Push to members who opted in); the notification opens `/api/space/enter?g=<id>&to=/dashboard/...`.

## Lists that load bit by bit, and light tasks (`list_light.sql`)

Tasks, money and past appointments load 50 rows, then the next 50 as the person scrolls near the end (`app/dashboard/_paged.jsx` + `lib/paging.js`; API: `?limit=&offset=&sort=`). Without `limit` the API answers as before, so an old copy of the app in an open tab keeps working. Task lists carry the first 200 characters of the details (`partial: true`) and the checklist progress counted by the database; the whole text is fetched with `?ids=` before a task is opened or converted. The money totals come from `expense_totals()` over all entries. Run `list_light.sql` once in each Supabase project; until then tasks are sent whole and the totals are added up from small rows.

There is no storage / notes / tasks quota any more (the `/api/quota` route is gone); the daily AI limit in the bot is the only limit. The user cap + waitlist is unchanged.
