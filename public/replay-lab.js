// Replay lab: open a Rocket League .replay file and watch it three ways: Overhead
// (top-down field), 3D (rebuilt from the replay, public/replay-3d.js) and Footage
// (the player's own recording on YouTube, synced to the replay). Pause, step, slow
// down, and pin drawings and notes to moments in any of them.
// Loaded by app.js only on /replays pages; uses its helpers (h, api, render,
// navigate, setPage, me).
//
//   /replays        your replays + open a new one (anyone can open; saving needs an account)
//   /replays/new    a replay you just opened, not saved yet
//   /replays/:id    a saved replay (anyone with the link watches; the uploader draws)
//
// The file is read in this browser by the replay reader: boxcars (MIT) compiled to
// WebAssembly (tools/replay-reader → /vendor/replay-reader.wasm). The file itself is
// never uploaded, only the boiled-down game (lib/replays.js has the format).

window.ReplayLab = (() => {
  const MISSING = -32768;
  const F = { x: 4096, y: 5120, goalW: 893, goalD: 880, corner: 1152 };
  const VIEW = { w: 2 * (F.y + F.goalD + 260), h: 2 * (F.x + 260) };
  const TEAM = ['#4da3ff', '#ff8a2a'];
  const TEAM_NAME = ['Blue', 'Orange'];
  const COLORS = ['#ff7a1a', '#4da3ff', '#ffd23f', '#ff4d6d', '#4ade80', '#ffffff'];
  const TOOLS = [['pen', 'Pen', 'M4 20c3-1 4-5 7-8s6-5 9-8'], ['arrow', 'Arrow', 'M5 19 19 5M10 5h9v9'], ['line', 'Line', 'M5 19 19 5'], ['circle', 'Circle', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z']];
  const SPEEDS = [0.25, 0.5, 1, 2];
  const NOTE_HOLD = 3; // seconds a note stays on screen
  const BIG_PADS = [[3072, -4096], [-3072, -4096], [3584, 0], [-3584, 0], [3072, 4096], [-3072, 4096]];
  const SMALL_PADS = [[0, -4240], [-1792, -4184], [1792, -4184], [-940, -3308], [940, -3308], [0, -2816], [-3584, -2484], [3584, -2484], [-1788, -2300], [1788, -2300], [-2048, -1036], [0, -1024], [2048, -1036], [-1024, 0], [1024, 0], [-2048, 1036], [0, 1024], [2048, 1036], [-1788, 2300], [1788, 2300], [-3584, 2484], [3584, 2484], [0, 2816], [-940, 3310], [940, 3308], [-1792, 4184], [1792, 4184], [0, 4240]];
  const DEMOS_PATH = 'Documents\\My Games\\Rocket League\\TAGame\\Demos';
  const MAX_FILE = 25 * 1024 * 1024;

  let pending = null; // a replay opened but not saved yet (/replays/new)

  // ---------- reading .replay files ----------
  let reader = null; // compiled WebAssembly module, fetched once
  function loadReader() {
    reader ||= fetch('/vendor/replay-reader.wasm')
      .then((r) => { if (!r.ok) throw new Error('missing'); return r.arrayBuffer(); })
      .then((b) => WebAssembly.compile(b))
      .catch((err) => { reader = null; throw new Error('The replay reader didn’t load. Check your connection and try again.', { cause: err }); });
    return reader;
  }

  async function readFile(file) {
    if (file.size > MAX_FILE) throw new Error('That file is too big to be a Rocket League replay.');
    const [bytes, module] = await Promise.all([file.arrayBuffer(), loadReader()]);
    // A fresh instance per file: its memory is thrown away afterwards.
    const ex = (await WebAssembly.instantiate(module, {})).exports;
    const ptr = ex.alloc(bytes.byteLength);
    new Uint8Array(ex.memory.buffer, ptr, bytes.byteLength).set(new Uint8Array(bytes));
    let code;
    try {
      code = ex.parse(ptr, bytes.byteLength);
    } catch {
      throw new Error('We couldn’t read this replay. It may be damaged, or from a game update newer than our reader.');
    }
    const text = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ex.result_ptr(), ex.result_len()));
    if (code !== 0) throw new Error(`We couldn’t read this replay (${text.slice(0, 160)}). It may be damaged, or from a game update newer than our reader.`);
    const r = JSON.parse(text);
    if (!r.frames || !r.players.length) throw new Error('This replay has no game in it.');
    const CH = r.channels || 5; // 8: x, y, z, rotation quaternion × 4096, boost (lib/replays.js)
    const srcW = (1 + r.players.length) * CH;
    if (r.players.length > 8) r.players = r.players.slice(0, 8); // never more than 4v4
    const E = 1 + r.players.length;
    const W = 1 + E * CH;
    const data = new Int16Array(r.frames * W);
    for (let f = 0; f < r.frames; f++) {
      data[f * W] = r.clock[f];
      for (let i = 0; i < E * CH; i++) data[f * W + 1 + i] = r.track[f * srcW + i];
    }
    return {
      title: r.meta.title || '',
      meta: { map: r.meta.map, date: r.meta.date, matchType: r.meta.matchType, recordedBy: r.meta.recordedBy, teamSize: r.meta.teamSize, score: r.meta.score, fileName: String(file.name || '').replace(/\.replay$/i, '').replace(/[^\w-]/g, '').slice(0, 80) },
      players: r.players.map((p) => ({ name: p.name, team: p.team === 1 ? 1 : 0, platform: p.platform || '', score: p.score || 0, goals: p.goals || 0, assists: p.assists || 0, saves: p.saves || 0, shots: p.shots || 0, bot: Boolean(p.bot) })),
      goals: r.goals.filter((g) => g.t >= 0),
      rate: r.rate, channels: CH, frames: r.frames, duration: r.frames / r.rate, data, W, footage: null,
    };
  }

  // ---------- track packing (lib/replays.js describes the format) ----------
  async function pipe(bytes, stream) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
  }
  function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function packTrack(data, W) {
    const bytes = new Uint8Array(data.length * 2);
    const dv = new DataView(bytes.buffer);
    for (let i = 0; i < data.length; i++) dv.setUint16(i * 2, (data[i] - (i >= W ? data[i - W] : 0)) & 0xffff, true);
    return toBase64(await pipe(bytes, new CompressionStream('gzip')));
  }
  async function unpackTrack(b64, frames, W) {
    const bin = atob(b64);
    const gz = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) gz[i] = bin.charCodeAt(i);
    const raw = await pipe(gz, new DecompressionStream('gzip'));
    const dv = new DataView(raw.buffer);
    const data = new Int16Array(frames * W);
    for (let i = 0; i < data.length; i++) {
      const v = (dv.getUint16(i * 2, true) + (i >= W ? data[i - W] : 0)) & 0xffff;
      data[i] = v >= 32768 ? v - 65536 : v;
    }
    return data;
  }

  // ---------- little helpers ----------
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const clockText = (c) => (c >= 10000 ? `+${mmss(c - 10000)} OT` : mmss(c));
  const icon = (d) => h('span', { class: 'rl-icon', 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>` });
  const scoreLine = (r) => [h('span', { class: 'rl-score blue' }, String(r.meta.score[0])), h('span', { class: 'muted' }, ' – '), h('span', { class: 'rl-score orange' }, String(r.meta.score[1]))];
  const teamNames = (r, t) => r.players.filter((p) => p.team === t).map((p) => p.name).join(', ') || TEAM_NAME[t];
  const defaultTitle = (r) => `${teamNames(r, 0).replace(/, /g, ' & ')} vs ${teamNames(r, 1).replace(/, /g, ' & ')}`.slice(0, 80);
  // Replays name maps by file; the common ones get their in-game names.
  const MAPS = { stadium_p: 'DFH Stadium', eurostadium_p: 'Mannfield', park_p: 'Beckwith Park', trainstation_p: 'Urban Central', utopiastadium_p: 'Utopia Coliseum', cs_p: 'Champions Field', wasteland_s_p: 'Wasteland', neotokyo_standard_p: 'Neo Tokyo', arc_standard_p: 'Starbase ARC', underwater_p: 'AquaDome', farm_p: 'Farmstead', beach_p: 'Salty Shores', chinatown_p: 'Forbidden Temple', music_p: 'Neon Fields', outlaw_p: 'Deadeye Canyon', street_p: 'Sovereign Heights' };
  const mapName = (m) => MAPS[String(m || '').toLowerCase()] || String(m || '').replace(/_p$/i, '').replace(/_/g, ' ');
  let noteSeq = 0;
  const noteId = () => `n${Date.now().toString(36)}${(noteSeq++).toString(36)}`.slice(0, 16);

  // ---------- the list page ----------
  async function listView() {
    setPage('Replay lab: Rocket League Replay Analysis', 'Upload a Rocket League replay and break it down: a top-down view of the ball and every car, pause, slow motion, and drawings and notes pinned to each moment.');
    const mine = me.user ? (await api('/users/me/replays')).replays : [];
    const status = h('p', { class: 'rl-status', role: 'status' });
    const input = h('input', { type: 'file', accept: '.replay', hidden: true, onchange: () => input.files[0] && open(input.files[0]) });
    const drop = h('div', {
      class: 'rl-drop', tabindex: '0', role: 'button', 'aria-label': 'Choose a .replay file',
      onclick: () => input.click(),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
      ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); },
      ondragleave: () => drop.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) open(f); },
    }, icon('M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3'), h('strong', {}, 'Drop a .replay file here'), h('span', { class: 'muted' }, 'or click to choose one from your Demos folder'), input);

    async function open(file) {
      if (!/\.replay$/i.test(file.name)) { status.textContent = 'That isn’t a .replay file. Rocket League replays end in .replay.'; return; }
      status.textContent = 'Reading your replay…';
      drop.classList.add('busy');
      try {
        await new Promise((r) => setTimeout(r, 30)); // let "Reading…" show first
        pending = await readFile(file);
        pending.title = pending.title || defaultTitle(pending);
        pending.notes = [];
        navigate('/replays/new');
      } catch (err) {
        status.textContent = err.message;
      } finally {
        drop.classList.remove('busy');
        input.value = '';
      }
    }

    const copyBtn = h('button', { class: 'btn ghost small', type: 'button', onclick: async () => { copyBtn.textContent = (await copyText(`%USERPROFILE%\\${DEMOS_PATH}`)) ? 'Copied ✓' : 'Copy failed'; setTimeout(() => { copyBtn.textContent = 'Copy folder path'; }, 1800); } }, 'Copy folder path');
    render(
      h('section', { class: 'rl-hero' },
        h('p', { class: 'eyebrow' }, 'Replay lab'),
        h('h1', {}, 'Break down your own replays'),
        h('p', { class: 'lead' }, 'Open a Rocket League replay and watch it from above, in 3D from any player’s camera, or next to your own recording of the game. Pause on the moment it went wrong, slow it down, and draw what you should have done. Save it to share with a coach or teammate.'),
        drop, status),
      h('section', { class: 'rl-help' },
        h('h2', {}, 'Where are my replays?'),
        h('ol', {},
          h('li', {}, 'In Rocket League, save the game: ', h('strong', {}, 'Save Replay'), ' on the scoreboard after a match, or from ', h('strong', {}, 'Match History'), '.'),
          h('li', {}, 'On PC (Epic or Steam), saved replays go in your ', h('strong', {}, 'Demos'), ' folder: ', h('code', {}, DEMOS_PATH), '. Paste ', h('code', {}, `%USERPROFILE%\\${DEMOS_PATH}`), ' into File Explorer’s address bar to jump there. ', copyBtn),
          h('li', {}, 'If you use OneDrive, look in ', h('code', {}, `OneDrive\\${DEMOS_PATH}`), ' instead.'),
          h('li', {}, 'Replays downloaded from ballchasing.com work too.')),
        h('p', { class: 'muted small' }, 'On PlayStation, Xbox and Switch, replays stay on the console and can’t be copied off it. A teammate on PC can save the same game and send you the file.')),
      me.user
        ? h('section', {},
          h('h2', {}, 'Your replays'),
          mine.length
            ? h('div', { class: 'rl-list' }, mine.map(replayCard))
            : h('p', { class: 'muted' }, 'None yet. Open one above and press Save to keep it here.'))
        : h('p', { class: 'muted' }, 'Anyone can open a replay here. ', h('a', { href: '/login', onclick: () => sessionStorage.setItem('rlreps_after_login', '/replays') }, 'Log in'), ' or ', h('a', { href: '/register', onclick: () => sessionStorage.setItem('rlreps_after_login', '/replays') }, 'sign up'), ' to save replays and share them by link.'),
    );
  }

  function replayCard(r) {
    const del = h('button', { class: 'btn ghost small', type: 'button', onclick: async () => {
      if (!confirm(`Delete “${r.title}” and its notes? This can’t be undone.`)) return;
      del.disabled = true;
      try { await api(`/replays/${r.id}`, { method: 'DELETE' }); card.remove(); } catch (err) { alert(err.message); del.disabled = false; }
    } }, 'Delete');
    const card = h('div', { class: 'rl-card' },
      h('a', { class: 'rl-card-main', href: `/replays/${r.id}` },
        h('strong', {}, r.title),
        h('span', { class: 'rl-card-score' }, scoreLine(r)),
        h('span', { class: 'muted small' }, [mapName(r.meta.map), mmss(r.duration), r.noteCount ? `${r.noteCount} note${r.noteCount === 1 ? '' : 's'}` : null, r.meta.date ? r.meta.date.slice(0, 10).replace(/[-]/g, '/') : null].filter(Boolean).join(' · '))),
      del);
    return card;
  }


  // ---------- one replay ----------
  async function replayView(id) {
    let replay;
    let saved = null;
    if (id === 'new') {
      if (!pending) return navigate('/replays');
      replay = pending;
    } else {
      saved = await api(`/replays/${encodeURIComponent(id)}`);
      const channels = saved.channels || 5;
      const W = 1 + (saved.players.length + 1) * channels;
      replay = { ...saved, channels, W, data: await unpackTrack(saved.track, saved.frames, W), duration: saved.frames / saved.rate };
      delete replay.track;
    }
    const editable = !saved || saved.mine;
    setPage(saved ? `${replay.title} (replay)` : 'New replay', 'A Rocket League replay broken down in the RL Reps Replay lab.');

    const titleInput = h('input', { class: 'rl-title-input', value: replay.title, maxlength: '80', 'aria-label': 'Replay title' });
    const saveStatus = h('span', { class: 'muted small', role: 'status' });
    let viewer;

    // Who's who: the uploader can say which player they are (ring, camera, their side on the left).
    const meSelect = editable ? h('select', { class: 'rl-me', 'aria-label': 'Which player are you?', onchange: () => {
      replay.me = meSelect.value === '' ? null : Number(meSelect.value);
      viewer.setMe(replay.me);
      if (saved) api(`/replays/${saved.id}`, { method: 'PATCH', body: { me: replay.me } }).catch((err) => { saveStatus.textContent = err.message; });
    } }, h('option', { value: '' }, 'Which one is you?'), replay.players.map((p, i) => h('option', { value: String(i), selected: replay.me === i }, `${p.name} (${TEAM_NAME[p.team]})`))) : null;

    async function saveNew() {
      if (!me.user) {
        sessionStorage.setItem('rlreps_after_login', '/replays/new');
        return navigate('/login');
      }
      saveBtn.disabled = true;
      saveStatus.textContent = 'Saving…';
      try {
        const track = await packTrack(replay.data, replay.W);
        const r = await api('/users/me/replays', { method: 'POST', body: {
          title: titleInput.value.trim(), meta: replay.meta, players: replay.players, goals: replay.goals,
          rate: replay.rate, channels: replay.channels, frames: replay.frames, me: replay.me ?? null, footage: replay.footage || null, track,
        } });
        const notes = viewer.notes();
        if (notes.length) await api(`/replays/${r.id}/notes`, { method: 'PUT', body: { notes } });
        pending = null;
        navigate(`/replays/${r.id}`);
      } catch (err) {
        saveStatus.textContent = err.message;
        saveBtn.disabled = false;
      }
    }
    const saveBtn = !saved ? h('button', { class: 'btn', type: 'button', onclick: saveNew }, me.user ? 'Save & get share link' : 'Log in to save') : null;

    let renameTimer;
    if (saved && editable) {
      titleInput.addEventListener('input', () => {
        clearTimeout(renameTimer);
        renameTimer = setTimeout(async () => {
          try { await api(`/replays/${saved.id}`, { method: 'PATCH', body: { title: titleInput.value } }); saveStatus.textContent = 'Saved'; } catch (err) { saveStatus.textContent = err.message; }
        }, 700);
      });
    }
    if (!saved) titleInput.addEventListener('input', () => { replay.title = titleInput.value; });

    const shareBtn = saved ? h('button', { class: 'btn ghost small', type: 'button', onclick: async () => {
      shareBtn.textContent = (await copyText(`${location.origin}/replays/${saved.id}`)) ? 'Link copied ✓' : 'Copy failed';
      setTimeout(() => { shareBtn.textContent = 'Copy share link'; }, 1800);
    } }, 'Copy share link') : null;

    let notesTimer;
    const onNotesChange = saved && editable ? (notes) => {
      saveStatus.textContent = 'Saving notes…';
      clearTimeout(notesTimer);
      notesTimer = setTimeout(async () => {
        try { await api(`/replays/${saved.id}/notes`, { method: 'PUT', body: { notes } }); saveStatus.textContent = 'Notes saved'; } catch (err) { saveStatus.textContent = err.message; }
      }, 800);
    } : saved ? null : (notes) => { replay.notes = notes.slice(); };

    // Footage link and sync: saved a moment after the last change.
    let footageTimer;
    const onFootageChange = editable ? (footage) => {
      replay.footage = footage;
      if (!saved) return Promise.resolve();
      clearTimeout(footageTimer);
      return new Promise((resolve, reject) => {
        footageTimer = setTimeout(async () => {
          try {
            await api(`/replays/${saved.id}`, { method: 'PATCH', body: { footage } });
            saveStatus.textContent = footage ? 'Gameplay video saved' : 'Gameplay video removed';
            resolve();
          } catch (err) { saveStatus.textContent = err.message; reject(err); }
        }, footage ? 600 : 0);
      });
    } : null;

    const stage = h('div', { class: 'rl-stage' });
    render(
      h('a', { href: '/replays', class: 'back' }, '← Replay lab'),
      h('header', { class: 'rl-head' },
        h('div', { class: 'rl-head-main' },
          editable ? titleInput : h('h1', { class: 'rl-title' }, replay.title),
          h('p', { class: 'muted small' },
            scoreLine(replay), ' · ', [mapName(replay.meta.map), mmss(replay.duration), saved ? `uploaded by ${saved.owner}` : 'not saved yet'].filter(Boolean).join(' · '))),
        h('div', { class: 'rl-head-actions' }, meSelect, saveBtn, shareBtn, saveStatus)),
      stage,
    );
    viewer = mountViewer(stage, replay, { editable, notes: saved ? saved.notes : replay.notes, onNotesChange, onFootageChange });
  }

  // ---------- YouTube ----------
  let ytLoading = null;
  function loadYouTube() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    ytLoading ||= new Promise((resolve, reject) => {
      const before = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (before) before(); resolve(); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { ytLoading = null; reject(new Error('YouTube didn’t load. Check your connection and try again.')); };
      document.head.append(s);
    });
    return ytLoading;
  }
  // Same rules as the server (youtubeId in lib/replays.js).
  function youtubeId(input) {
    const s = String(input || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    let u;
    try { u = new URL(s); } catch { return null; }
    const host = u.hostname.replace(/^(www\.|m\.|music\.)/, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') id = u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)/) || [])[1];
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
  }

  // ---------- Rocket League's own Stats API (the game link) ----------
  // The game (not a mod) can open a WebSocket on the player's computer that reports
  // what's happening and accepts replay commands: LoadReplay, SeekReplay,
  // SetGameSpeed, SetMatchPaused, ChangePOV, SetHUDVisibility
  // (https://www.rocketleague.com/developer/stats-api). Nothing is pressed for the
  // player and nothing is installed.
  //
  // Safety rule (Blain's): the site only controls saved replays. Commands are locked
  // until the game says a saved replay is open (ReplayCreated) and is playing it
  // (UpdateState with Elapsed). Leaving it (MatchDestroyed), or any sign of a live
  // game, cuts the connection at once; reconnecting takes a click.
  const GAME_PORT = 49124;
  const GAME_SETUP = '[TAGame.MatchStatsExporter_TA]\nPacketSendRate=30\nPort=49123\nWebPort=49124';
  const LOAD_GRACE = 15000; // ms the game may take to open a replay we asked for

  function gameGateStart(now = 0) {
    return { replay: false, elapsed: null, fileName: '', loadingSince: 0, connectedAt: now, liveSeen: false, players: [], shutdown: null };
  }
  // One message from the game → the next lock state. Pure, so tests can drive it.
  function gameGate(state, msg, now = 0) {
    const s = { ...state };
    const ev = msg && msg.Event;
    const d = (msg && msg.Data) || {};
    if (s.shutdown) return s;
    if (ev === 'ReplayCreated') {
      s.replay = true;
      s.loadingSince = 0;
      s.fileName = String(d.FileName || '');
      return s;
    }
    if (ev === 'MatchDestroyed') {
      s.replay = false;
      s.elapsed = null;
      s.shutdown = 'left';
      return s;
    }
    if (ev === 'UpdateState') {
      const g = d.Game || {};
      s.players = Array.isArray(d.Players) ? d.Players.map((p) => ({ name: String(p.Name || ''), shortcut: Number(p.Shortcut), team: Number(p.TeamNum) })) : s.players;
      s.elapsed = typeof g.Elapsed === 'number' ? g.Elapsed : null;
      s.clock = typeof g.TimeSeconds === 'number' ? (g.bOvertime ? 10000 + g.TimeSeconds : g.TimeSeconds) : null;
      if (!s.replay) {
        // a game is running that isn't a saved replay we know of
        const loading = s.loadingSince && now - s.loadingSince < LOAD_GRACE;
        if (!loading) { s.liveSeen = true; s.shutdown = 'match'; }
      }
      return s;
    }
    // A real match being set up while no saved replay is open.
    if (!s.replay && ['MatchCreated', 'MatchInitialized', 'CountdownBegin', 'RoundStarted', 'PlayerJoined'].includes(ev)) {
      const loading = s.loadingSince && now - s.loadingSince < LOAD_GRACE;
      if (!loading) { s.liveSeen = true; s.shutdown = 'match'; }
    }
    return s;
  }
  // May this command go to the game right now?
  function gameAllows(state, command, now = 0) {
    if (!state || state.shutdown) return false;
    if (command === 'LoadReplay') {
      // only from the menus: connected a moment with no live game reporting
      return !state.replay && !state.liveSeen && now - state.connectedAt > 1500;
    }
    return state.replay && state.elapsed !== null && ['SeekReplay', 'SetGameSpeed', 'SetMatchPaused', 'ChangePOV', 'SetHUDVisibility'].includes(command);
  }

  // The game's Elapsed counts from its own start; the track counts from its first
  // sample. Each time the game clock ticks down we know exactly where that happens
  // in the track, which gives the gap between the two.
  function clockTicks(data, W, rate, frames) {
    const ticks = new Map();
    for (let f = 1; f < frames; f++) {
      const c = data[f * W];
      if (c !== data[(f - 1) * W] && !ticks.has(c)) ticks.set(c, f / rate);
    }
    return ticks;
  }

  function connectGame({ onChange }) {
    let ws = null;
    let state = null;
    let status = 'connecting';
    let reason = '';
    let lastClock = null;
    const offsets = [];
    const set = (st, why = '') => { status = st; reason = why; onChange(link); };
    const link = {
      get status() { return status; },
      get reason() { return reason; },
      get state() { return state; },
      offset: null,
      lastUpdate: 0,
      ticks: null,
      allows: (cmd) => gameAllows(state, cmd, performance.now()),
      send(command, data) {
        if (!ws || ws.readyState !== 1 || !gameAllows(state, command, performance.now())) return false;
        ws.send(JSON.stringify({ Command: command, Data: data }));
        if (command === 'LoadReplay') state = { ...state, loadingSince: performance.now() };
        return true;
      },
      close(why = 'off') {
        if (ws) { ws.onclose = null; try { ws.close(); } catch { /* already closed */ } }
        ws = null;
        set(why === 'off' ? 'off' : 'stopped', why);
      },
    };
    try {
      ws = new WebSocket(`ws://127.0.0.1:${GAME_PORT}`);
    } catch {
      set('failed', 'blocked');
      return link;
    }
    const timer = setTimeout(() => { if (status === 'connecting') { link.close('off'); set('failed', 'noanswer'); } }, 6000);
    ws.onopen = () => { clearTimeout(timer); state = gameGateStart(performance.now()); set('waiting'); };
    ws.onerror = () => {};
    ws.onclose = () => { clearTimeout(timer); ws = null; set(status === 'connecting' ? 'failed' : 'stopped', status === 'connecting' ? 'noanswer' : 'closed'); };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      // Some builds wrap Data as a JSON string.
      if (msg && typeof msg.Data === 'string') { try { msg.Data = JSON.parse(msg.Data); } catch { /* leave it */ } }
      state = gameGate(state, msg, performance.now());
      if (state.shutdown) { link.close(state.shutdown); return; }
      if (msg.Event === 'UpdateState') {
        link.lastUpdate = performance.now();
        // learn the gap between game time and track time from clock ticks
        if (state.replay && state.elapsed !== null && state.clock !== null && link.ticks) {
          if (lastClock !== null && state.clock !== lastClock && link.ticks.has(state.clock)) {
            offsets.push(state.elapsed - link.ticks.get(state.clock));
            if (offsets.length > 7) offsets.shift();
            const sorted = [...offsets].sort((a, b) => a - b);
            link.offset = sorted[sorted.length >> 1];
          }
          lastClock = state.clock;
        }
      }
      const st = state.replay && state.elapsed !== null ? 'replay' : 'waiting';
      if (st !== status) { status = st; reason = ''; }
      onChange(link, msg);
    };
    return link;
  }

  // ---------- the viewer ----------
  const VIEWS = [['field', 'Overhead'], ['3d', '3D'], ['footage', 'Gameplay']];
  const VIEW_LABEL = Object.fromEntries(VIEWS);
  const CAM_MODES = [['ball', 'Ball cam'], ['car', 'Car cam'], ['free', 'Free']];

  function mountViewer(root, replay, { editable, notes: startNotes = [], onNotesChange, onFootageChange }) {
    const { data, W, rate, frames, players, goals } = replay;
    const CH = replay.channels || 5;
    const duration = frames / rate;
    const copyShape = (s) => ({ ...s, points: s.points.map((p) => [...p]) });
    let notes = startNotes.map((n) => ({ ...n, view: n.view || 'field', shapes: n.shapes.map(copyShape) }));
    let t = 0;
    let playing = false;
    let speed = 1;
    let meIdx = replay.me ?? null;
    let flip = meIdx != null && players[meIdx] && players[meIdx].team === 1;
    const opts = { trails: true, names: true, stopAtNotes: true, minimap: true };
    let view = 'field';
    let cam = { mode: 'ball', follow: meIdx ?? 0, orbit: [-90, 35, 9000] };
    let tool = null;
    let color = COLORS[0];
    let draft = null; // { t, view, cam, text, shapes }
    let drawing = null;
    let editingId = null;
    let footage = replay.footage || null;

    // ----- reading the track -----
    const at = (f, e, c) => data[f * W + 1 + e * CH + c];
    // Positions with the replay's small network jitter taken out: one pass that pulls
    // each sample a quarter of the way towards the line through its neighbours, but
    // only where the bend is small; real hits, bounces and landings stay sharp.
    // Moves any point by ~40 units at most; halves the shake behind a chase camera.
    const ENTS = 1 + players.length;
    const smoothPos = new Float32Array(frames * ENTS * 3);
    for (let e = 0; e < ENTS; e++) {
      for (let f = 0; f < frames; f++) {
        for (let c = 0; c < 3; c++) smoothPos[(f * ENTS + e) * 3 + c] = at(f, e, c);
        if (f === 0 || f === frames - 1 || at(f - 1, e, 0) === MISSING || at(f, e, 0) === MISSING || at(f + 1, e, 0) === MISSING) continue;
        const d = [0, 1, 2].map((c) => at(f - 1, e, c) - 2 * at(f, e, c) + at(f + 1, e, c));
        const m = Math.hypot(d[0], d[1], d[2]);
        const w = m < 150 ? 1 : m > 300 ? 0 : 2 - m / 150;
        for (let c = 0; c < 3; c++) smoothPos[(f * ENTS + e) * 3 + c] += (w * d[c]) / 4;
      }
    }
    const pos = (f, e, c) => smoothPos[(f * ENTS + e) * 3 + c];
    const BOOST = CH - 1;
    function quatAt(f, e) {
      if (CH === 5) { const yaw = at(f, e, 3) / 10000; return [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)]; }
      return [at(f, e, 3) / 4096, at(f, e, 4) / 4096, at(f, e, 5) / 4096, at(f, e, 6) / 4096];
    }
    const yawOf = (q) => Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[1] * q[1] + q[2] * q[2]));
    function sample(f, e) {
      const q = quatAt(f, e);
      return { x: pos(f, e, 0), y: pos(f, e, 1), z: pos(f, e, 2), q, yaw: yawOf(q), boost: at(f, e, BOOST) };
    }
    function stateAt(time, e) {
      const ft = Math.max(0, Math.min(frames - 1, time * rate));
      const f0 = Math.floor(ft);
      const f1 = Math.min(frames - 1, f0 + 1);
      const a = ft - f0;
      const has0 = at(f0, e, 0) !== MISSING;
      const has1 = at(f1, e, 0) !== MISSING;
      if (!has0 && !has1) return null;
      if (!has0) return a < 0.5 ? null : sample(f1, e);
      if (!has1 || f0 === f1) return sample(f0, e);
      const s0 = sample(f0, e);
      const s1 = sample(f1, e);
      if (Math.hypot(s1.x - s0.x, s1.y - s0.y) > 1500) return a < 0.5 ? s0 : s1; // respawn / teleport
      const dot = s0.q[0] * s1.q[0] + s0.q[1] * s1.q[1] + s0.q[2] * s1.q[2] + s0.q[3] * s1.q[3];
      const sg = dot < 0 ? -1 : 1;
      const q = s0.q.map((v, i) => v + (sg * s1.q[i] - v) * a);
      const len = Math.hypot(...q) || 1;
      const qn = q.map((v) => v / len);
      // Positions follow a smooth curve through the samples on either side (Catmull-Rom),
      // not straight lines, so turns and arcs don't look like corners at 10 a second.
      const near = (g, from) => (g >= 0 && g < frames && at(g, e, 0) !== MISSING ? (() => { const v = sample(g, e); return Math.hypot(v.x - from.x, v.y - from.y) < 1500 ? v : from; })() : from);
      const sA = near(f0 - 1, s0);
      const sD = near(f1 + 1, s1);
      const cr = (k) => {
        const p0 = sA[k], p1 = s0[k], p2 = s1[k], p3 = sD[k];
        return 0.5 * (2 * p1 + (p2 - p0) * a + (2 * p0 - 5 * p1 + 4 * p2 - p3) * a * a + (3 * p1 - p0 - 3 * p2 + p3) * a * a * a);
      };
      return { x: cr('x'), y: cr('y'), z: Math.max(0, cr('z')), q: qn, yaw: yawOf(qn), boost: a < 0.5 ? s0.boost : s1.boost };
    }
    const clockAt = (time) => data[Math.max(0, Math.min(frames - 1, Math.floor(time * rate))) * W];

    // Kickoffs: the clock starts counting 1 second after "GO".
    const kickoffs = [];
    for (let f = 1, still = 0; f < frames; f++) {
      const c0 = data[(f - 1) * W];
      const c1 = data[f * W];
      if (c1 === c0) still++;
      else {
        if (c0 < 10000 && c1 === c0 - 1 && still >= rate * 2) kickoffs.push(Math.max(0, f / rate - 1));
        still = 0;
      }
    }

    // ----- DOM -----
    const tabs = VIEWS.map(([id, label]) => h('button', { class: 'rl-tab', type: 'button', role: 'tab', 'aria-selected': 'false', onclick: () => setView(id) }, label));
    const fieldCanvas = h('canvas', { class: 'rl-canvas', 'aria-label': 'Top-down view of the replay' });
    const threeBox = h('div', { class: 'rl-3d', hidden: true }, h('p', { class: 'rl-loading' }, 'Loading 3D…'));
    const ytHolder = h('div', { class: 'rl-yt' });
    const footEmpty = h('div', { class: 'rl-foot-empty' });
    const footBox = h('div', { class: 'rl-foot', hidden: true }, ytHolder, footEmpty);
    const minimap = h('canvas', { class: 'rl-minimap', hidden: true, 'aria-hidden': 'true' });
    const ink = h('canvas', { class: 'rl-ink', 'aria-hidden': 'true' });
    const caption = h('div', { class: 'rl-caption', hidden: true });
    const clockEl = h('div', { class: 'rl-clock' });
    const footMsg = h('div', { class: 'rl-foot-msg', hidden: true });
    const field = h('div', { class: 'rl-field' }, fieldCanvas, threeBox, footBox, minimap, ink, clockEl, footMsg, caption);
    const playBtn = h('button', { class: 'rl-play', type: 'button', 'aria-label': 'Play', title: 'Play / pause (Space)', onclick: () => setPlaying(!playing) });
    const scrub = h('input', { class: 'rl-scrub', type: 'range', min: '0', max: String(Math.round(duration * 100)), step: '1', value: '0', 'aria-label': 'Time in the replay',
      oninput: () => seek(Number(scrub.value) / 100) });
    const marks = h('div', { class: 'rl-marks', 'aria-hidden': 'true' });
    const timeEl = h('span', { class: 'rl-time' });
    const stepBtn = (label, title, d, dt) => h('button', { class: 'rl-btn', type: 'button', title, 'aria-label': title, onclick: () => { setPlaying(false); seek(t + dt); } }, icon(d), label ? h('span', {}, label) : null);
    const speedBtns = SPEEDS.map((s) => h('button', { class: `rl-chip${s === 1 ? ' on' : ''}`, type: 'button', onclick: () => setSpeed(s) }, `${s}×`));
    const toggle = (key, label) => h('label', { class: 'rl-toggle' }, h('input', { type: 'checkbox', checked: opts[key], onchange: (e) => { opts[key] = e.target.checked; resize(); } }), label);
    const flipBtn = h('button', { class: 'rl-chip', type: 'button', title: 'Swap which goal is on the left', onclick: () => { flip = !flip; draw(); } }, '⇄ Flip sides');

    // 3D camera bar
    const camBtns = CAM_MODES.map(([id, label]) => h('button', { class: 'rl-chip', type: 'button', onclick: () => { cam = { ...cam, mode: id }; updateCamUi(); draw({ snap: true }); } }, label));
    const followSelect = h('select', { class: 'rl-me rl-follow', 'aria-label': 'Camera follows', onchange: () => { cam = { ...cam, follow: Number(followSelect.value) }; draw({ snap: true }); } },
      players.map((p, i) => h('option', { value: String(i) }, `${p.name} (${TEAM_NAME[p.team]})`)));
    const camBar = h('div', { class: 'rl-row rl-cambar', hidden: true },
      h('span', { class: 'muted small' }, 'Camera'), camBtns, h('span', { class: 'muted small rl-follow-label' }, 'following'), followSelect,
      h('span', { class: 'muted small rl-free-hint' }, 'Drag to turn · scroll to zoom (zoom in to circle the ball)'));

    // Footage sync bar (uploader only)
    const kickSelect = h('select', { class: 'rl-me', 'aria-label': 'Which kickoff' }, (kickoffs.length ? kickoffs : [0]).map((k, i) => h('option', { value: String(k) }, kickoffs.length ? `Kickoff ${i + 1} (${clockText(clockAt(k))})` : 'Start of the replay')));
    const nudge = (d, label) => h('button', { class: 'rl-chip', type: 'button', title: `Move the footage ${Math.abs(d)} s ${d < 0 ? 'earlier' : 'later'} against the replay`, onclick: () => setOffset(offsetNow() + d) }, label);
    const syncBar = h('div', { class: 'rl-sync', hidden: true },
      h('p', { class: 'small' }, h('strong', {}, 'Line up the video: '), 'pause the video right when a kickoff starts (the moment it says GO), pick that kickoff, and press “Video is here”. Then check the mini-map and nudge if needed.'),
      h('div', { class: 'rl-row' }, kickSelect,
        h('button', { class: 'btn small', type: 'button', onclick: () => { if (!vidReady() || !seekable()) return; setOffset(vid.time() - Number(kickSelect.value)); } }, 'Video is here'),
        h('span', { class: 'muted small' }, 'Nudge'), nudge(-1, '−1 s'), nudge(-0.1, '−0.1'), nudge(0.1, '+0.1'), nudge(1, '+1 s'),
        h('button', { class: 'linkish small rl-remove-video', type: 'button', onclick: () => { if (confirm('Remove the gameplay video from this replay?')) setFootage(null); } }, 'Remove video')));

    // Gameplay tab bars (the player itself is set up further down)
    const localVideo = h('video', { class: 'rl-local-video', playsinline: true, muted: true, hidden: true });
    localVideo.muted = true;
    const liveBadge = h('span', { class: 'rl-live-badge' }, '● LIVE');
    const recTime = h('span', { class: 'small rl-rec-time' });
    const recBtn = h('button', { class: 'btn small', type: 'button', onclick: () => (recorder ? stopRecording() : startRecording()) }, 'Record');
    const liveBar = h('div', { class: 'rl-sync rl-livebar', hidden: true },
      h('p', { class: 'small' }, h('strong', {}, 'Mirroring Rocket League. '), 'Play the replay in the game. Pause here to freeze the picture and draw on it. Record to get a clip you can rewind, slow down and line up with this replay.'),
      h('div', { class: 'rl-row' }, liveBadge, recBtn, recTime,
        h('button', { class: 'linkish small', type: 'button', onclick: () => stopVideo() }, 'Stop mirroring')));
    const clipBar = h('div', { class: 'rl-row rl-clipbar', hidden: true },
      h('span', { class: 'small muted rl-clip-name' }),
      h('button', { class: 'btn ghost small', type: 'button', onclick: () => { if (!clipUrl) return; const a = h('a', { href: clipUrl, download: clipName || 'rocket-league-clip.webm' }); document.body.append(a); a.click(); a.remove(); } }, 'Download clip'),
      h('button', { class: 'linkish small', type: 'button', onclick: () => stopVideo() }, 'Close clip'));
    footBox.append(localVideo);
    // ----- the game link bar (Rocket League's Stats API) -----
    let game = null;
    let lastGameCmd = 0;
    let gameHud = true;
    const gameStatus = h('span', { class: 'small rl-game-status', role: 'status' });
    const gameConnectBtn = h('button', { class: 'btn small', type: 'button', onclick: () => startGame() }, 'Connect your game');
    const gameOpenBtn = h('button', { class: 'btn ghost small', type: 'button', hidden: true, onclick: () => {
      if (!game || !replay.meta.fileName) return;
      if (!game.send('LoadReplay', { FileName: replay.meta.fileName })) gameStatus.textContent = 'Go to the main menu in Rocket League first, then try again.';
    } }, 'Open this replay in the game');
    const gameFollow = h('select', { class: 'rl-me', hidden: true, 'aria-label': 'Camera in the game', onchange: () => {
      const v = gameFollow.value;
      if (game) game.send('ChangePOV', v === 'ball' ? { Focus: 'Ball', Perspective: 'SoftAttach' } : v === 'director' ? { Perspective: 'Camera_Director' } : v === 'fly' ? { Perspective: 'Fly' } : { Focus: v, Perspective: 'PlayerView' });
    } });
    const gameHudBtn = h('button', { class: 'rl-chip', type: 'button', hidden: true, onclick: () => { gameHud = !gameHud; if (game) game.send('SetHUDVisibility', { bVisible: gameHud }); gameHudBtn.textContent = gameHud ? 'Hide game HUD' : 'Show game HUD'; } }, 'Hide game HUD');
    const gameOffBtn = h('button', { class: 'linkish small', type: 'button', hidden: true, onclick: () => { if (game) game.close('off'); } }, 'Disconnect');
    const setupBox = h('pre', { class: 'rl-ini' }, GAME_SETUP);
    const gameSetup = h('details', { class: 'rl-howto rl-game-setup' }, h('summary', {}, 'How to set it up (once, PC)'),
      h('ol', { class: 'small' },
        h('li', {}, 'Close Rocket League. In the folder you installed it to (Epic usually ', h('code', {}, 'C:\\Program Files\\Epic Games\\rocketleague'), ', Steam ', h('code', {}, '…\\steamapps\\common\\rocketleague'), '), open ', h('code', {}, 'TAGame\\Config\\TAStatsAPI.ini'), ' in Notepad (or ', h('code', {}, 'DefaultStatsAPI.ini'), ' if there isn’t one).'),
        h('li', {}, 'Make sure it has these lines, then save:', setupBox,
          h('button', { class: 'btn ghost small', type: 'button', onclick: async (e) => { e.target.textContent = (await copyText(GAME_SETUP)) ? 'Copied ✓' : 'Copy failed'; } }, 'Copy')),
        h('li', {}, 'Start Rocket League, then press ', h('strong', {}, 'Connect your game'), ' here. If your browser asks to let this site reach devices on your computer, allow it.'),
        h('li', {}, 'Open this replay in the game. Now pause, slow-mo, jumps, notes and the camera here control the game.')),
      h('p', { class: 'small muted' }, 'This uses Rocket League’s own Stats API from Psyonix. Nothing is installed and no buttons are pressed for you. It only works on saved replays: the moment you leave the replay or a match starts, the link switches itself off.'));
    const gameBar = h('div', { class: 'rl-gamebar' },
      h('div', { class: 'rl-row' }, h('strong', { class: 'small' }, 'Rocket League'), gameConnectBtn, gameStatus, gameOpenBtn, gameFollow, gameHudBtn, gameOffBtn),
      gameSetup);
    const gameDriving = () => Boolean(game && game.status === 'replay');

    function startGame() {
      if (game) game.close('off');
      game = connectGame({ onChange: onGame });
      game.ticks = clockTicks(data, W, rate, frames);
      onGame(game);
    }
    let gamePrev = null;
    let gameStill = 0;
    function onGame(link, msg) {
      if (link !== game) return;
      const st = link.status;
      const on = st === 'waiting' || st === 'replay';
      gameConnectBtn.hidden = on || st === 'connecting';
      gameOpenBtn.hidden = !(st === 'waiting' && replay.meta.fileName);
      gameFollow.hidden = gameHudBtn.hidden = st !== 'replay';
      gameOffBtn.hidden = !on;
      gameSetup.hidden = on;
      const other = link.state && link.state.fileName && replay.meta.fileName && link.state.fileName !== replay.meta.fileName;
      gameStatus.textContent = {
        connecting: 'Connecting…',
        waiting: replay.meta.fileName ? 'Connected. Open this replay in the game.' : 'Connected. Open this replay in the game (Replays menu).',
        replay: other ? `Controlling the game, but it’s playing a different replay (${link.state.fileName}).` : link.offset === null ? 'Controlling the game ✓ (lining up: let the clock tick once)' : 'Controlling the game ✓',
        off: '',
        stopped: { match: 'Switched off: a match started, so the site let go of your game.', left: 'Switched off: you left the replay.', closed: 'Rocket League closed the link.' }[link.reason] || 'Switched off.',
        failed: 'Couldn’t reach Rocket League. Check the setup below, that the game is running, and that you allowed this site to reach your computer.',
      }[st] || '';
      gameStatus.dataset.state = st;
      if (st === 'replay') {
        const players = (link.state && link.state.players) || [];
        const key = players.map((p) => `${p.shortcut}:${p.name}`).join('|');
        if (gameFollow.dataset.key !== key) {
          gameFollow.dataset.key = key;
          gameFollow.replaceChildren(h('option', { value: 'director' }, 'Game camera: Director'), h('option', { value: 'ball' }, 'Follow the ball'), h('option', { value: 'fly' }, 'Free camera'),
            ...players.filter((p) => Number.isFinite(p.shortcut)).map((p) => h('option', { value: String(p.shortcut) }, `Follow ${p.name}`)));
        }
      }
      if (st !== 'replay') { gamePrev = null; if (!on && playing && !raf) setPlaying(false); return; }
      // the game's replay time drives the site
      if (!msg || msg.Event !== 'UpdateState' || link.state.elapsed === null) return;
      const e = link.state.elapsed;
      const gameT = e - (link.offset || 0);
      gameStill = gamePrev !== null && Math.abs(e - gamePrev) < 1e-4 ? gameStill + 1 : 0;
      const gamePlaying = gameStill < 2;
      if (performance.now() - lastGameCmd > 700) {
        if (gamePlaying !== playing) { playing = gamePlaying; playBtn.replaceChildren(icon(playing ? 'M8 5v14M16 5v14' : 'M7 5l12 7-12 7Z')); playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play'); }
        // stop at notes
        if (opts.stopAtNotes && gamePlaying && gamePrev !== null) {
          const prevT = gamePrev - (link.offset || 0);
          const hit = notes.find((n) => n.pause !== false && n.t > prevT + 1e-6 && n.t <= gameT);
          if (hit) { gamePrev = e; setPlaying(false); seek(hit.t); showNote(hit); return; }
        }
        t = Math.max(0, Math.min(duration, gameT));
        draw();
      }
      gamePrev = e;
    }

    const controls = h('div', { class: 'rl-controls' },
      gameBar, camBar, liveBar, clipBar, syncBar,
      h('div', { class: 'rl-timeline' }, marks, scrub),
      h('div', { class: 'rl-row' },
        stepBtn('5s', 'Back 5 seconds (J)', 'M11 17 6 12l5-5M18 17l-5-5 5-5', -5),
        stepBtn('', 'Back one step (←)', 'M15 18l-6-6 6-6', -1 / rate),
        playBtn,
        stepBtn('', 'Forward one step (→)', 'M9 18l6-6-6-6', 1 / rate),
        stepBtn('5s', 'Forward 5 seconds (L)', 'M13 17l5-5-5-5M6 17l5-5-5-5', 5),
        timeEl,
        h('span', { class: 'rl-speeds', role: 'group', 'aria-label': 'Speed' }, speedBtns)),
      h('div', { class: 'rl-row rl-options' }, toggle('trails', 'Trails'), toggle('names', 'Names'), toggle('stopAtNotes', 'Stop at notes'), toggle('minimap', 'Mini-map'), flipBtn));

    // Scoreboard with live boost.
    const boostCells = [];
    const board = h('table', { class: 'rl-board' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', { title: 'Boost right now' }, 'Boost'), h('th', {}, 'Score'), h('th', { title: 'Goals' }, 'G'), h('th', { title: 'Assists' }, 'A'), h('th', { title: 'Saves' }, 'Sv'), h('th', { title: 'Shots' }, 'Sh'))),
      h('tbody', {}, [0, 1].flatMap((team) => players.map((p, i) => [p, i]).filter(([p]) => p.team === team).map(([p, i]) => {
        const cell = h('td', { class: 'rl-boost-cell' });
        boostCells[i] = cell;
        return h('tr', { class: `team-${team}` }, h('td', {}, h('span', { class: 'rl-dot', style: `background:${TEAM[team]}` }), p.name), cell,
          h('td', {}, String(p.score)), h('td', {}, String(p.goals)), h('td', {}, String(p.assists)), h('td', {}, String(p.saves)), h('td', {}, String(p.shots)));
      }))));

    const goalList = h('div', { class: 'rl-goals' }, goals.length
      ? goals.map((g) => h('button', { class: 'rl-goal', type: 'button', title: 'Jump to 5 seconds before this goal', onclick: () => { setPlaying(false); seek(g.t - 5); } },
        h('span', { class: 'rl-dot', style: `background:${TEAM[g.team]}` }), h('span', {}, g.player || TEAM_NAME[g.team]), h('span', { class: 'muted' }, clockText(clockAt(g.t)))))
      : h('p', { class: 'muted small' }, 'No goals in this replay.'));

    // Drawing tools (uploader only).
    const toolBtns = TOOLS.map(([id, label, d]) => h('button', { class: 'rl-tool', type: 'button', 'aria-pressed': 'false', title: label, onclick: () => setTool(tool === id ? null : id) }, icon(d), h('span', {}, label)));
    const colorBtns = COLORS.map((c) => h('button', { class: `rl-swatch${c === color ? ' on' : ''}`, type: 'button', style: `--c:${c}`, 'aria-label': `Colour ${c}`, onclick: () => { color = c; colorBtns.forEach((b, i) => b.classList.toggle('on', COLORS[i] === c)); } }));
    const draftText = h('textarea', { class: 'rl-note-text', rows: '3', maxlength: '500', placeholder: 'What were you thinking here? What should you have done?', 'aria-label': 'Note text', oninput: () => { ensureDraft().text = draftText.value; } });
    const pinBtn = h('button', { class: 'btn small', type: 'button', onclick: () => commitDraft() }, 'Pin note');
    const undoBtn = h('button', { class: 'btn ghost small', type: 'button', title: 'Undo last drawing (Ctrl+Z)', onclick: () => undo() }, 'Undo');
    const discardBtn = h('button', { class: 'btn ghost small', type: 'button', onclick: () => { draft = null; editingId = null; draftText.value = ''; updateDraftUi(); draw(); } }, 'Discard');
    const draftLabel = h('p', { class: 'small rl-draft-label' });
    const notesList = h('ol', { class: 'rl-notes' });
    const toolsPanel = editable ? h('section', { class: 'rl-panel' },
      h('h2', {}, 'Draw & take notes'),
      h('p', { class: 'muted small' }, 'Pause, pick a tool and draw on any view. Write what you were thinking, then pin it to this moment.'),
      h('div', { class: 'rl-tools' }, toolBtns),
      h('div', { class: 'rl-swatches' }, colorBtns),
      draftLabel, draftText,
      h('div', { class: 'rl-row' }, pinBtn, undoBtn, discardBtn)) : null;

    root.replaceChildren(
      h('div', { class: 'rl-layout' },
        h('div', { class: 'rl-main' }, h('div', { class: 'rl-tabs', role: 'tablist', 'aria-label': 'View' }, tabs), field, controls),
        h('aside', { class: 'rl-side' },
          toolsPanel,
          h('section', { class: 'rl-panel' }, h('h2', {}, 'Notes'), notesList),
          h('section', { class: 'rl-panel' }, h('h2', {}, 'Goals'), goalList),
          h('section', { class: 'rl-panel rl-board-wrap' }, h('h2', {}, 'Scoreboard'), board))),
      h('p', { class: 'muted small rl-keys' }, 'Keys: Space play/pause · ← → step · Shift+← → 1 second · J / L 5 seconds · 1 2 3 switch view · Esc stop drawing'),
    );

    // ----- sizes -----
    let boxW = 0;
    let boxH = 0;
    function sizeCanvas(c, w, hgt) {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(w * dpr);
      c.height = Math.round(hgt * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${hgt}px`;
    }
    function resize() {
      const w = field.clientWidth;
      if (!w) return;
      boxW = w;
      boxH = Math.round(view === 'field' ? (w * VIEW.h) / VIEW.w : (w * 9) / 16);
      field.style.height = `${boxH}px`;
      if (view === 'field') sizeCanvas(fieldCanvas, boxW, boxH);
      sizeCanvas(ink, boxW, boxH);
      const mw = Math.round(Math.min(260, Math.max(140, boxW * 0.26)));
      sizeCanvas(minimap, mw, Math.round((mw * VIEW.h) / VIEW.w));
      minimap.hidden = view === 'field' || !opts.minimap || (view === 'footage' && !hasVideo());
      if (scene3d) scene3d.resize(boxW, boxH);
      draw({ snap: true });
    }

    // ----- overhead drawing -----
    // A painter maps field positions (unreal units) onto a canvas w wide.
    function painter(w) {
      const scale = w / VIEW.w;
      const s = flip ? -1 : 1;
      return {
        scale,
        to: (x, y) => [(s * y + VIEW.w / 2) * scale, (-s * x + VIEW.h / 2) * scale],
        from: (sx, sy) => [-s * (sy / scale - VIEW.h / 2), s * (sx / scale - VIEW.w / 2)],
      };
    }

    function drawPitch(ctx, P, w, hgt, small) {
      ctx.fillStyle = '#0f1a14';
      ctx.fillRect(0, 0, w, hgt);
      const { x: X, y: Y, corner: C, goalW: G, goalD: D } = F;
      const pts = [[-X, -Y + C], [-X + C, -Y], [-G, -Y], [-G, -Y - D], [G, -Y - D], [G, -Y], [X - C, -Y], [X, -Y + C], [X, Y - C], [X - C, Y], [G, Y], [G, Y + D], [-G, Y + D], [-G, Y], [-X + C, Y], [-X, Y - C]];
      ctx.beginPath();
      pts.forEach(([x, y], i) => { const [sx, sy] = P.to(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
      ctx.closePath();
      const [ax] = P.to(0, -F.y);
      const [bx] = P.to(0, F.y);
      const grad = ctx.createLinearGradient(ax, 0, bx, 0);
      grad.addColorStop(0, '#16324a');
      grad.addColorStop(0.5, '#1b3a26');
      grad.addColorStop(1, '#4a2c16');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = small ? 1 : 2;
      ctx.stroke();
      for (const [team, ys] of [[0, -1], [1, 1]]) {
        const [x1, y1] = P.to(-F.goalW, ys * F.y);
        const [x2, y2] = P.to(F.goalW, ys * (F.y + F.goalD));
        ctx.fillStyle = team ? 'rgba(255,138,42,.35)' : 'rgba(77,163,255,.35)';
        ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      }
      if (small) return;
      ctx.strokeStyle = 'rgba(255,255,255,.3)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(...P.to(-F.x, 0));
      ctx.lineTo(...P.to(F.x, 0));
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(...P.to(0, 0), 1000 * P.scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,210,63,.55)';
      for (const [x, y] of SMALL_PADS) { ctx.beginPath(); ctx.arc(...P.to(x, y), Math.max(1.5, 70 * P.scale), 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = 'rgba(255,210,63,.85)';
      for (const [x, y] of BIG_PADS) { ctx.beginPath(); ctx.arc(...P.to(x, y), Math.max(3, 150 * P.scale), 0, Math.PI * 2); ctx.fill(); }
    }

    function drawTrail(ctx, P, e, col, secs) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      let prev = null;
      const f1 = Math.floor(t * rate);
      for (let f = Math.max(0, f1 - Math.round(secs * rate)); f <= f1; f++) {
        if (at(f, e, 0) === MISSING) { started = false; continue; }
        const [sx, sy] = P.to(at(f, e, 0), at(f, e, 1));
        if (started && prev && Math.hypot(sx - prev[0], sy - prev[1]) < 1200 * P.scale) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
        started = true;
        prev = [sx, sy];
      }
      const now = stateAt(t, e);
      if (now && started) ctx.lineTo(...P.to(now.x, now.y));
      ctx.stroke();
    }

    function drawCar(ctx, P, s, team, name, isMe, small, w) {
      const [sx, sy] = P.to(s.x, s.y);
      const L = Math.max(small ? 7 : 14, 250 * P.scale);
      const Wd = Math.max(small ? 5 : 9, 160 * P.scale);
      const [hx, hy] = P.to(s.x + Math.cos(s.yaw) * 100, s.y + Math.sin(s.yaw) * 100);
      const ang = Math.atan2(hy - sy, hx - sx);
      const air = s.z > 60;
      ctx.save();
      ctx.translate(sx, sy);
      if (isMe) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = small ? 1.5 : 2.5; ctx.beginPath(); ctx.arc(0, 0, L * 0.85, 0, Math.PI * 2); ctx.stroke(); }
      ctx.rotate(ang);
      if (s.boost >= 256 && !small) {
        ctx.fillStyle = '#ffb347';
        ctx.beginPath(); ctx.moveTo(-L / 2, -Wd / 4); ctx.lineTo(-L / 2 - L * 0.55, 0); ctx.lineTo(-L / 2, Wd / 4); ctx.fill();
      }
      ctx.fillStyle = TEAM[team];
      ctx.strokeStyle = air ? '#ffffff' : 'rgba(0,0,0,.6)';
      ctx.lineWidth = air ? 2 : 1;
      ctx.beginPath();
      ctx.roundRect(-L / 2, -Wd / 2, L, Wd, Wd * 0.3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.beginPath(); ctx.moveTo(L / 2 - 2, 0); ctx.lineTo(L / 2 - L * 0.32, -Wd * 0.3); ctx.lineTo(L / 2 - L * 0.32, Wd * 0.3); ctx.fill();
      ctx.restore();
      if (small) return;
      const boost = Math.round((s.boost % 256) / 2.55);
      const bw = L * 1.1;
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.fillRect(sx - bw / 2, sy + L * 0.62, bw, 4);
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(sx - bw / 2, sy + L * 0.62, (bw * boost) / 100, 4);
      if (opts.names || isMe) {
        ctx.font = `600 ${Math.max(10, Math.min(13, w / 75))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,.75)';
        const label = air ? `${name} ↑${Math.round(s.z)}` : name;
        ctx.strokeText(label, sx, sy - L * 0.7);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, sx, sy - L * 0.7);
      }
    }

    function drawBall(ctx, P, s, small, w) {
      const [sx, sy] = P.to(s.x, s.y);
      const r = Math.max(small ? 3.5 : 6, 150 * P.scale);
      const lift = Math.min(1, Math.max(0, (s.z - 93) / 1900));
      ctx.fillStyle = 'rgba(0,0,0,.45)';
      ctx.beginPath(); ctx.arc(sx, sy, r * 0.9, 0, Math.PI * 2); ctx.fill();
      const rr = r * (1 + lift * 0.7);
      ctx.fillStyle = '#f4f4f4';
      ctx.strokeStyle = '#111';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(sx, sy, rr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (s.z > 250 && !small) {
        ctx.font = `600 ${Math.max(10, Math.min(12, w / 80))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,.75)';
        ctx.strokeText(`↑${Math.round(s.z)}`, sx, sy - rr - 4);
        ctx.fillStyle = '#fff';
        ctx.fillText(`↑${Math.round(s.z)}`, sx, sy - rr - 4);
      }
    }

    function drawOverhead(canvas, small) {
      const w = parseFloat(canvas.style.width) || 0;
      const hgt = parseFloat(canvas.style.height) || 0;
      if (!w) return;
      const ctx = canvas.getContext('2d');
      ctx.setTransform(canvas.width / w, 0, 0, canvas.width / w, 0, 0);
      const P = painter(w);
      drawPitch(ctx, P, w, hgt, small);
      if (opts.trails && !small) {
        drawTrail(ctx, P, 0, 'rgba(255,255,255,.45)', 2);
        if (meIdx != null) drawTrail(ctx, P, meIdx + 1, `${TEAM[players[meIdx].team]}aa`, 3);
      }
      const ball = stateAt(t, 0);
      const items = players.map((p, i) => ({ p, i, s: stateAt(t, i + 1) })).filter((c) => c.s).sort((a, b) => a.s.z - b.s.z);
      let ballDrawn = false;
      for (const c of items) {
        if (ball && !ballDrawn && ball.z < c.s.z) { drawBall(ctx, P, ball, small, w); ballDrawn = true; }
        drawCar(ctx, P, c.s, c.p.team, c.p.name, c.i === meIdx || (small && view === '3d' && cam.mode !== 'free' && c.i === cam.follow), small, w);
      }
      if (ball && !ballDrawn) drawBall(ctx, P, ball, small, w);
    }

    // ----- drawings on top (any view) -----
    // Overhead drawings are field positions; 3D and footage ones are screen positions (0–10000).
    function toInk(v, [x, y]) {
      if (v === 'field') return painter(boxW).to(x, y);
      return [(x / 10000) * boxW, (y / 10000) * boxH];
    }
    function fromInk(sx, sy) {
      if (view === 'field') return painter(boxW).from(sx, sy).map(Math.round);
      return [Math.round(Math.max(0, Math.min(10000, (sx / boxW) * 10000))), Math.round(Math.max(0, Math.min(10000, (sy / boxH) * 10000)))];
    }
    function drawShape(ctx, s, v) {
      const pts = s.points.map((p) => toInk(v, p));
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(0,0,0,.6)';
      ctx.shadowBlur = 3;
      ctx.beginPath();
      if (s.type === 'circle') {
        const [[ax, ay], [bx, by]] = pts;
        ctx.arc(ax, ay, Math.hypot(bx - ax, by - ay), 0, Math.PI * 2);
        ctx.stroke();
      } else {
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
        if (s.type === 'arrow' && pts.length >= 2) {
          const [ax, ay] = pts[pts.length - 2];
          const [bx, by] = pts[pts.length - 1];
          const a = Math.atan2(by - ay, bx - ax);
          const k = 14;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx - k * Math.cos(a - 0.45), by - k * Math.sin(a - 0.45));
          ctx.lineTo(bx - k * Math.cos(a + 0.45), by - k * Math.sin(a + 0.45));
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.shadowBlur = 0;
    }

    // A 3D drawing is a screen position, so it only lines up with the camera it was drawn with.
    function sameCam(n) {
      if (n.view !== '3d' || !n.cam) return true;
      if (n.cam.mode !== cam.mode) return false;
      if (cam.mode === 'free') return n.cam.orbit && n.cam.orbit.every((v, i) => Math.abs(v - cam.orbit[i]) < (i === 2 ? 50 : 0.5));
      return n.cam.follow === cam.follow;
    }
    const camName = (c) => {
      const mode = (CAM_MODES.find(([id]) => id === (c && c.mode)) || CAM_MODES[0])[1].toLowerCase();
      return c && c.mode !== 'free' && players[c.follow] ? `${mode} on ${players[c.follow].name}` : mode;
    };

    // Notes on screen now: from their moment until NOTE_HOLD seconds later.
    const showing = () => notes.filter((n) => t >= n.t - 0.02 && t <= n.t + NOTE_HOLD && n.id !== editingId);

    // ----- 3D -----
    let scene3d = null;
    let loading3d = null;
    function load3d() {
      loading3d ||= import('/replay-3d.js').then((m) => {
        threeBox.replaceChildren();
        scene3d = m.createScene(threeBox, { teamColors: TEAM });
        resize();
      }).catch((err) => {
        loading3d = null;
        threeBox.replaceChildren(h('p', { class: 'rl-loading' }, /webgl/i.test(err.message) ? 'The 3D view needs WebGL, which this browser has switched off. Try another browser, or turn on hardware acceleration.' : `The 3D view didn’t load (${err.message}). Reload the page to try again.`));
      });
      return loading3d;
    }
    function updateCamUi() {
      camBtns.forEach((b, i) => b.classList.toggle('on', CAM_MODES[i][0] === cam.mode));
      followSelect.value = String(cam.follow ?? 0);
      camBar.classList.toggle('free', cam.mode === 'free');
    }

    // ----- gameplay video -----
    // One player for every source: the saved YouTube link, a live mirror of the
    // Rocket League window (screen sharing), or a clip recorded from the mirror or
    // opened from this computer. The last two stay in this browser only.
    let vid = null; // { kind: 'youtube' | 'live' | 'file', ready, time, seek, play, pause, rate, destroy }
    let localOffset = 0; // video time − replay time for a clip (not saved)
    let recorder = null;
    let recChunks = [];
    let recStart = 0;
    let clipUrl = null;
    let clipName = '';
    const vidReady = () => Boolean(vid && vid.ready());
    const hasVideo = () => Boolean(vid || footage);
    const canMirror = Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && window.isSecureContext);
    const offsetNow = () => (vid && vid.kind !== 'youtube' ? localOffset : footage ? footage.offset : 0);
    const seekable = () => vid && vid.kind !== 'live';

    function setOffset(o) {
      const off = Math.round(o * 100) / 100;
      if (vid && vid.kind !== 'youtube') localOffset = off;
      else if (footage) {
        footage = { ...footage, offset: off };
        if (onFootageChange) onFootageChange(footage);
      } else return;
      if (vidReady() && seekable()) t = Math.max(0, Math.min(duration, vid.time() - off));
      draw();
    }
    async function setFootage(f) {
      footage = f;
      if (onFootageChange) await onFootageChange(f);
      if (vid && vid.kind === 'youtube') { vid.destroy(); vid = null; }
      buildFootage();
      resize();
    }
    function stopVideo() {
      if (recorder) stopRecording();
      if (vid && vid.kind !== 'youtube') { vid.destroy(); vid = null; }
      buildFootage();
      resize();
    }

    // A <video> on this page: a live stream or a clip file.
    function videoSource(kind, src) {
      localVideo.hidden = false;
      localVideo.srcObject = kind === 'live' ? src : null;
      if (kind === 'file') localVideo.src = src;
      let ok = false;
      const onMeta = () => {
        // Clips recorded in the browser often don't know their length; asking for
        // the far end makes the browser work it out.
        if (kind === 'file' && localVideo.duration === Infinity) {
          localVideo.currentTime = 1e101;
          localVideo.addEventListener('timeupdate', function fix() { localVideo.removeEventListener('timeupdate', fix); localVideo.currentTime = Math.max(0, t + localOffset); ok = true; }, { once: false });
          return;
        }
        ok = true;
        if (kind === 'file') localVideo.currentTime = Math.max(0, t + localOffset);
        localVideo.playbackRate = speed;
        if (kind === 'live') localVideo.play().catch(() => {});
      };
      localVideo.addEventListener('loadedmetadata', onMeta, { once: true });
      localVideo.onended = () => { if (view === 'footage' && kind === 'file') setPlaying(false); };
      return {
        kind,
        ready: () => ok,
        time: () => localVideo.currentTime,
        seek: (x) => { if (kind === 'file') localVideo.currentTime = Math.max(0, x); },
        play: () => localVideo.play().catch(() => {}),
        pause: () => localVideo.pause(),
        rate: (r) => { if (kind === 'file') localVideo.playbackRate = r; },
        destroy: () => {
          localVideo.pause();
          if (kind === 'live') src.getTracks().forEach((tr) => tr.stop());
          localVideo.srcObject = null;
          localVideo.removeAttribute('src');
          localVideo.load();
          localVideo.hidden = true;
        },
      };
    }

    async function startMirror() {
      let stream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60 }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' });
      } catch (err) {
        if (err && err.name !== 'NotAllowedError' && err.name !== 'AbortError') footErr(`Screen sharing didn’t start (${err.message}).`);
        return;
      }
      if (vid) { if (recorder) stopRecording(); vid.destroy(); }
      vid = videoSource('live', stream);
      // the browser's own "Stop sharing" button
      stream.getVideoTracks()[0].addEventListener('ended', () => { if (vid && vid.kind === 'live') stopVideo(); });
      buildFootage();
      resize();
    }
    function footErr(msg) { footMsg.hidden = false; footMsg.textContent = msg; setTimeout(() => { if (footMsg.textContent === msg) footMsg.hidden = true; }, 5000); }

    function startRecording() {
      if (!vid || vid.kind !== 'live' || typeof MediaRecorder === 'undefined') return;
      const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
      recChunks = [];
      try { recorder = new MediaRecorder(localVideo.srcObject, type ? { mimeType: type, videoBitsPerSecond: 8e6 } : undefined); } catch (err) { footErr(`Recording didn’t start (${err.message}).`); recorder = null; return; }
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
      recorder.onstop = () => {
        const blob = new Blob(recChunks, { type: recorder ? recorder.mimeType : type || 'video/webm' });
        recorder = null;
        recBtn.textContent = 'Record';
        recTime.textContent = '';
        if (!blob.size) return;
        openClip(blob, `rocket-league-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${/mp4/.test(blob.type) ? 'mp4' : 'webm'}`);
      };
      recorder.start(1000);
      recStart = performance.now();
      recBtn.textContent = '■ Stop & use clip';
      const tick = () => { if (!recorder) return; recTime.textContent = `Recording ${mmss((performance.now() - recStart) / 1000)}`; setTimeout(tick, 500); };
      tick();
    }
    function stopRecording() {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    }
    function openClip(blob, name) {
      if (vid) { vid.destroy(); vid = null; }
      if (clipUrl) URL.revokeObjectURL(clipUrl);
      clipUrl = URL.createObjectURL(blob);
      clipName = name;
      localOffset = 0;
      vid = videoSource('file', clipUrl);
      setPlaying(false);
      buildFootage();
      resize();
    }

    function buildFootage() {
      const live = vid && vid.kind === 'live';
      const clip = vid && vid.kind === 'file';
      const showYt = Boolean(footage) && (!vid || vid.kind === 'youtube');
      footEmpty.hidden = hasVideo();
      ytHolder.hidden = !showYt;
      liveBar.hidden = !(live && view === 'footage');
      clipBar.hidden = !(clip && view === 'footage');
      if (clip) clipBar.querySelector('.rl-clip-name').textContent = `Your clip (only on this computer) · ${clipName}`;
      // lining up: the saved video for its uploader, a clip for whoever has it
      syncBar.hidden = !(view === 'footage' && (clip || (showYt && editable)));
      syncBar.querySelector('.rl-remove-video').hidden = !(showYt && editable);
      if (live || clip) return;
      if (!footage) {
        const input = h('input', { class: 'rl-yt-input', type: 'url', placeholder: 'https://youtu.be/…', 'aria-label': 'YouTube link of this game' });
        const err = h('p', { class: 'small rl-err', role: 'alert' });
        const fileIn = h('input', { type: 'file', accept: 'video/*', hidden: true, onchange: () => { const f = fileIn.files[0]; if (f) openClip(f, f.name); } });
        footEmpty.replaceChildren(
          h('h3', {}, 'Watch the real gameplay'),
          h('p', { class: 'small' }, 'See this game exactly as it looks in Rocket League: the real cars, decals and goal explosions, with the same pause, slow-mo and drawing tools.'),
          canMirror ? h('div', { class: 'rl-mirror' },
            h('button', { class: 'btn', type: 'button', onclick: () => startMirror() }, 'Mirror Rocket League'),
            h('p', { class: 'small muted' }, 'Open this replay in Rocket League (Replays → your replay → Watch), then click and pick the Rocket League window. It shows here live; nothing is uploaded. Record to rewind and line it up.')) : null,
          h('div', { class: 'rl-row' },
            h('button', { class: 'btn ghost small', type: 'button', onclick: () => fileIn.click() }, 'Open a video file'), fileIn,
            h('span', { class: 'small muted' }, 'A recording of this game on your computer.')),
          editable ? h('h4', { class: 'rl-or' }, 'Or share a video with everyone who opens this replay') : null,
          editable
            ? h('form', { class: 'rl-row', onsubmit: (e) => {
              e.preventDefault();
              const id = youtubeId(input.value);
              if (!id) { err.textContent = 'That isn’t a YouTube link. Paste the video’s address, like https://youtu.be/…'; return; }
              setFootage({ youtube: id, offset: 0 }).catch(() => {});
            } }, input, h('button', { class: 'btn small', type: 'submit' }, 'Add YouTube video'))
            : h('p', { class: 'muted small' }, 'The uploader hasn’t added a gameplay video for this replay yet.'),
          err,
          editable ? h('details', { class: 'rl-howto' }, h('summary', {}, 'How do I record it for YouTube?'),
            h('ol', { class: 'small' },
              h('li', {}, 'In Rocket League, open ', h('strong', {}, 'Replays'), ' and play this replay (or record while you play).'),
              h('li', {}, 'Record it: here with Mirror → Record → Download clip, or on PC with Xbox Game Bar (', h('kbd', {}, 'Win+Alt+R'), '), NVIDIA ShadowPlay or OBS; on PlayStation, Xbox or Switch with the console’s capture button.'),
              h('li', {}, 'Upload it to YouTube. ', h('strong', {}, 'Unlisted'), ' is fine: only people with the link can see it.'),
              h('li', {}, 'Paste the link above, then line it up with a kickoff.'))) : null);
        return;
      }
      if ((vid && vid.kind === 'youtube') || view !== 'footage') return;
      const holder = h('div');
      ytHolder.replaceChildren(holder);
      let ok = false;
      let player = null;
      const source = {
        kind: 'youtube',
        ready: () => ok && player && player.getCurrentTime,
        time: () => player.getCurrentTime(),
        seek: (x) => player.seekTo(Math.max(0, x), true),
        play: () => player.playVideo(),
        pause: () => player.pauseVideo(),
        rate: (r) => player.setPlaybackRate(r),
        destroy: () => { try { player && player.destroy(); } catch { /* already gone */ } },
      };
      vid = source;
      loadYouTube().then(() => {
        if (vid !== source) return;
        player = new window.YT.Player(holder, {
          host: 'https://www.youtube-nocookie.com',
          videoId: footage.youtube,
          width: '100%', height: '100%',
          playerVars: { controls: 0, disablekb: 1, rel: 0, playsinline: 1, modestbranding: 1, iv_load_policy: 3, fs: 0, start: Math.max(0, Math.floor(t + footage.offset)) },
          events: {
            onReady: () => { ok = true; player.setPlaybackRate(speed); if (view === 'footage') { player.seekTo(Math.max(0, t + footage.offset), true); if (playing) player.playVideo(); else player.pauseVideo(); } },
            onStateChange: (e) => { if (e.data === window.YT.PlayerState.ENDED && view === 'footage') setPlaying(false); },
            onError: () => { footMsg.hidden = false; footMsg.textContent = 'This video can’t be played here. Check it’s public or unlisted, and that embedding is allowed.'; },
          },
        });
      }).catch((err2) => { ytHolder.replaceChildren(h('p', { class: 'rl-loading' }, err2.message)); });
    }

    // ----- one picture -----
    function draw({ snap = false } = {}) {
      if (!boxW) return;
      if (view === 'field') drawOverhead(fieldCanvas, false);
      if (view === '3d' && scene3d) {
        scene3d.render({
          ball: stateAt(t, 0),
          cars: players.map((p, i) => ({ s: stateAt(t, i + 1), team: p.team, name: opts.names ? p.name : '', isMe: i === meIdx })),
        }, cam, { snap });
      }
      if (!minimap.hidden) drawOverhead(minimap, true);
      // footage outside the replay
      if (view === 'footage' && seekable()) {
        const vt = vidReady() ? vid.time() : t + offsetNow();
        const off = vt - offsetNow();
        if (!footMsg.textContent.startsWith('This video')) {
          footMsg.hidden = off >= -0.05 && off <= duration + 0.05;
          footMsg.textContent = off < 0 ? 'The video is before the replay starts' : 'The video is past the end of the replay';
        }
      } else if (!footMsg.textContent.startsWith('This video')) footMsg.hidden = true;
      // ink
      const ctx = ink.getContext('2d');
      ctx.setTransform(ink.width / boxW, 0, 0, ink.width / boxW, 0, 0);
      ctx.clearRect(0, 0, boxW, boxH);
      const visible = showing();
      for (const n of visible) if (n.view === view && sameCam(n)) for (const s of n.shapes) drawShape(ctx, s, n.view);
      if (draft && draft.view === view) for (const s of draft.shapes) drawShape(ctx, s, view);
      if (drawing) drawShape(ctx, drawing, view);
      // text
      clockEl.textContent = clockText(clockAt(t));
      const n = visible[visible.length - 1];
      caption.hidden = !(n && n.text);
      const elsewhere = n && n.shapes.length && (n.view !== view || !sameCam(n));
      if (n && n.text) caption.replaceChildren(h('span', { class: 'rl-caption-time' }, `${clockText(clockAt(n.t))}${elsewhere ? ` · drawing is in ${VIEW_LABEL[n.view]}${n.view === '3d' ? `, ${camName(n.cam)}` : ''}` : ''}`), n.text);
      timeEl.textContent = `${mmss(t)} / ${mmss(duration)}`;
      if (document.activeElement !== scrub) scrub.value = String(Math.round(t * 100));
      const f = Math.min(frames - 1, Math.floor(t * rate));
      players.forEach((p, i) => {
        const v = data[f * W + 1 + (i + 1) * CH + BOOST];
        const txt = v === MISSING ? '–' : String(Math.round((v % 256) / 2.55));
        if (boostCells[i].textContent !== txt) boostCells[i].textContent = txt;
      });
    }

    // ----- switching views -----
    function setView(v) {
      if (v === view) return;
      if (draft) commitDraft();
      const wasPlaying = playing;
      if (view === 'footage' && vidReady()) vid.pause();
      view = v;
      tabs.forEach((b, i) => { const on = VIEWS[i][0] === v; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
      fieldCanvas.hidden = v !== 'field';
      threeBox.hidden = v !== '3d';
      footBox.hidden = v !== 'footage';
      camBar.hidden = v !== '3d';
      flipBtn.hidden = v !== 'field';
      if (v === '3d') load3d();
      if (v === 'footage') {
        buildFootage();
        if (vidReady()) { vid.rate(speed); if (seekable()) vid.seek(t + offsetNow()); if (wasPlaying || vid.kind === 'live') vid.play(); }
      }
      buildFootage();
      updateDraftUi();
      resize();
    }

    // ----- playback -----
    let last = 0;
    let raf = 0;
    const footageDriving = () => view === 'footage' && vidReady() && seekable();
    function frame(now) {
      raf = 0;
      if (!root.isConnected) return destroy();
      if (!playing || gameDriving()) return; // the game's own clock drives the site
      let next;
      if (footageDriving()) next = vid.time() - offsetNow();
      else next = t + Math.min(0.1, (now - last) / 1000) * speed;
      last = now;
      if (opts.stopAtNotes) {
        const hit = notes.find((n) => n.pause !== false && n.t > t + 1e-6 && n.t <= next);
        if (hit) { setPlaying(false); seek(hit.t); showNote(hit); return; }
      }
      t = Math.max(0, Math.min(duration, next));
      if (t >= duration && !footageDriving()) setPlaying(false);
      draw();
      if (playing) raf = requestAnimationFrame(frame);
    }
    function setPlaying(on) {
      if (on && draft) commitDraft();
      if (gameDriving()) {
        lastGameCmd = performance.now();
        game.send('SetMatchPaused', { bPaused: !on });
        playing = on;
        playBtn.replaceChildren(icon(on ? 'M8 5v14M16 5v14' : 'M7 5l12 7-12 7Z'));
        playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
        return;
      }
      if (on && t >= duration - 0.01) seek(0);
      playing = on;
      playBtn.replaceChildren(icon(on ? 'M8 5v14M16 5v14' : 'M7 5l12 7-12 7Z'));
      playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
      // live mirror: pause freezes the picture so it can be drawn on
      if (view === 'footage' && vidReady() && (footageDriving() || vid.kind === 'live')) {
        if (on) vid.play(); else vid.pause();
      }
      if (on && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
    }
    function setSpeed(s) {
      speed = s;
      if (gameDriving()) game.send('SetGameSpeed', { Speed: s });
      speedBtns.forEach((b, i) => b.classList.toggle('on', SPEEDS[i] === s));
      if (vidReady()) vid.rate(s);
    }
    // Jumps go to the game at most ~8 times a second (dragging the timeline), plus the last one.
    let seekTimer = 0;
    let seekSent = 0;
    function seekGame() {
      lastGameCmd = performance.now();
      const fire = () => { seekTimer = 0; seekSent = performance.now(); lastGameCmd = seekSent; if (gameDriving()) game.send('SeekReplay', { TimeSeconds: Math.max(0, t + (game.offset || 0)) }); };
      clearTimeout(seekTimer);
      const wait = 120 - (performance.now() - seekSent);
      if (wait <= 0) fire(); else seekTimer = setTimeout(fire, wait);
    }
    function seek(to, { snap = true } = {}) {
      if (draft && Math.abs(to - draft.t) > 0.05) commitDraft();
      t = Math.max(0, Math.min(duration, to));
      if (gameDriving()) seekGame();
      if (footageDriving()) vid.seek(t + offsetNow());
      draw({ snap });
    }
    // Shows a note the way it was made: its view, and its camera in 3D.
    function showNote(n) {
      if (n.view === 'footage' && !hasVideo()) return;
      if (n.view !== view) setView(n.view);
      if (n.view === '3d' && n.cam) { cam = { ...cam, ...n.cam }; updateCamUi(); }
      draw({ snap: true });
    }

    // ----- notes and drawing -----
    function ensureDraft() {
      draft ||= { t, view, cam: view === '3d' ? { ...cam } : null, text: draftText.value, shapes: [] };
      updateDraftUi();
      return draft;
    }
    function updateDraftUi() {
      if (!editable) return;
      const where = VIEW_LABEL[draft ? draft.view : view];
      draftLabel.textContent = draft
        ? `${editingId ? 'Editing the note' : 'New note'} at ${clockText(clockAt(draft.t))} (${mmss(draft.t)} in) · ${VIEW_LABEL[draft.view]}`
        : `Note at ${clockText(clockAt(t))} on ${where}: draw or type to start one.`;
      pinBtn.disabled = undoBtn.disabled = discardBtn.disabled = !draft;
      const noFootage = view === 'footage' && !hasVideo();
      toolBtns.forEach((b) => { b.disabled = noFootage; });
      if (noFootage && tool) setTool(null);
    }
    function commitDraft() {
      if (!draft) return;
      const text = draftText.value.trim();
      if (text || draft.shapes.length) {
        notes = notes.filter((n) => n.id !== editingId);
        const note = { id: editingId || noteId(), t: Math.round(draft.t * 100) / 100, text, shapes: draft.shapes, pause: true, view: draft.view };
        if (draft.view === '3d') note.cam = { mode: draft.cam.mode, follow: draft.cam.follow, ...(draft.cam.mode === 'free' ? { orbit: draft.cam.orbit.map((v) => Math.round(v * 100) / 100) } : {}) };
        notes.push(note);
        notes.sort((a, b) => a.t - b.t);
        changed();
      }
      draft = null;
      editingId = null;
      draftText.value = '';
      updateDraftUi();
      draw();
    }
    function undo() {
      if (draft && draft.shapes.length) { draft.shapes.pop(); draw(); }
    }
    function changed() {
      drawNotesList();
      drawMarks();
      if (onNotesChange) onNotesChange(notes);
    }
    function drawNotesList() {
      notesList.replaceChildren(...(notes.length ? notes.map((n) => h('li', {},
        h('button', { class: 'rl-note-time', type: 'button', title: 'Go to this moment', onclick: () => { setPlaying(false); seek(n.t); showNote(n); } }, clockText(clockAt(n.t))),
        h('span', { class: 'rl-note-body' }, h('span', { class: 'rl-note-view' }, VIEW_LABEL[n.view]), ' ', n.text || h('em', { class: 'muted' }, `${n.shapes.length} drawing${n.shapes.length === 1 ? '' : 's'}`)),
        editable ? h('span', { class: 'rl-note-actions' },
          h('button', { class: 'linkish small', type: 'button', onclick: () => {
            commitDraft();
            setPlaying(false);
            seek(n.t);
            showNote(n);
            editingId = n.id;
            draft = { t: n.t, view: n.view, cam: n.cam ? { ...cam, ...n.cam } : null, text: n.text, shapes: n.shapes.map(copyShape) };
            draftText.value = n.text;
            updateDraftUi();
            draw();
            draftText.focus();
          } }, 'Edit'),
          h('button', { class: 'linkish small', type: 'button', onclick: () => { notes = notes.filter((x) => x !== n); changed(); draw(); } }, 'Delete')) : null))
      : [h('li', { class: 'muted small rl-empty' }, editable ? 'No notes yet. Pause and draw on any view to add one.' : 'No notes on this replay.')]));
    }
    function drawMarks() {
      const pct = (s) => `${(100 * Math.max(0, Math.min(duration, s))) / duration}%`;
      marks.replaceChildren(
        ...goals.map((g) => h('span', { class: 'rl-mark goal', style: `left:${pct(g.t)};background:${TEAM[g.team]}`, title: `Goal: ${g.player}` })),
        ...notes.map((n) => h('span', { class: 'rl-mark note', style: `left:${pct(n.t)}`, title: n.text || 'Drawing' })));
    }
    function setTool(id) {
      tool = id;
      toolBtns.forEach((b, i) => { b.classList.toggle('on', TOOLS[i][0] === id); b.setAttribute('aria-pressed', String(TOOLS[i][0] === id)); });
      ink.classList.toggle('drawing', Boolean(id));
      if (id) setPlaying(false);
      updateDraftUi();
    }

    // Pointer on the picture: draw with a tool; otherwise drag turns the free 3D
    // camera, and a click plays/pauses.
    let press = null;
    const inkPos = (e) => { const r = ink.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    ink.addEventListener('pointerdown', (e) => {
      try { ink.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      const [sx, sy] = inkPos(e);
      if (editable && tool) {
        e.preventDefault();
        setPlaying(false);
        if (draft && (Math.abs(draft.t - t) > 0.05 || draft.view !== view)) commitDraft();
        ensureDraft();
        const p = fromInk(sx, sy);
        drawing = { type: tool, color, points: [p, p] };
        draw();
        return;
      }
      press = { x: sx, y: sy, moved: false, orbit: [...cam.orbit] };
    });
    ink.addEventListener('pointermove', (e) => {
      const [sx, sy] = inkPos(e);
      if (drawing) {
        const p = fromInk(sx, sy);
        if (drawing.type === 'pen') {
          const lastP = drawing.points[drawing.points.length - 1];
          const minStep = view === 'field' ? 40 : 25;
          if (Math.hypot(p[0] - lastP[0], p[1] - lastP[1]) > minStep && drawing.points.length < 300) drawing.points.push(p);
        } else drawing.points[1] = p;
        draw();
        return;
      }
      if (!press) return;
      if (Math.hypot(sx - press.x, sy - press.y) > 4) press.moved = true;
      if (press.moved && view === '3d' && cam.mode === 'free') {
        cam = { ...cam, orbit: [press.orbit[0] + (sx - press.x) * 0.3, Math.max(5, Math.min(85, press.orbit[1] + (sy - press.y) * 0.25)), press.orbit[2]] };
        if (draft && draft.view === '3d') draft.cam = { ...cam };
        draw();
      }
    });
    const endPointer = () => {
      if (drawing) {
        const a = drawing.points[0];
        const b = drawing.points[drawing.points.length - 1];
        const min = view === 'field' ? 80 : 60;
        const long = drawing.type === 'pen' ? drawing.points.length > 2 : Math.hypot(b[0] - a[0], b[1] - a[1]) > min;
        if (long && draft.shapes.length < 40) draft.shapes.push(drawing);
        drawing = null;
        draw();
        return;
      }
      if (press && !press.moved && !(view === 'footage' && !hasVideo())) setPlaying(!playing);
      press = null;
    };
    ink.addEventListener('pointerup', endPointer);
    ink.addEventListener('pointercancel', () => { drawing = null; press = null; draw(); });
    ink.addEventListener('wheel', (e) => {
      if (view !== '3d' || cam.mode !== 'free') return;
      e.preventDefault();
      cam = { ...cam, orbit: [cam.orbit[0], cam.orbit[1], Math.max(450, Math.min(16000, cam.orbit[2] * (e.deltaY > 0 ? 1.1 : 0.9)))] };
      draw();
    }, { passive: false });

    function onKey(e) {
      if (!root.isConnected) return destroy();
      if (e.target.closest && e.target.closest('input, textarea, select')) return;
      const k = e.key;
      if (k === ' ') { e.preventDefault(); setPlaying(!playing); } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        seek(t + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / rate));
      } else if (k === 'j' || k === 'J') seek(t - 5);
      else if (k === 'l' || k === 'L') seek(t + 5);
      else if (k === '1' || k === '2' || k === '3') setView(VIEWS[Number(k) - 1][0]);
      else if (k === 'Escape') setTool(null);
      else if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { if (draft) { e.preventDefault(); undo(); } }
    }
    const ro = new ResizeObserver(() => resize());
    function destroy() {
      playing = false;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      ro.disconnect();
      if (scene3d) scene3d.dispose();
      if (game) game.close('off');
      if (recorder) stopRecording();
      if (vid) vid.destroy();
      if (clipUrl) URL.revokeObjectURL(clipUrl);
    }
    document.addEventListener('keydown', onKey);
    ro.observe(field);

    tabs[0].classList.add('on');
    tabs[0].setAttribute('aria-selected', 'true');
    camBar.hidden = true;
    updateCamUi();
    setPlaying(false);
    drawNotesList();
    drawMarks();
    updateDraftUi();
    resize();
    return {
      notes: () => (commitDraft(), notes),
      setMe(i) {
        meIdx = i;
        if (i != null && players[i]) { flip = players[i].team === 1; cam = { ...cam, follow: i }; updateCamUi(); }
        draw({ snap: true });
      },
    };
  }

  return { listView, replayView, readFile, packTrack, unpackTrack, youtubeId, gameGate, gameGateStart, gameAllows, clockTicks };
})();
