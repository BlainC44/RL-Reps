# RL Reps — project context for Claude

Open-source (MIT) learning site for deliberate practice in Rocket League. Owner: Blain College (GitHub `BlainC44`). Live at https://theblaincollege.com.

Success metric: a gamer finishes a course, comes back the next day, and starts more reps.

If `CLAUDE.local.md` exists next to this file, read it too: it holds the AWS deploy details.

## How it's built

- Zero-dependency Node.js (>= 22). `node:http`, `node:crypto` (scrypt passwords, HttpOnly session cookie), JSON file store.
- `server.js`: wires up the API, `/media/<course>/<path>` and the static SPA. Static files are sent with `Cache-Control: no-cache`, so visitors get new JS/CSS after a deploy without a hard reload.
- `lib/api-v1.js`: the REST API at `/api/v1` (route list at the top of the file). The SPA uses only this.
  - Resources: `users` (`POST` = sign up, `/users/me`, `/users/me/streak`), `users/me/progress/:courseId/:unitId` (`PUT` = done, `DELETE` = undo), `sessions` (`POST` = log in, `DELETE /sessions/current` = log out), `courses[/:id[/units[/:unitId]]]`, `packs[/:code]`.
  - Lists are paged with `?page=&perPage=` (default 20, max 100; search defaults to 10): a `pagination` object plus a `Link` header. Search pages one group at a time with `type=courses|lessons|packs`.
  - Errors are `{ error: { code, message } }`. Uses 201 + `Location`, 204, 401, 404, 405 + `Allow`, 409, 415, 422. GETs send an `ETag` and answer `If-None-Match` with 304.
  - The old unversioned `/api/login|logout|me|courses|progress` routes in `server.js` still work (`/api/register` now answers 410: it couldn't take an email), with a `Deprecation` header, for tabs open on the old front end. Remove them in a later release.
  - Docs: `lib/openapi.js` is the OpenAPI 3 spec, served at `/api/v1/openapi.json`. Swagger UI is at `/api/docs` (`public/api-docs.html`, loads swagger-ui-dist 5.17.14 from jsDelivr with integrity hashes). A test fails if the spec and the routes in `api-v1.js` drift apart, so update both together.
  - Browsable API: a browser opening any `/api/v1` GET URL (Accept: text/html) gets a styled, clickable page (`lib/api-browser.js`). Apps get JSON; `?format=json` forces JSON. `GET /api/v1` is a start page of links.
  - Not done yet: bearer tokens for non-browser apps, CORS, login rate limiting.
- `lib/store.js`: users (with email), sessions (30 days), progress, practice days → streak, password resets (only a SHA-256 of each token is stored). Data file: `data/db.json` (`DATA_FILE` env).
  - `lib/dynamo-store.js`: the same methods on one DynamoDB table (`pk`/`sk`, TTL `ttl`; layout at the top of the file), via `lib/dynamo.js` (a tiny SigV4 DynamoDB client, no SDK). Every store method is awaited by callers, so either store works. `createApp({ store })` picks one.
  - `importFrom(data)` copies a JSON store's data into DynamoDB (`scripts/migrate-to-dynamo.js`, or `MIGRATE_TO_TABLE=<table>` at server startup).
- AWS Amplify version (built 2026-12-03; running on the Amplify test address, domain not switched yet): `lambda.js` runs the app as a Lambda function via `lib/lambda-adapter.js` (Function URL events ↔ Node req/res). `scripts/build-amplify.js` makes `dist/site` (pages + course pictures for Amplify Hosting) and `dist/api.zip`. `amplify.yml`, `customHttp.yml`, `infra/rl-reps.json` (CloudFormation: table, function, URL, permissions) and the setup steps in `infra/README.md`.
- Accounts: sign-up needs an email (unique, case-insensitive). `#/account` changes email or password (both need the current password; a password change signs out other devices). `#/forgot-password` emails a one-time link to `#/reset-password?token=…` (60 minutes, single use; signs out everywhere, signs in here). Accounts made before emails were required get a blocking "Add your email to continue" screen (email + current password) on every page until they add one (`addEmailView` in `public/app.js`).
- `lib/mailer.js`: `MAIL_MODE=log` (default locally) prints emails to the server log; `off` (default in production) makes "forgot password" answer 503 "not switched on yet". `ses` sends through Amazon SES (`lib/aws.js`: SigV4 signing + instance-role credentials, no SDK). `PUBLIC_URL` (set in `.ebextensions`) is the base for emailed links.
  - SES status: domain theblaincollege.com verified (Easy DKIM, us-east-2). Production access approved 2026-11-24 (out of the sandbox). `.ebextensions` sets `MAIL_MODE: ses`; set it to `"off"` to switch email off. Sender: `RL Reps <no-reply@theblaincollege.com>`.
- `lib/courses.js`: loads and validates every course at startup. A missing media file or bad pack code throws.
- `lib/markdown.js`: small HTML-safe Markdown renderer with three extras:
  - `![caption](media/x.svg)` on its own line → figure. Files named `*-clip.*` get a "looping clip" chip.
  - `![caption](https://www.youtube.com/watch?v=ID&t=56)` → youtube-nocookie embed.
  - `:::packs` … `:::` block, one line per pack: `CODE | Name | Creator | Difficulty | Why | featured`. Creator/difficulty may be blank; `featured` = featured by Psyonix. Code must match `XXXX-XXXX-XXXX-XXXX` (hex).
- `public/`: vanilla JS SPA, hash routes `#/`, `#/login`, `#/register`, `#/course/:id/:unit`. Homepage groups courses by `section`.
  - Homepage course list is paged, 12 per page (`#/?page=2`, numbered pager, Back works). Search results page each group (courses, lessons, packs) separately, 8 at a time.
  - Homepage search box (`/` focuses it, Esc clears, Enter opens the top result, `#/?q=…` links to a search). It calls `GET /api/v1/search`.
- `lib/search.js`: search index built at startup from every course, lesson and training pack, so new courses are searchable with no extra work.
  - Every word must match; word starts, one-letter typos, words typed together (`powershot`) and course initials (`far`, `dar`) all work.
  - Lesson text is searched without headings and pack cards (packs are their own result group).

## Courses (`courses/<id>/course.json` + Markdown units + `media/`)

| Order | Course | Section | Lessons |
| --- | --- | --- | --- |
| 1 | Aerial Foundations | For beginners | 5 |
| 2 | Recovery & Movement | For beginners | 4 |
| 3 | Backboard Defense | For beginners (tagged Intermediate) | 6 |
| 4 | Free Air Roll | Intermediate | 4 |
| 5 | Shooting & Power Shooting | Intermediate | 5 |
| 6 | Shooting with Free Air Roll | Intermediate | 4 |
| 7 | Directional Air Roll | Intermediate | 4 |
| 8 | Small Pad Pathing | For beginners | 4 |
| 9 | Air Dribbling | Advanced (new section) | 5 |

The house outline. Follow it for every new course:

- **Read-first text unit:** has an overview diagram.
- **Drill units**, in this order:
  1. `# Goal`
  2. Real gameplay YouTube embed. Check it's embeddable with YouTube's oEmbed endpoint first.
  3. Inputs clip (`*-inputs-clip.svg`).
  4. `# Cues`, with the step-by-step picture (`*-steps.svg`).
  5. Common mistakes.
  6. `# Setup`.
  7. `# Training packs` (`:::packs`).
  8. `# A rep counts when…`
- **Last unit:** ends with "You finished the course 🎉".

Pack codes and pack facts must come from a real source: Psyonix's featured lists on rocketleague.com, Dignitas guides, or a creator's own video description. Leave creator or difficulty blank rather than guess.

## Visuals

`npm run media` runs `scripts/build-media.js`, which generates original animated SVGs:
- side-view comic strips
- top-down diagrams
- behind-the-car roll strips
- controller clips (stick + buttons, slowed down)

Every label must go through `esc()`, since a raw `&` breaks the SVG. After changing visuals, render them and look for overlapping labels.

## Commands

- `npm start`: dev server on :3000 with auto-restart (`--watch-path`).
- `npm run serve`: production (what the Procfile runs).
- `npm test`: 43 tests (`test/dynamo.test.js` reruns the whole app suite on the DynamoDB store against an in-memory fake, `test/fake-dynamo.js`). Covers rendering, that every drill has video + inputs clip + packs, pack-code validation, media/static traversal, the full rep loop, the v1 REST API, that the OpenAPI spec matches it, search, paging, and accounts/password resets.
- `npm run media`: rebuild SVGs.
- `npm run build:amplify`: build `dist/site` and `dist/api.zip` for Amplify + Lambda.
- `npm run db`: build `data/rl-reps.db`, a SQLite copy of all content, using `node:sqlite`. Add `-- --users data/db.json` to import accounts/progress.
  - Tables: sections, courses, units, videos, media, unit_media, training_packs, unit_packs, users, sessions, progress, practice_days.
  - Views: course_overview, pack_usage.
  - The live app does not read it yet.

## Hosting (summary)

AWS Elastic Beanstalk (Node, Amazon Linux 2023, one t3.micro, us-east-2) behind CloudFront with HTTPS. Domain theblaincollege.com is in Route 53.
- App data persists in `/var/app/rlreps-data/db.json`; `.platform` hooks create the folder.
- `.ebextensions/01-env.config` sets `NODE_ENV`, `DATA_FILE`, `COOKIE_SECURE`.
- Deploy = zip `HEAD` (`git archive`) and upload via EB "Upload and deploy". The user picks the file themselves in the browser dialog.
- **Amplify (new, test address until the domain moves):** pushing to `main` deploys. Amplify app `d176mfqkeso1qt` runs `npm test`, builds `dist/site`, and uploads `dist/api.zip` to Lambda `rl-reps-api` (service role `rl-reps-amplify-build`, env `API_FUNCTION_NAME=rl-reps-api`). No zips to pick.
- IDs and the step-by-step flow are in `CLAUDE.local.md`.

## Status (2026-12-03)

- **Outage 2026-11-27 to 2026-12-03, now back.** AWS restricted the account around 14:14–14:33 US Eastern on Nov 27: the domain went to `clientHold`, the EB environment to "Suspended", and the CloudFront/EB hostnames stopped resolving. Nothing was deleted.
  - AWS Support case **179632221800088** (misfiled by AWS's assistant as an SMS limit increase; Blain replied asking for Account and Billing). The registry lifted `clientHold` on 2026-12-03 at 18:20 UTC.
  - Checked 2026-12-03 after: domain and www resolve to CloudFront, the live site and API answer through CloudFront → nginx, v0.14 behaviour confirmed (9 courses, `/api/register` 410, reset email on, search).
  - Still odd: the EB console still shows health "Suspended" with no new events since Dec 1 ("Unable to assume role" / service role "missing permissions"). The app serves fine, but check EB health and the service role before the next deploy; a deploy may fail until EB can use its role again.

## Status (2026-11-24)

- Live version: **v0.14**, deployed 2026-11-24 from commit `5a4ddd4`. Health OK.
  - Every account must have an email: older accounts get a blocking "Add your email to continue" screen; the old `/api/register` route answers 410.
  - v0.13 (`5ad8f57`) added account emails, Account settings (`#/account`) and Forgot password with reset emails sent through Amazon SES (checked live: `POST /api/v1/password-resets` answers 202, so email is on). A real end-to-end reset (inbox → link) still needs Blain to try with his own email.
  - v0.12 (`0bca8a1`) fixed a stray "null" under one-page course lists and search groups (page content now goes through `fill()` in `public/app.js`, which skips empty pieces).
  - v0.11 (`44711b8`) added search (homepage box + `GET /api/v1/search`), pagination (homepage, search groups, API lists), `Cache-Control: no-cache` on static files, and https in the browsable API's curl line.
  - Earlier the same day: v0.10 (browsable API, `/api/v1` start page) and v0.9 (REST API at `/api/v1`, Swagger docs at https://theblaincollege.com/api/docs).
  - The old unversioned `/api/*` routes still answer, marked deprecated.
- GitHub is up to date (pushed 2026-12-03, `7cac9fb`). The GitHub token is saved in the Mac's Keychain (osxkeychain), so `git push origin main` works without prompting until the token expires.
- Known: signed-out visitors get a 401 from `GET /api/v1/users/me`. EB health counts these as 4xx errors; fine at current traffic, but watch health once traffic grows.
- Expect a brief CloudFront 504 for ~10s, and EB health "Info", while EB restarts the app during a deploy.
- Next deploy should be v0.15.

## Open questions for the user

- Backboard Defense is tagged Intermediate but sits under "For beginners". Move it to the Intermediate section?
- Switch the live app from `db.json` to the SQLite database? This needs a careful migration of the live accounts on the server.

## Working with Blain

- Wants things done for him end to end, with short plain-language updates.
- His Mac runs an older macOS (< 13.5), so Node 22 LTS, not newer.
- Never type passwords or payment details; he enters those.
- Commit as `Blain College <BlainC44@users.noreply.github.com>`.
