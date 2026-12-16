// The Replay lab: members upload their own Rocket League replays (.replay files from
// their Demos folder), watch them as a top-down field, pause, and draw/write notes
// pinned to moments in the game. Routes are added to the v1 API (lib/api-v1.js):
//
//   GET    /api/v1/users/me/replays             your replays (newest first, no track)
//   POST   /api/v1/users/me/replays             save one: what the replay reader got out of the file (below)
//   GET    /api/v1/replays/:id                  a replay with its track and notes (anyone with the link)
//   PATCH  /api/v1/replays/:id                  rename it, or say which player is you: { title, me } (owner)
//   DELETE /api/v1/replays/:id                  delete it and its notes (owner)
//   PUT    /api/v1/replays/:id/notes            save every note and drawing: { notes: [...] } (owner)
//
// The .replay file itself never reaches the server. The browser reads it with the
// replay reader (boxcars compiled to WebAssembly, tools/replay-reader) and sends only
// the boiled-down game: scoreboard, goals, and the ball and cars RATE times a second.
//
// track: base64 of gzip of little-endian int16s, frame-major. Each frame holds the
// clock, then 5 numbers (x, y, z, yaw × 10000, boost [+256 while boosting]) for the
// ball and then each player. Every column is stored as the change from the frame
// before (mod 65536), which gzip packs very small. -32768 = not on the field.
// Built and read by public/replay-lab.js.
//
// Private + share link, like member courses: only the owner lists and edits them;
// anyone with /replays/<id> can watch.

const crypto = require('node:crypto');
const zlib = require('node:zlib');

const LIMITS = {
  replays: 30, // per account
  daily: 15, // uploads per account per UTC day
  trackChars: 330000, // base64; keeps one DynamoDB item well under 400 KB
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
const CH = 5;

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
  const frames = int(body.frames, 1, rate * 60 * LIMITS.minutes, 'frames');
  const m = body.meta && typeof body.meta === 'object' ? body.meta : {};
  const meta = {
    map: str(m.map, 60),
    date: str(m.date, 30),
    matchType: str(m.matchType, 30),
    recordedBy: str(m.recordedBy, 40),
    teamSize: int(m.teamSize, 0, 8, 'teamSize'),
    score: [int((m.score || [])[0], 0, 99, 'score'), int((m.score || [])[1], 0, 99, 'score')],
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
  const want = frames * (1 + (players.length + 1) * CH) * 2;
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
    meta, players, goals, rate, frames, duration: Math.round(duration * 10) / 10, me, track,
  };
}

function defaultTitle(meta, players) {
  const names = (t) => players.filter((p) => p.team === t).map((p) => p.name).join(' & ');
  return `${names(0) || 'Blue'} vs ${names(1) || 'Orange'}`.slice(0, LIMITS.title);
}

function checkEdit(body, replay) {
  const out = {};
  if (body.title !== undefined) out.title = str(body.title, LIMITS.title) || replay.title;
  if (body.me !== undefined) out.me = body.me === null ? null : int(body.me, 0, replay.players.length - 1, 'me');
  return out;
}

// Notes: each is pinned to a moment (t, seconds) and holds text and/or drawings.
// Points are field positions (unreal units), so drawings stay put at any size.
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
        points: pts.map((p) => [int(Math.round(Number(p && p[0])), -FIELD, FIELD, 'point'), int(Math.round(Number(p && p[1])), -FIELD, FIELD, 'point')]),
      };
    });
    if (!text && !shapes.length) bad('A note needs some text or a drawing.');
    return { id, t: num(n.t, 0, replay.duration + 1, 'note time'), text, shapes, pause: n.pause !== false };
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
    return { ...summary(r), players: r.players, goals: r.goals, rate: r.rate, frames: r.frames, track: r.track, notes: notes ? notes.notes : [], mine: sameUser(r.owner, user) };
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
  const bodyLimits = { '/users/me/replays': 512 * 1024, '/replays/:replayId/notes': 256 * 1024, '/replays/:replayId': 8 * 1024 };
  return {
    routes: routes.map(([pattern, handlers]) => [pattern, Object.fromEntries(Object.entries(handlers).map(([m, fn]) => [m,
      ['POST', 'PUT', 'PATCH'].includes(m)
        ? async (ctx) => fn({ ...ctx, body: await readJson(ctx.req, bodyLimits[pattern]) })
        : fn,
    ]))]),
  };
}

module.exports = { replayRoutes, checkUpload, checkNotes, LIMITS, COLORS, newId, isId };
