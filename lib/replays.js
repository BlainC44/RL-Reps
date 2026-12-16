// The Replay lab: members upload their own Rocket League replays (.replay files from
// their Demos folder), watch them as a top-down field, pause, and draw/write notes
// pinned to moments in the game. Routes are added to the v1 API (lib/api-v1.js):
//
//   GET    /api/v1/users/me/replays             your replays (newest first, no track)
//   POST   /api/v1/users/me/replays             save one: what the replay reader got out of the file (below)
//   GET    /api/v1/replays/:id                  a replay with its track and notes (anyone with the link)
//   PATCH  /api/v1/replays/:id                  rename it, say which player is you, link its footage:
//                                               { title, me, footage: { youtube, offset } | null } (owner)
//   DELETE /api/v1/replays/:id                  delete it and its notes (owner)
//   PUT    /api/v1/replays/:id/notes            save every note and drawing: { notes: [...] } (owner)
//
// The .replay file itself never reaches the server. The browser reads it with the
// replay reader (boxcars compiled to WebAssembly, tools/replay-reader) and sends only
// the boiled-down game: scoreboard, goals, and the ball and cars RATE times a second.
//
// track: base64 of gzip of little-endian int16s, frame-major. Each frame holds the
// clock, then `channels` numbers for the ball and then each player:
//   channels 8 (since the 3D view): x, y, z, rotation quaternion qx, qy, qz, qw (× 4096), boost
//   channels 5 (the first replays):  x, y, z, yaw × 10000, boost
// Boost is 0–255, +256 while boosting. Every column is stored as the change from
// the frame before (mod 65536), which gzip packs very small. -32768 = not on the
// field. Built and read by public/replay-lab.js.
//
// footage: the player's own recording of the game on YouTube, shown in the Footage
// tab. offset = video seconds at replay second 0 (set with "Sync here").
//
// Notes belong to a view: 'field' (overhead; drawing points in unreal units),
// '3d' or 'footage' (points are screen positions, 0–10000 across and down). A 3D
// note also keeps its camera, so it shows the same picture.
//
// Private + share link, like member courses: only the owner lists and edits them;
// anyone with /replays/<id> can watch.

const crypto = require('node:crypto');
const zlib = require('node:zlib');

const LIMITS = {
  replays: 30, // per account
  daily: 15, // uploads per account per UTC day
  trackChars: 900000, // base64; DynamoDB keeps it in pieces (lib/dynamo-store.js)
  minutes: 30,
  players: 8,
  goals: 60,
  title: 80,
  notes: 150,
  noteText: 500,
  shapes: 40, // per note
  penPoints: 300,
  notesBytes: 200000,
};
const COLORS = ['#ff7a1a', '#4da3ff', '#ffd23f', '#ff4d6d', '#4ade80', '#ffffff'];
const SHAPES = ['pen', 'line', 'arrow', 'circle'];
const FIELD = 7000; // drawings stay near the field (unreal units)
const ID = /^[A-Za-z0-9_-]{11}$/;
const NOTE_ID = /^[A-Za-z0-9_-]{1,16}$/;
const CHANNELS = [5, 8];
const VIEWS = ['field', '3d', 'footage'];
const CAM_MODES = ['ball', 'car', 'free'];
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

class ReplayError extends Error {}
const bad = (message) => { throw new ReplayError(message); };

const newId = () => crypto.randomBytes(8).toString('base64url');
const isId = (id) => ID.test(String(id));

