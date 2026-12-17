# RL Reps — project context for Claude

Open-source (MIT) learning site for deliberate practice in Rocket League. Owner: Blain College (GitHub `BlainC44`). Live at https://rlreps.net (since 2026-12-10; the old address theblaincollege.com forwards there).

Success metric: a gamer finishes a course, comes back the next day, and starts more reps.

If `CLAUDE.local.md` exists next to this file, read it too: it holds the AWS deploy details.

## How it's built

- Zero-dependency Node.js (>= 22). `node:http`, `node:crypto` (scrypt passwords, HttpOnly session cookie), JSON file store. Outside services (DynamoDB, SES, Claude) are called with small fetch clients in `lib/`, not SDKs.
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
  - SES status: domain rlreps.net verified 2026-12-10 (Easy DKIM, us-east-2; theblaincollege.com is verified too). Production access approved 2026-11-24 (out of the sandbox). `.ebextensions` sets `MAIL_MODE: ses`; set it to `"off"` to switch email off. Sender: `RL Reps <no-reply@rlreps.net>` (CloudFormation `MailFrom`).
- `lib/courses.js`: loads and validates every course at startup. A missing media file or bad pack code throws.
- `lib/markdown.js`: small HTML-safe Markdown renderer with three extras:
  - `![caption](media/x.svg)` on its own line → figure. Files named `*-clip.*` get a "looping clip" chip.
  - `![caption](https://www.youtube.com/watch?v=ID&t=56)` → youtube-nocookie embed.
  - `[text](/course/<id>/<unit>)` → a link to another lesson on the site (same tab); a test checks the target exists.
  - `+++ Title | Difficulty` … `+++` block → a dropdown (`<details>`) with any Markdown inside, packs included. Beginner/Intermediate/Advanced/Expert get colored tags.
  - `:::packs` … `:::` block, one line per pack: `CODE | Name | Creator | Difficulty | Why | featured`. Creator/difficulty may be blank; `featured` = featured by Psyonix. Code must match `XXXX-XXXX-XXXX-XXXX` (hex).