const str = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
function int(v, min, max, what) {
  const n = Number(v ?? 0);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${what} must be a whole number from ${min} to ${max}.`);
  return n;
}
function num(v, min, max, what) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) bad(`${what} must be a number from ${min} to ${max}.`);
  return Math.round(n * 100) / 100;
}

// Checks what the browser sends after reading a .replay file.
function checkUpload(body) {
  if (!body || typeof body !== 'object') bad('Send the replay as JSON.');
  const rate = int(body.rate, 5, 30, 'rate');
  const channels = body.channels === undefined ? 5 : Number(body.channels);
  if (!CHANNELS.includes(channels)) bad('Unknown track layout. Reload the page and try again.');
  const frames = int(body.frames, 1, rate * 60 * LIMITS.minutes, 'frames');
  const m = body.meta && typeof body.meta === 'object' ? body.meta : {};
  const meta = {
    map: str(m.map, 60),
    date: str(m.date, 30),
    matchType: str(m.matchType, 30),
    recordedBy: str(m.recordedBy, 40),
    teamSize: int(m.teamSize, 0, 8, 'teamSize'),
    score: [int((m.score || [])[0], 0, 99, 'score'), int((m.score || [])[1], 0, 99, 'score')],
    // The file's name in the Demos folder (no .replay), so the site can ask the game
    // to open it (Stats API LoadReplay). Letters, digits, - and _ only.
    fileName: /^[\w-]{1,80}$/.test(String(m.fileName || '')) ? String(m.fileName) : '',
  };
  if (!Array.isArray(body.players) || !body.players.length) bad('This replay has no players in it.');
  if (body.players.length > LIMITS.players) bad(`A replay can have up to ${LIMITS.players} players.`);
  const players = body.players.map((p) => ({
    name: str(p && p.name, 40) || 'Player',
    team: int(p && p.team, 0, 1, 'team'),
    platform: str(p && p.platform, 20),
    score: int(p && p.score, 0, 99999, 'score'),
    goals: int(p && p.goals, 0, 999, 'goals'),
    assists: int(p && p.assists, 0, 999, 'assists'),
    saves: int(p && p.saves, 0, 999, 'saves'),
    shots: int(p && p.shots, 0, 999, 'shots'),
    bot: Boolean(p && p.bot),
  }));
  const duration = frames / rate;
  const goals = (Array.isArray(body.goals) ? body.goals : []).slice(0, LIMITS.goals).map((g) => ({
    t: num(g && g.t, 0, duration + 1, 'goal time'),
    team: int(g && g.team, 0, 1, 'goal team'),
    player: str(g && g.player, 40),
  }));
  const track = String(body.track || '');
  if (!track || track.length > LIMITS.trackChars || !/^[A-Za-z0-9+/]+=*$/.test(track)) {
    bad('This replay is too long or its track is damaged.');
  }
  const want = frames * (1 + (players.length + 1) * channels) * 2;
  let raw;
  try {
    raw = zlib.gunzipSync(Buffer.from(track, 'base64'), { maxOutputLength: want + 1 });
  } catch {
    bad('The replay track couldn\'t be unpacked.');
  }
  if (raw.length !== want) bad('The replay track doesn\'t match its players and length.');
  const me = body.me === null || body.me === undefined || body.me === '' ? null : int(body.me, 0, players.length - 1, 'me');
  return {
    title: str(body.title, LIMITS.title) || defaultTitle(meta, players),
    meta, players, goals, rate, channels, frames, duration: Math.round(duration * 10) / 10, me, track,
    footage: body.footage ? checkFootage(body.footage, duration) : null,
  };
}

function defaultTitle(meta, players) {
  const names = (t) => players.filter((p) => p.team === t).map((p) => p.name).join(' & ');
  return `${names(0) || 'Blue'} vs ${names(1) || 'Orange'}`.slice(0, LIMITS.title);
}

// A YouTube link (or just its id) and where the video stands at replay second 0.
function checkFootage(f, duration) {
  if (!f || typeof f !== 'object') bad('Footage must be { youtube, offset }.');
  const id = youtubeId(f.youtube);
  if (!id) bad('That isn\'t a YouTube link. Paste the video\'s address, like https://youtu.be/…');
  return { youtube: id, offset: num(f.offset ?? 0, -36000, 36000 + duration, 'offset') };
}

function youtubeId(input) {
  const s = String(input || '').trim();
  if (YOUTUBE_ID.test(s)) return s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)/) || [])[1];
  }
  return YOUTUBE_ID.test(id || '') ? id : null;
}

function checkEdit(body, replay) {
  const out = {};
  if (body.footage !== undefined) out.footage = body.footage === null ? null : checkFootage(body.footage, replay.duration);
  if (body.title !== undefined) out.title = str(body.title, LIMITS.title) || replay.title;
  if (body.me !== undefined) out.me = body.me === null ? null : int(body.me, 0, replay.players.length - 1, 'me');
  return out;
}

// Notes: each is pinned to a moment (t, seconds) and holds text and/or drawings.
// Points are field positions (unreal units), so drawings stay put at any size.
// The 3D camera a note was drawn with: which player it follows, and for the free
// camera where it orbits (yaw and pitch in degrees, distance in unreal units).
function checkCam(c, replay) {
  const cam = c && typeof c === 'object' ? c : {};
  const mode = CAM_MODES.includes(cam.mode) ? cam.mode : 'ball';
  const out = { mode, follow: cam.follow === null || cam.follow === undefined ? null : int(cam.follow, 0, replay.players.length - 1, 'camera player') };
  if (mode === 'free') {
    const o = Array.isArray(cam.orbit) ? cam.orbit : [];
    out.orbit = [num(o[0] ?? 0, -360, 360, 'camera yaw'), num(o[1] ?? 35, -89, 89, 'camera pitch'), num(o[2] ?? 6000, 300, 20000, 'camera distance')];
  }
  return out;
}

function checkNotes(body, replay) {
  const list = body && Array.isArray(body.notes) ? body.notes : bad('Send { notes: [...] }.');
  if (list.length > LIMITS.notes) bad(`A replay can have up to ${LIMITS.notes} notes.`);
  const seen = new Set();
  const notes = list.map((n, i) => {
    if (!n || typeof n !== 'object') bad('Each note must be an object.');
    let id = NOTE_ID.test(String(n.id)) ? String(n.id) : crypto.randomBytes(6).toString('base64url');
    if (seen.has(id)) id = `${id.slice(0, 10)}${i}`;
    seen.add(id);
    const text = String(n.text ?? '').replace(/\r\n?/g, '\n').trim();
    if (text.length > LIMITS.noteText) bad(`Keep each note to ${LIMITS.noteText} characters.`);
    const view = n.view === undefined ? 'field' : String(n.view);
    if (!VIEWS.includes(view)) bad(`A note's view must be one of: ${VIEWS.join(', ')}.`);
    // Gameplay notes may be drawn on a clip or live mirror that only the uploader has;
    // others then see the text, and the drawing once a video is linked.
    // Overhead drawings are in field units; 3D and footage ones are screen positions (0–10000).
    const [lo, hi] = view === 'field' ? [-FIELD, FIELD] : [0, 10000];
    const shapesIn = Array.isArray(n.shapes) ? n.shapes : [];
    if (shapesIn.length > LIMITS.shapes) bad(`A note can hold up to ${LIMITS.shapes} drawings.`);
    const shapes = shapesIn.map((s) => {
      if (!s || !SHAPES.includes(s.type)) bad(`A drawing must be one of: ${SHAPES.join(', ')}.`);
      const pts = Array.isArray(s.points) ? s.points : [];
      const max = s.type === 'pen' ? LIMITS.penPoints : 2;
      if (pts.length < 2 || pts.length > max) bad(s.type === 'pen' ? `A pen line can have up to ${max} points.` : 'Lines, arrows and circles need 2 points.');
      return {
        type: s.type,
        color: COLORS.includes(s.color) ? s.color : COLORS[0],
        points: pts.map((p) => [int(Math.round(Number(p && p[0])), lo, hi, 'point'), int(Math.round(Number(p && p[1])), lo, hi, 'point')]),
      };
    });
    if (!text && !shapes.length) bad('A note needs some text or a drawing.');
    const note = { id, t: num(n.t, 0, replay.duration + 1, 'note time'), text, shapes, pause: n.pause !== false, view };
    if (view === '3d') note.cam = checkCam(n.cam, replay);
    return note;
  }).sort((a, b) => a.t - b.t);
  if (JSON.stringify(notes).length > LIMITS.notesBytes) bad('That\'s too much drawing for one replay. Remove some pen lines.');
  return notes;
}

function replayRoutes({ store, readJson, requireUser, ApiError, invalid, notFound, BASE }) {
  const sameUser = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();
  const wrap = (fn) => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof ReplayError) throw invalid(err.message);
      throw err;
    }
  };

  async function findReplay(id) {
    const replay = isId(id) ? await store.getReplay(id) : null;
    if (!replay) throw notFound('Replay');
    return replay;
  }

  function summary(r) {
    return {
      id: r.id, owner: r.owner, title: r.title, meta: r.meta, duration: r.duration, me: r.me,
      players: r.players.map((p) => ({ name: p.name, team: p.team })),
      noteCount: r.noteCount || 0,
      createdAt: r.createdAt, updatedAt: r.updatedAt,
      page: `/replays/${r.id}`, href: `${BASE}/replays/${r.id}`,
    };
  }

  async function full(r, user) {
    const notes = await store.getReplayNotes(r.id);
    return { ...summary(r), players: r.players, goals: r.goals, rate: r.rate, channels: r.channels || 5, frames: r.frames, footage: r.footage || null, track: r.track, notes: notes ? notes.notes : [], mine: sameUser(r.owner, user) };
  }

  function owned(replay, user, doing) {
    if (!sameUser(replay.owner, user)) throw new ApiError(403, 'forbidden', `Only the person who uploaded this replay can ${doing}.`);
  }

  const routes = [
    ['/users/me/replays', {
      async GET(ctx) {
        const user = requireUser(ctx);
        return { body: { replays: (await store.listReplays(user)).map(summary), limits: { replays: LIMITS.replays, minutes: LIMITS.minutes } } };
      },
      async POST(ctx) {
        const user = requireUser(ctx);
        const input = wrap(() => checkUpload(ctx.body));
        if ((await store.listReplays(user)).length >= LIMITS.replays) {
          throw new ApiError(409, 'too_many_replays', `You can keep up to ${LIMITS.replays} replays. Delete one to upload another.`);
        }
        const day = new Date().toISOString().slice(0, 10);
        if (await store.countHit(`replay:${user.toLowerCase()}:${day}`, 2 * 86400) > LIMITS.daily) {
          throw new ApiError(429, 'too_many_requests', 'That\'s a lot of replays for one day. Try again tomorrow.');
        }
        const now = new Date().toISOString();
        const replay = { id: newId(), owner: user, ...input, noteCount: 0, createdAt: now, updatedAt: now };
        await store.saveReplay(replay);
        return { status: 201, body: await full(replay, user), headers: { Location: `${BASE}/replays/${replay.id}` } };
      },
    }],
    ['/replays/:replayId', {
      // Anyone with the link can watch: ids are random and replays aren't listed anywhere.
      async GET(ctx) {
        return { body: await full(await findReplay(ctx.params.replayId), ctx.user) };
      },
      async PATCH(ctx) {
        const user = requireUser(ctx);
        const replay = await findReplay(ctx.params.replayId);
        owned(replay, user, 'change it');
        const saved = { ...replay, ...wrap(() => checkEdit(ctx.body || {}, replay)), updatedAt: new Date().toISOString() };
        await store.saveReplay(saved);
        return { body: await full(saved, user) };
      },
      async DELETE(ctx) {
        const user = requireUser(ctx);
        const replay = await findReplay(ctx.params.replayId);
        owned(replay, user, 'delete it');
        await store.deleteReplay(replay.id);
        return { status: 204 };
      },
    }],
    ['/replays/:replayId/notes', {
      async PUT(ctx) {
        const user = requireUser(ctx);
        const replay = await findReplay(ctx.params.replayId);
        owned(replay, user, 'add notes');
        const notes = wrap(() => checkNotes(ctx.body, replay));
        const now = new Date().toISOString();
        await store.saveReplayNotes(replay.id, { notes, updatedAt: now });
        if ((replay.noteCount || 0) !== notes.length) await store.saveReplay({ ...replay, noteCount: notes.length, updatedAt: now });
        return { body: { notes, updatedAt: now } };
      },
    }],
  ];
  // Bodies: an upload can be a few hundred KB, notes up to LIMITS.notesBytes.
  const bodyLimits = { '/users/me/replays': 1200 * 1024, '/replays/:replayId/notes': 256 * 1024, '/replays/:replayId': 8 * 1024 };
  return {
    routes: routes.map(([pattern, handlers]) => [pattern, Object.fromEntries(Object.entries(handlers).map(([m, fn]) => [m,
      ['POST', 'PUT', 'PATCH'].includes(m)
        ? async (ctx) => fn({ ...ctx, body: await readJson(ctx.req, bodyLimits[pattern]) })
        : fn,
    ]))]),
  };
}

module.exports = { replayRoutes, checkUpload, checkNotes, youtubeId, LIMITS, COLORS, newId, isId };