- `public/`: vanilla JS SPA with real addresses (history API, since 2026-12-11): `/`, `/login`, `/register`, `/account`, `/advertise`, `/founder`, `/course/:id`, `/course/:id/:unit`.
  - Founder page `/founder` (2026-12-14): its text is in `public/partials/founder.html`, used by both the ready-made page (`lib/pages.js`, `ProfilePage` + `Person` JSON-LD, in the sitemap) and the app (`founderView` loads it). Linked in the header (hidden under 600 px) and footer. The photo spot shows "BC" initials until Blain sends a picture. Old `#/…` links are turned into these on load. Homepage groups courses by `section`.
  - SEO: `lib/pages.js` makes a ready-made page for each address (own `<title>`, description, canonical, og tags, text inside `<main>`, video players swapped for links) plus `sitemap.xml` and `robots.txt`. `server.js` sends them; `build-amplify.js` writes them as `course/<id>.html` / `course/<id>/<unit>.html`, which Amplify serves without the `.html`. Form pages are `noindex`. The app sets the title as you move around (`setPage`).
  - Titles say "Rocket League" (what people search): course `Rocket League <Course>: Free Training Course | RL Reps`, lesson `<Lesson> · Rocket League <Course> | RL Reps`. Same format in `lib/pages.js` and `public/app.js` (`courseTitle`/`lessonTitle`); keep them in step.
  - JSON-LD (schema.org): homepage `WebSite` + `ItemList` of courses; course `Course` (free, online, workload, syllabus) + `BreadcrumbList`; lesson `LearningResource` (part of its course) + `BreadcrumbList`. None on `noindex` pages. Homepage preloads the hero picture; pages without a cover use it as their preview image.
  - Look: Material Design 3, hand-written in `style.css` (`--md-sys-*` tokens, dark scheme from #FF7A1A; old names like `--panel`/`--accent` are aliases the API pages use). No UI library. Header logo: the orange "RL" box has the Rocket League icon faintly behind the letters (`public/img/rocket-league.svg` from the open-source Dashboard Icons set, `.brand-mark::before`; live 2026-12-11; Blain says his Epic license covers it, swap it out if the site ever earns money). Course pages show lessons as cards (`unit-grid`), next lesson highlighted.
  - Homepage course list is paged, 12 per page (`#/?page=2`, numbered pager, Back works). Search results page each group (courses, lessons, packs) separately, 8 at a time.
  - Homepage search box (`/` focuses it, Esc clears, Enter opens the top result, `#/?q=…` links to a search). It calls `GET /api/v1/search`.
- Question bot ("Ask a question", bottom right; `setupChat` in `public/app.js`): `POST /api/v1/assistant/questions` → `lib/assistant.js` → `createChat(model)` → Amazon Bedrock Converse API via `lib/bedrock.js` (fetch + SigV4 from `lib/aws.js`, the Lambda role's credentials, no key).
  - Model: **Amazon Nova Micro**, US inference profile `us.amazon.nova-micro-v1:0` (since 2026-12-11; the cheapest model on the account, ~$0.0002 a question). `BOT_MODEL` changes it; a `claude-…` id goes to the Claude Messages API via `lib/claude.js` instead (needs `ANTHROPIC_API_KEY`; refusal `fallbacks: "default"` except on Haiku). IAM: policy `rl-reps-question-bot` (`QuestionBotPolicy`, a separate resource so adding it doesn't ripple to the function) on the API role allows only Nova Micro (the profile + its 3 US regions).
  - The whole site's lesson text + pack codes (~25k tokens) is the system prompt, with a Bedrock `cachePoint` after it (5 min). Built once at startup: keep it free of dates/per-request text or caching breaks.
  - Answers cite lessons as `[[course/unit]]` (turned into links); unknown refs and pack codes not on the site are stripped.
  - Limits per UTC day via `store.countHit` (both stores): 20 per account/IP (`BOT_VISITOR_DAILY_LIMIT`), 300 site-wide (`BOT_DAILY_LIMIT`). No AWS credentials (e.g. locally) → 503 "isn't switched on yet". Steps and costs in `infra/README.md`.
  - Chat is kept per tab in sessionStorage.
- Ad spot (`setupAd` in `public/app.js`): "Put your ads here" card slides in bottom left after 20 s; closing hides it for 24 h (localStorage). No ad network yet.
  - The card links to `#/advertise` (`advertiseView`; also in the footer): what's on offer plus a contact form → `POST /api/v1/ad-inquiries`.
  - Each message is saved (`store.saveAdInquiry`; DynamoDB `ADINQ#…`, kept 2 years) and emailed to `ADS_INBOX` with Reply-To = the sender. No `ADS_INBOX` → saved and logged only.
  - `ADS_INBOX` comes from the CloudFormation parameter `AdsInbox` (blank until Blain sets it in a stack update, e.g. with the bot key). Limits: 5 per IP per day; hidden `website` honeypot field.
- Make a course (2026-12-14): signed-in members build their own courses at `/create` (header "Make a course", homepage promo). Private + share link (Blain's choice): only the maker lists/edits them; anyone with `/made/<id>` can read; not on the homepage, in search or the sitemap (`noindex`, robots `Disallow: /made/`).
  - Clickable guide: pick a template (Teach a mechanic / Training pack playlist / Daily practice routine), answer a few chip/text questions, and `POST /api/v1/users/me/courses` builds an outline (house order for drills). Templates, limits and checks live in `lib/member-courses.js` (`GET /course-templates` serves them to the guide).
  - Editor `/create/<id>` (`courseEditorView`): course details, lessons with Markdown + toolbar (YouTube clip, Training pack, Dropdown…), reorder/add/delete, Save (`PUT /member-courses/<id>`). Lines starting with `//` are tips only the maker sees; headings left empty are hidden from viewers.
  - Safety: same escaped Markdown renderer; only YouTube/Vimeo links may stand on their own line (no pictures/uploads, `checkFigure`), pack codes must be valid. Limits: 25 courses per account, 15 lessons, 6000 characters a lesson, 20 new courses a day. No progress saving on member courses yet (rep counter only).
  - Store: `getMemberCourse`/`listMemberCourses`/`saveMemberCourse`/`deleteMemberCourse` in both stores (DynamoDB `MCOURSE#<id>` + `USER#<name>`/`MCOURSE#<id>`).
- Training pack finder `/packs` (2026-12-15; header "Pack finder", footer, and "Open in the pack finder" on homepage pack results): search every pack by what you want to train, quick-pick chips, filters for category, difficulty tier and Psyonix-featured. `GET /api/v1/packs?q=&category=&tier=&featured=true`. Packs are matched through the courses/lessons that use them plus everyday words per category (`CATEGORY_WORDS` in `lib/search.js`), so "saves" finds defense packs. `tier` groups the free-text difficulty (`packTier` in `lib/api-v1.js`; "Pro pack" gets no tier). Indexable ready-made page lists every code by category (`packsBody` in `lib/pages.js`, in the sitemap). A test checks every quick pick finds packs. New packs still come only from lessons (with a real source).
- Messages between members (2026-12-15; `lib/messaging.js`, route list at its top): header "Messages" and "Friends" (badges, kept visible on phones), `/messages`, `/messages/new`, `/messages/<name>`, `/messages/g/<id>`, `/friends`, profiles `/u/<name>` (all `noindex`, robots `Disallow`).
  - Looks like a phone's messages app (Blain asked, 2026-12-15): thread rows, grouped bubbles with tails, time dividers after 15 min, pill text box pinned at the bottom (`body.in-chat` hides footer/bot/ad; `fitChat` sizes it under the header).
  - Friends (2026-12-15): requests (accept by asking back), `GET /players?q=` finds a player by exact RL Reps or Discord username only (signed in; hides people who blocked you). Friends skip message requests; becoming friends opens a waiting request. Blocking ends a friendship. Store: `getFriendship`/`listFriendships`/`saveFriendship`/`deleteFriendship`, `findByDiscordName` (DynamoDB `FRIEND#a|b`, `DISCORDNAME#<name>`).
  - Group chats (2026-12-15): friends only, 3–10 players, `/users/me/groups`. Anyone renames or adds their own friends; only the creator removes; leave anytime (last one out deletes). System notes (`system: true`) for start/add/remove/leave/rename. Blocked players' messages come back `hidden`. Stored as conversations with `kind: 'group'`, key `group:<id>`.
  - Message requests (Blain's choice): anyone signed in sends one first message; nothing more until the other person accepts (decline/take back deletes it). Block stops messages both ways; Report saves (`REPORT#…`, 2 years) and emails `REPORTS_INBOX` (else `ADS_INBOX`) with the last 30 messages if ticked. Limits per day: 20 new requests, 400 messages, 10 reports.
  - Live updates (2026-12-15): while a tab is open (and visible) the app checks `GET /users/me/notifications` every 4 s (`liveCheck` in `public/app.js`): header badges update, a pop-up with Accept shows new friend requests (not on `/friends`), and `/friends`, `/messages` and `/u/<name>` redraw when its `stamp` changes (not while you're typing).
  - Messages are plain text (shown with textContent) and can carry a training pack (code checked; packs from lessons get their name and an "on RL Reps" mark). "Send to a player" on pack finder and lesson pack cards opens `/messages?pack=CODE`. An open chat checks for new messages every 5 s (`?after=`).
  - Connect Discord (Blain's choice: verified): `GET /api/v1/discord/connect` → Discord OAuth (scope `identify`) → `/discord/callback` (state cookie checked) → `/account?discord=linked|cancelled|taken|error|off`. One Discord account per RL Reps account. Profiles show the Discord name, never its id. Off until the Lambda has `DISCORD_CLIENT_ID`/`DISCORD_CLIENT_SECRET`/`DISCORD_REDIRECT_URI` (steps in `infra/README.md`; Blain makes the Discord app and pastes the secret).
  - Store: `getConversation`/`listConversations`/`saveConversation`/`deleteConversation`/`addMessage`/`listMessages`, `setBlock`/`listBlocks`, `saveReport`, `getDiscord`/`setDiscord` in both stores (DynamoDB `CONV#a|b`, `MSG#…`, `BLOCK#…`, `DISCORD#<id>`).
- Player profiles (2026-12-15): each player picks their current rank (no goal rank: Blain took it out), main playlist, up to 4 "working on" goals, playstyle, platform, region, hitbox, "looking for teammates", a 200-character bio and a banner colour. Editor `/profile` (`profileEditView`; linked from your profile page and Account settings), built from `GET /profile-options`. No Save button (Blain's choice, 2026-12-16): every click saves with `PUT /users/me/profile` (the bio after a 0.7 s pause), and a live preview drawn by `profileCard` (the same function as `/u/<name>`) sits beside it, pinned at the top on phones. Choices and checks live in `lib/player-profile.js` (only listed choices are accepted). `/u/<name>` shows them with a coloured rank badge and practice stats (lessons done, courses finished, day streak). Stored on the user record (`profile`; DynamoDB `profileJson` text on `USER#<name>/PROFILE`).
- Replay lab (2026-12-16; `lib/replays.js`, route list at its top; `public/replay-lab.js`, loaded only on `/replays` pages): players open their own `.replay` file (PC Demos folder `Documents\\My Games\\Rocket League\\TAGame\\Demos`, or a ballchasing.com download) and watch it top-down: ball + cars with names, boost bars and flames, trails, game clock, goal markers, live boost in the scoreboard. Play/pause, step 0.1 s, ±5 s, 0.25–2× speed, "Flip sides", keys (Space, ←/→, J/L, Esc). Uploader picks "which one is you" (ring + their side on the left).
  - Linked from the header ("Replay lab"), the footer, and a homepage promo card above the "Make a course" one (`catalogView`).
  - Three view tabs (2026-12-16, Blain asked; keys 1/2/3), one shared clock, mini-map on 3D/Footage:
    - **Overhead**: the top-down canvas.
    - **3D**: `public/replay-3d.js` (ES module, `import()`ed on first use) with three.js 0.187 (MIT) vendored in `public/vendor/three/` (`three.module.js` + `three.core.js` + LICENSE). Simple arena; cars are an original low-poly sports car (not a game model; Octane hitbox size 118×84×36: wedge nose, glass cabin, rear wing, team paint + stripe, head/tail lights, spoked wheels that roll with the distance driven, team-coloured boost flame), rotated by the replay's quaternions. Ball (2026-12-16): original hex-panel ball (`buildBall`: subdivided icosahedron, ~160 light hexagons + 12 darker pentagons over a dark seam sphere) that rolls with its travel. Smoothness (2026-12-16): the reader moves every sample to its exact moment using the body's replicated velocity (`Body::at`; bodies update only every 0.03–0.1 s, which made 10 Hz samples stutter; car jerk p90 161 → 78 on the test replay; older saved replays keep the old samples); rotations are moved on the same way with the replicated angular velocity (`Body::rot_at`; radians/s × 100, world axes, sign checked: wobble p90 10.3° → 8.1°); on opening, the viewer takes the remaining network jitter out of positions (`smoothPos`: one pass pulling each sample ¼ towards its neighbours where the bend is under 150 units, fading out by 300, so hits stay sharp; car jerk p90 78 → 38, moves points ≤ ~40 units); positions are Catmull-Rom curves between samples (`stateAt`); frame pacing measured fine (120 fps, no late frames on an M1 Max), so stutter was the data, not rendering; the chase camera eases at a frame-rate-independent speed; the free camera circles the field when zoomed out and the ball when zoomed in. Cameras: Ball cam / Car cam behind any player (game defaults: fov 110, 270 back, 100 up) or Free (drag to turn, scroll to zoom). RL axes are left-handed: position (x,y,z) → three (x,z,y), quaternion → (-qx,-qz,-qy,qw). Checked: cars on the ground read flat, on side walls face inward.
    - **Gameplay** (tab renamed from Footage 2026-12-16, Blain asked; data still says `footage`): the player's own recording on YouTube (a .replay has no video). Uploader pastes a link (`youtubeId` in `lib/replays.js` and `replay-lab.js`), YouTube IFrame API on youtube-nocookie, its controls hidden; our play/pause/step/speed drive it and the replay follows the video. Sync: pause at a kickoff's GO, pick that kickoff, "Video is here" (`footage.offset` = video time − replay time), nudge ±0.1/±1 s. Has a "How do I record it?" (Game Bar/ShadowPlay/OBS/console capture, upload unlisted).
      - **Mirror Rocket League** (2026-12-16, Blain asked): `getDisplayMedia` shares the game window into the tab live (nothing uploaded; desktop browsers only, hidden where unsupported). Pause freezes the picture to draw on. **Record** (`MediaRecorder`, webm/mp4) turns it into a clip; "Open a video file" does the same with a recording on disk. Clips play in a local `<video>` with full scrub/speed/step and their own sync offset (not saved), plus "Download clip". All three sources sit behind one player object (`vid`: youtube/live/file) in `mountViewer`.
      - Gameplay notes no longer need a linked video (they may be drawn on a mirror or clip); without one, others see the text only.
      - **Game link** (2026-12-16, Blain asked to control the game from the site): uses Rocket League's own **Stats API** (Psyonix, https://www.rocketleague.com/developer/stats-api): the game opens a WebSocket on `ws://127.0.0.1:49124` (player sets `PacketSendRate`/`WebPort` in `TAGame\Config\TAStatsAPI.ini` once; the bar shows how) and accepts `LoadReplay`, `SeekReplay`, `SetGameSpeed`, `SetMatchPaused`, `ChangePOV`, `SetHUDVisibility`. No BakkesMod (Blain: never), nothing installed, no fake key/controller input. The page connects straight from the browser (Chrome asks once: Local Network Access). Bar in the controls ("Connect your game", "Open this replay in the game" via the stored `meta.fileName`, game camera picker, HUD toggle). While linked, the game's `Elapsed` drives the site's clock; the site's play/pause/seek/speed go to the game (seeks throttled to ~8/s); the gap between game and track time is learned from clock ticks (`clockTicks`, median of the last 7).
        - Safety rule (Blain's): only saved replays. `gameGate`/`gameAllows` (pure, tested): commands only after `ReplayCreated` and while `UpdateState` has `Elapsed`; `LoadReplay` only from the menus. `MatchDestroyed` (leaving the replay), or any match report/set-up event without a replay open, closes the socket at once; reconnecting takes a click. A 15 s grace covers the game loading a replay the site asked for.
        - Tested only against a fake Stats API (scratch `fake-game.js`), not the real game yet: check the real socket accepts a browser connection from https://rlreps.net (Origin), the replay `FileName` format `LoadReplay` wants, and that `Elapsed` lines up.
        - Checked earlier without BakkesMod: a fake-input helper would have needed a retired driver (ViGEmBus), couldn't sync, and risks Easy Anti-Cheat (live since 2026-04-28).
  - Drawing tools (pen, arrow, line, circle, 6 colours) + text notes pinned to a moment; playback stops at notes ("Stop at notes"), shows them 3 s as a caption, and switches to the note's view (and 3D camera). Each note has a `view`: Overhead points are field units (survive resizing/flipping); 3D and footage points are screen positions 0–10000, and 3D notes keep their `cam` (a 3D drawing only shows with that camera).
  - Anyone can open a replay without an account (`/replays/new`, kept in memory); saving needs one. Private + share link (Blain didn't pick; same rule as member courses): `/replays/<id>` is `noindex`, robots `Disallow: /replays/`. `/replays` itself is indexable and in the sitemap.
  - Reading: boxcars (MIT) compiled to WebAssembly by `tools/replay-reader` (Rust, no wasm-bindgen: `alloc`/`parse`/`result_ptr`/`result_len`) → `public/vendor/replay-reader.wasm` (committed; `npm run build:replay-reader`, needs Rust + `wasm32-unknown-unknown`). The file never leaves the browser; only a 10 Hz track is uploaded (format at the top of `lib/replays.js`: gzip + per-column deltas, 8 values per car since 2026-12-16: x, y, z, rotation quaternion ×4096, boost; older saved replays have 5 with yaw, `channels` says which; ~200k characters for a real 6-min 2v2, ~330k expected for a 7-min 3v3, 467k for the noisy worst case in the tests). Uses boxcars 0.13 (0.10 failed on December 2026 replays: rebuild with a newer boxcars whenever a game update breaks reading). Checked 2026-12-16 on a ballchasing.com 2v2 replay: scoreboard and goals matched ballchasing, car headings match travel.
  - Limits: 30 replays per account, 15 uploads/day, 30 min, 150 notes, 40 drawings a note. Track up to 900k characters. `readJson(req, limit)` in `server.js` takes a size (uploads 1.2 MB).
  - Store: `getReplay`/`listReplays`/`saveReplay`/`deleteReplay`/`getReplayNotes`/`saveReplayNotes` in both stores (DynamoDB `REPLAY#<id>`/`REPLAY` + `NOTES` + the track in 300k-character `TRACK#<n>` pieces, since an item holds 400 KB at most; the fake DynamoDB now refuses bigger items; list rows `USER#<name>`/`REPLAY#<id>` without the track).
- `lib/search.js`: search index built at startup from every course, lesson and training pack, so new courses are searchable with no extra work.
  - Every word must match; word starts, one-letter typos, words typed together (`powershot`) and course initials (`far`, `dar`) all work.
  - Lesson text is searched without headings and pack cards (packs are their own result group).

## Courses (`courses/<id>/course.json` + Markdown units + `media/`)

| Order | Course | Section | Category | Lessons |
| --- | --- | --- | --- | --- |
| 1 | Aerial Foundations | For beginners | aerial | 5 |
| 2 | Recovery & Movement | For beginners | boost-recovery | 4 |
| 3 | Backboard Defense | For beginners (tagged Intermediate) | defense | 6 |
| 4 | Free Air Roll | Intermediate | aerial | 4 |
| 5 | Shooting & Power Shooting | Intermediate | offense | 5 |
| 6 | Shooting with Free Air Roll | Intermediate | offense | 4 |
| 7 | Directional Air Roll | Intermediate | aerial | 4 |
| 8 | Small Pad Pathing | For beginners | boost-recovery | 4 |
| 9 | Backboard Reads | Intermediate | defense | 4 |
| 10 | Double Taps | Intermediate | offense | 4 |
| 11 | Flicks | Intermediate | offense | 5 |
| 12 | Wave Dashes | Intermediate | boost-recovery | 4 |
| 13 | Demos | Intermediate | offense | 4 |
| 14 | Air Dribbling | Advanced | offense | 5 |
| 15 | Pinches | Advanced | offense | 4 |
| 16 | Flip Resets | Advanced | aerial | 4 |
| 17 | Passing | Intermediate | offense | 4 |
| 18 | Kickoffs | Intermediate (level Beginner–Intermediate) | boost-recovery | 5 |

Backboard Reads, Double Taps, Wave Dashes, Demos, Pinches and Flip Resets were added 2026-12-11. Backboard Reads is the defensive read off your own backboard (from the post, meeting it at the wall, corner/crossbar bounces) and goes deeper than Backboard Defense's "Reading the rebound"; the attacking side (follow your shot, double tap, wall bounces) is Double Taps. Flicks (added 2026-12-13) has a "flick list" unit: every flick in tiers, each a dropdown (`+++ Name | Tier` … `+++` in Markdown). With 9 Intermediate courses, Demos is now on homepage page 2. Passing (added 2026-12-14; infield pass, backboard pass, receiving) sits after Demos on page 2; its cover is Arsenal's infield pass to Daniel (RLCS North America Fall Invitational semifinal replay, at 3:12.8–3:16.75 of YouTube `RKh9dxQdDWw`, Mav's passing compilation), crop 1248×702 at (336,210) to drop the player cams. Demos and most wave dash drills have no real training packs (Custom Training has no other cars), so those lessons say so instead. Kickoffs (added 2026-12-15; who goes, fast kickoff, speed flip, winning the 50/50, roles in 2s/3s) sits after Passing on page 2. Its Fast Kickoff pack moved there from the Half flip lesson (Speed Flip stays in both); Musty's kickoff test `A503-264C-A7EB-D282` comes from Dignitas' Joreuz speed flip guide. Its step pictures use the real pitch (`kickoffRun` in `build-media.js`, zoomed on the left-diagonal kickoff). Cover: Zen's kickoff boost-and-flip, behind-the-car broadcast camera, at 462.0–464.2 s of the RLCS 2026 Grand Final video (still 463.8 s), standard crop.

Every `course.json` needs a `"category"` (checked at startup; labels in `CATEGORIES` in `lib/courses.js`). Each category has an original icon (`CATEGORY_ICONS` in `public/app.js`) shown in a colored circle at the top right of course cards, lesson cards and lesson search results:
- `defense`: goalie glove
- `offense`: ball with speed lines
- `boost-recovery`: brain
- `aerial` (aerials & car control): wing

A new category needs a label, an icon and a color pair (`--cat-*` in `style.css`); a test fails if an icon is missing.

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

Game pictures (real Rocket League images; Blain's Epic license via Car Soccar Association covers them; other people's gameplay needs a credit; footer: "Gameplay images from the RLCS 2026 World Championship broadcast. Rocket League © Psyonix / Epic Games, used under license."):
- Course cover: `"cover": "media/cover.jpg"` + `"coverAlt"` in `course.json` (also allowed on a unit). Shown on course cards, as the course page banner, and on lesson cards. Must be .jpg/.png/.webp, exist, and have alt text (checked at startup).
- Homepage hero: `HERO_IMAGE` in `public/app.js` (`public/img/hero.jpg`). Empty = no picture.
- Current pictures (2026-12-10): frames from the RLCS 2026 Worlds Grand Final highlights (YouTube `45seiWKhDWA`), cropped to drop the broadcast overlay, 1600×900. All 16 courses + hero have one (the 7 newer courses' stills and clips were switched from tutorial footage to RLCS on 2026-12-14, live in `fbf4f63`). Blain may replace them with his own replay-viewer shots (HUD hidden, clean cars, sleek competitive look).
- Moving covers (2026-12-11): optional `"coverClip": "media/cover-clip.mp4"` in `course.json` (also on a unit; .mp4/.webm, must exist). Course and lesson cards play it muted and looping while on screen (`coverMedia` in `public/app.js`), with the picture as poster; reduce-motion keeps the still. The course banner stays a still.
  - Shooting & Power Shooting (2026-12-14, Blain's pick): Nass's goal at 1:05.35–1:07.9 of YouTube `H9Zkw1gGv1g` (RLCS Club Kick-off Championship 2027 Day 5 highlights, EditTim), crop 1120×630 at (480,180) to drop the channel's "LIKE & HYPE" sticker and player cams; footer credits that broadcast too.
  - Double Taps (2026-12-14, Blain's pick): Nass's double tap at 1:51.55–1:54.3 of the same video, standard crop.
  - Flip Resets (2026-12-14, Blain's pick): Ghaazi's flip reset goal at 7:29.4–7:33.0 of the same video, standard crop.
  - Pinches (2026-12-14, Blain's pick): NWPO's wall pinch at 12:13.75–12:16.9 of the same video, standard crop.
  - Flicks (2026-12-14, Blain's pick): Diaz's dribble and flick goal at 3:55.7–3:59.0 of the same video, standard crop.
  - Every other course: 1.6–3.6 s cuts of the same RLCS 2026 Grand Final video, cropped to the middle 1280×720 (x 320, y 200) to drop the scoreboard, player cams and boost meter, then 800×450, 30 fps, no audio, ~0.4–0.8 MB. Each clip stays on one camera angle (Pinches and Backboard Reads keep one broadcast cut). Tools and source times are in Claude's memory (video-tools, rlcs-cover-times).

`npm run media` runs `scripts/build-media.js`, which generates original animated SVGs:
- side-view comic strips
- top-down diagrams
- behind-the-car roll strips
- controller clips (stick + buttons, slowed down)

Every label must go through `esc()`, since a raw `&` breaks the SVG. After changing visuals, render them and look for overlapping labels.

## Commands

- `npm start`: dev server on :3000 with auto-restart (`--watch-path`).
- `npm run serve`: production (what the Procfile runs).
- `npm test`: 85 tests (plus the DynamoDB rerun) (`test/dynamo.test.js` reruns the whole app suite on the DynamoDB store against an in-memory fake, `test/fake-dynamo.js`). Covers rendering, that every drill has video + inputs clip + packs, pack-code validation, media/static traversal, the full rep loop, the v1 REST API, that the OpenAPI spec matches it, search, paging, and accounts/password resets.
- `npm run media`: rebuild SVGs.
- `npm run build:replay-reader`: rebuild the Replay lab's `.wasm` reader (needs Rust).
- `npm run build:amplify`: build `dist/site` and `dist/api.zip` for Amplify + Lambda.
- `npm run db`: build `data/rl-reps.db`, a SQLite copy of all content, using `node:sqlite`. Add `-- --users data/db.json` to import accounts/progress.
  - Tables: sections, courses, units, videos, media, unit_media, training_packs, unit_packs, users, sessions, progress, practice_days.
  - Views: course_overview, pack_usage.
  - The live app does not read it yet.

## Hosting (summary)

**AWS Amplify** (since 2026-12-04), us-east-2. Domain rlreps.net (+ www), bought in Route 53 on 2026-12-10, is attached to the Amplify app with an Amplify-managed HTTPS certificate. The old domain theblaincollege.com (Route 53, expires 2027-11-18) is still attached to Amplify and forwards (301, path kept) to rlreps.net via the first 4 Amplify redirect rules, above the `/api/<*>` rewrite.
- Amplify app `d176mfqkeso1qt`, built from GitHub `BlainC44/RL-Reps` branch `main` (`amplify.yml`, `customHttp.yml`). It serves `dist/site` (pages + course pictures).
- `/api/<*>` is rewritten to the Lambda function `rl-reps-api` (Function URL); accounts, sessions and progress live in DynamoDB table `rl-reps`. Set up by CloudFormation stack `rl-reps` (`infra/rl-reps.json`, steps in `infra/README.md`).
  - Careful: the live stack runs an **older template** than `infra/rl-reps.json` (checked 2026-12-11): no `AnthropicApiKey`/`AdsInbox` parameters or env vars, Timeout 15, theblaincollege.com parameter defaults. Its only later change is `QuestionBotPolicy`, added by a change set from the live template. Before uploading the repo template, make a change set and check it doesn't touch `ApiFunction`'s env or replace `ApiUrl`.
- **Deploy = `npm test`, commit, `git push origin main`.** Amplify runs the tests, rebuilds the site and uploads the API to Lambda (service role `rl-reps-amplify-build`, env `API_FUNCTION_NAME`). No zips. Check the build in the Amplify console and the live site afterwards.
- DNS: Route 53 A/AAAA aliases for the apex and www point at Amplify's CloudFront `d3iqzjyjd7ddj8.cloudfront.net` (Amplify domain status: Available).
- Google Search Console (2026-12-13): Domain property `rlreps.net` on Blain's Google account, verified by a `google-site-verification=…` TXT record at the apex of hosted zone `Z02543291NMGCWNS2HBZL`. **Don't delete that TXT record** (verification would be lost). Sitemap `https://rlreps.net/sitemap.xml` submitted the same day.
- Old setup (Elastic Beanstalk `Rl-reps-env` + CloudFront `E4W2DKO8186T1`) was **deleted on 2026-12-04**. Its accounts are in DynamoDB backup `rl-reps-accounts-from-old-server-2026-12-04`.

## Status (2026-12-04)

- 2026-12-16: Google Analytics live (`134e0a0`). Google Tag Manager container `GTM-P489PG2L` (holds the GA4 tag `G-Q6WTZ6TWXS`), standard GTM snippet after the footer in `public/index.html`, the template for every page. Blain's first version (added on GitHub) loaded `app.js` twice and sent no page views; fixed. Checked on rlreps.net: one `app.js`, a `page_view` goes to `G-Q6WTZ6TWXS`, and in-app page changes send their own (GTM history-change). Cookie banner (2026-12-16, `setupCookieBanner` in `public/app.js`): Google consent mode defaults to `analytics_storage: denied` (set in `index.html` before GTM; ad consent always denied), so no `_ga` cookies until "Accept"; Google still gets cookieless pings (`gcs=G100`). Choice in localStorage `rlreps_cookie_consent`; "No thanks" clears `_ga` cookies; footer "Cookie settings" reopens it. The ad card waits until the banner is answered.

- 2026-12-16: profile editor saves on every click with a live preview, live (`ecea84f`; pushed by another session together with its Google Analytics fix `134e0a0`). Checked on rlreps.net: new app.js/style.css serve, and signed in as BlainC44 `/profile` shows the editor beside the preview, no console errors. Phone layout checked locally (pinned compact preview, saved on tap). Amplify job number not checked (the AWS connector needs reconnecting).

- 2026-12-15: goal rank taken out of profiles (`8da1f47`) and a plain checkbox for "Looking for teammates" (`daa6a2e`; the general text-box focus outline was showing around it) live. Checked: `/profile-options` has no `goalRank`, live style.css has the checkbox rule.

- 2026-12-15: player profiles live (`7c144c2`, Amplify job 59). Checked on rlreps.net: `/profile` serves (noindex, robots `Disallow`), `/profile-options` answers, `/users/me/profile` 401 signed out, `/users/BlainC44` returns `profile` + `stats`; signed in, BlainC44's page shows the banner, stats and the "Make your profile yours" card.

- 2026-12-15: live friend requests (no reload) live (`2bbb218`, Amplify job 57). Checked on rlreps.net: `/users/me/notifications` answers, the new app.js/style.css serve, and signed in as BlainC44 the Friends page checks it every few seconds (200s, no errors).

- 2026-12-15: friends, group chats and the text-message look live (`7e151b1`, built in ~75 s). Checked on rlreps.net: `/friends` serves, `/players`, `/users/me/friends` and `/users/me/groups` answer (401/405 signed out), robots blocks `/friends`, spec lists the routes; signed in as BlainC44, searching `likewisse` finds his own account. Added `DISCORDNAME#likewisse` → blainc44 by hand (his Discord link predates the name index). `/messages/new` hits the trailing-slash quirk but the app draws it.

- 2026-12-15: Kickoffs course live (`6367236`, Amplify job 53). Checked on rlreps.net: `/course/kickoffs` has its title and cover, 5 lessons, cover picture/clip/diagram serve, in the sitemap, pack finder `?q=kickoff` finds its 3 packs.

- 2026-12-15: Connect Discord switched on and working. Discord app "RL Reps Connection" (id 1582406364133593170, Blain's Discord account), redirect `https://rlreps.net/api/v1/discord/callback`. Lambda `rl-reps-api` env has `DISCORD_CLIENT_ID`, `DISCORD_REDIRECT_URI`, and `DISCORD_CLIENT_SECRET` (pasted by Blain), set by hand in the console: **a CloudFormation stack update must fill the Discord parameters or it wipes them.** First live try failed (`owner` is a DynamoDB reserved word); fixed in `a70f62e` (Amplify job 52) and the fake DynamoDB now refuses reserved words. Blain's account BlainC44 is linked (Discord likewisse).

- 2026-12-15: messages between players live (`8e8d4f2`; built in ~105 s, Amplify job number not checked, the AWS connector needs reconnecting). Checked on rlreps.net: `/messages` serves (signed out → login), `/users/me/conversations` and `/users/me/blocks` answer 401 signed out, unknown player 404, `/discord/connect` signed out → `/login`, robots blocks `/messages` and `/u/`, spec lists the new routes. `/u/<name>` hits the same trailing-slash 404 quirk as `/made/<id>` but the app draws the page. Not done yet: Discord app + keys (Blain), and a real Discord round trip after that.

- 2026-12-15: 26 more sourced training packs live (`77753ff`, 116 packs in all; sources in Psyonix featured lists on rocketleague.com and two Dignitas guides). Kickoff packs sit in the Half flip lesson and ceiling packs in Double Taps / Flip Resets lessons, since no lesson teaches those yet. No allowed source had musty flick or catching packs.

- 2026-12-15: training pack finder live (`f5c436e`). Checked on rlreps.net: `/packs` has its own title and lists every code, is in the sitemap, `?q=flip+resets` finds 5 packs, `?q=saves&tier=advanced` shows 2 in the page, bad filters answer 422.

- 2026-12-15: "Make a course" live (`8fdd84d`; Amplify job number not checked, the AWS connector needed reconnecting). Checked on rlreps.net: `/create` shows the guide, `GET /api/v1/course-templates` answers, `/users/me/courses` needs sign-in (401), robots.txt blocks `/made/` and `/create`. Amplify redirects `/made/<id>` and `/create/<id>` to a trailing-slash address served with status 404, but the app still draws the page (same as `/course/x/`).

- 2026-12-11: clean page addresses + SEO pages live (`f2f1813`, Amplify job 24). Checked on rlreps.net: `/course/<id>` and `/course/<id>/<unit>` serve their own titles and canonical links, `/sitemap.xml` (77 addresses), `/robots.txt`, old `#/…` links convert, old domain forwards with the path. An address with a trailing slash (`/course/x/`) answers 404 but the app still draws the page; nothing links there. To do (Blain): add the sitemap in Google Search Console.

- **Live on AWS Amplify** since 2026-12-04 (~09:21 ET): theblaincollege.com and www serve the Amplify app; checked pages, pictures, API, search, docs, sign-in checks, reset email, http→https.
  - Accounts were copied from the old server into DynamoDB (5 users, 6 lessons, 2 practice days, 1 sign-in; re-copied right before the switch). The copy setting `MIGRATE_TO_TABLE` was then removed from EB.
  - Old EB environment and CloudFront deleted 2026-12-04. Deleting the CloudFront left the Route 53 records pointing at its dead address (Amplify had never rewritten them; its domain setup was stuck), so the site was down for a short while until the 4 records were repointed at Amplify's CloudFront.
  - Left over, safe to delete later: the old ACM cert fb88ab49 (us-east-1), the EB application `rl-reps` and its app-versions bucket.
- Outage 2026-11-27 to 2026-12-03 (AWS account restriction; domain `clientHold`). AWS Support case 179632221800088. Resolved; EB recovered on 2026-12-03.
- GitHub is up to date; the token is in the Mac's Keychain.
- Known: signed-out visitors get a 401 from `GET /api/v1/users/me` (by design).

## Open questions for the user

- Backboard Defense is tagged Intermediate but sits under "For beginners". Move it to the Intermediate section?
- Switch the live app from `db.json` to the SQLite database? This needs a careful migration of the live accounts on the server.

## Working with Blain

- Wants things done for him end to end, with short plain-language updates.
- His Mac runs an older macOS (< 13.5), so Node 22 LTS, not newer.
- Never type passwords or payment details; he enters those.
- Commit as `Blain College <BlainC44@users.noreply.github.com>`.
