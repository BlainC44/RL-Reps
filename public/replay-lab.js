// Replay lab: open a Rocket League .replay file, watch it as a top-down field,
// pause, step, slow down, and pin drawings and notes to moments in the game.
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
  const CH = 5; // x, y, z, yaw × 10000, boost (+256 while boosting)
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
      meta: { map: r.meta.map, date: r.meta.date, matchType: r.meta.matchType, recordedBy: r.meta.recordedBy, teamSize: r.meta.teamSize, score: r.meta.score },
      players: r.players.map((p) => ({ name: p.name, team: p.team === 1 ? 1 : 0, platform: p.platform || '', score: p.score || 0, goals: p.goals || 0, assists: p.assists || 0, saves: p.saves || 0, shots: p.shots || 0, bot: Boolean(p.bot) })),
      goals: r.goals.filter((g) => g.t >= 0),
      rate: r.rate, frames: r.frames, duration: r.frames / r.rate, data, W,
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
        h('p', { class: 'lead' }, 'Open a Rocket League replay and watch it from above: the ball, every car and their boost. Pause on the moment it went wrong, slow it down, and draw what you should have done. Save it to share with a coach or teammate.'),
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
      const W = 1 + (saved.players.length + 1) * CH;
      replay = { ...saved, W, data: await unpackTrack(saved.track, saved.frames, W), duration: saved.frames / saved.rate };
      delete replay.track;
    }
    const editable = !saved || saved.mine;
    setPage(saved ? `${replay.title} (replay)` : 'New replay', 'A Rocket League replay broken down in the RL Reps Replay lab.');

    const titleInput = h('input', { class: 'rl-title-input', value: replay.title, maxlength: '80', 'aria-label': 'Replay title' });
    const saveStatus = h('span', { class: 'muted small', role: 'status' });
    let viewer;

    // Who's who: the uploader can say which player they are (ring + their side on the left).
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
          rate: replay.rate, frames: replay.frames, me: replay.me ?? null, track,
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
    viewer = mountViewer(stage, replay, { editable, notes: saved ? saved.notes : replay.notes, onNotesChange });
  }

  // ---------- the viewer ----------
  function mountViewer(root, replay, { editable, notes: startNotes = [], onNotesChange }) {
    const { data, W, rate, frames, players, goals } = replay;
    const duration = frames / rate;
    let notes = startNotes.map((n) => ({ ...n, shapes: n.shapes.map((s) => ({ ...s, points: s.points.map((p) => [...p]) })) }));
    let t = 0;
    let playing = false;
    let speed = 1;
    let flip = replay.me != null && players[replay.me] && players[replay.me].team === 1;
    let meIdx = replay.me ?? null;
    let opts = { trails: true, names: true, stopAtNotes: true };
    let tool = null;
    let color = COLORS[0];
    let draft = null; // { t, text, shapes }
    let drawing = null; // the shape being drawn
    let editingId = null;

    // ----- sampling -----
    const at = (f, e, c) => data[f * W + 1 + e * CH + c];
    function stateAt(time, e) {
      const ft = Math.max(0, Math.min(frames - 1, time * rate));
      const f0 = Math.floor(ft);
      const f1 = Math.min(frames - 1, f0 + 1);
      const a = ft - f0;
      const has0 = at(f0, e, 0) !== MISSING;
      const has1 = at(f1, e, 0) !== MISSING;
      if (!has0 && !has1) return null;
      const f = !has0 ? f1 : f0;
      const s = { x: at(f, e, 0), y: at(f, e, 1), z: at(f, e, 2), yaw: at(f, e, 3) / 10000, boost: at(f, e, 4) };
      if (!has0 || !has1 || f0 === f1) return (!has0 && a < 0.5) ? null : s;
      const x1 = at(f1, e, 0);
      const y1 = at(f1, e, 1);
      if (Math.hypot(x1 - s.x, y1 - s.y) > 1500) return a < 0.5 ? s : { x: x1, y: y1, z: at(f1, e, 2), yaw: at(f1, e, 3) / 10000, boost: at(f1, e, 4) };
      let dyaw = at(f1, e, 3) / 10000 - s.yaw;
      if (dyaw > Math.PI) dyaw -= 2 * Math.PI;
      if (dyaw < -Math.PI) dyaw += 2 * Math.PI;
      return { x: s.x + (x1 - s.x) * a, y: s.y + (y1 - s.y) * a, z: s.z + (at(f1, e, 2) - s.z) * a, yaw: s.yaw + dyaw * a, boost: a < 0.5 ? s.boost : at(f1, e, 4) };
    }
    const clockAt = (time) => data[Math.max(0, Math.min(frames - 1, Math.floor(time * rate))) * W];

    // ----- DOM -----
    const canvas = h('canvas', { class: 'rl-canvas', 'aria-label': 'Top-down view of the replay' });
    const caption = h('div', { class: 'rl-caption', hidden: true });
    const clockEl = h('div', { class: 'rl-clock' });
    const field = h('div', { class: 'rl-field' }, canvas, clockEl, caption);
    const playBtn = h('button', { class: 'rl-play', type: 'button', 'aria-label': 'Play', title: 'Play / pause (Space)', onclick: () => setPlaying(!playing) });
    const scrub = h('input', { class: 'rl-scrub', type: 'range', min: '0', max: String(Math.round(duration * 100)), step: '1', value: '0', 'aria-label': 'Time in the replay',
      oninput: () => seek(Number(scrub.value) / 100) });
    const marks = h('div', { class: 'rl-marks', 'aria-hidden': 'true' });
    const timeEl = h('span', { class: 'rl-time' });
    const stepBtn = (label, title, d, dt) => h('button', { class: 'rl-btn', type: 'button', title, 'aria-label': title, onclick: () => { setPlaying(false); seek(t + dt); } }, icon(d), label ? h('span', {}, label) : null);
    const speedBtns = SPEEDS.map((s) => h('button', { class: `rl-chip${s === 1 ? ' on' : ''}`, type: 'button', onclick: () => { speed = s; speedBtns.forEach((b, i) => b.classList.toggle('on', SPEEDS[i] === s)); } }, `${s}×`));
    const toggle = (key, label) => h('label', { class: 'rl-toggle' }, h('input', { type: 'checkbox', checked: opts[key], onchange: (e) => { opts[key] = e.target.checked; draw(); } }), label);
    const flipBtn = h('button', { class: 'rl-chip', type: 'button', title: 'Swap which goal is on the left', onclick: () => { flip = !flip; draw(); } }, '⇄ Flip sides');
    const controls = h('div', { class: 'rl-controls' },
      h('div', { class: 'rl-timeline' }, marks, scrub),
      h('div', { class: 'rl-row' },
        stepBtn('5s', 'Back 5 seconds (J)', 'M11 17 6 12l5-5M18 17l-5-5 5-5', -5),
        stepBtn('', 'Back one step (←)', 'M15 18l-6-6 6-6', -1 / rate),
        playBtn,
        stepBtn('', 'Forward one step (→)', 'M9 18l6-6-6-6', 1 / rate),
        stepBtn('5s', 'Forward 5 seconds (L)', 'M13 17l5-5-5-5M6 17l5-5-5-5', 5),
        timeEl,
        h('span', { class: 'rl-speeds', role: 'group', 'aria-label': 'Speed' }, speedBtns)),
      h('div', { class: 'rl-row rl-options' }, toggle('trails', 'Trails'), toggle('names', 'Names'), toggle('stopAtNotes', 'Stop at notes'), flipBtn));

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
      h('p', { class: 'muted small' }, 'Pause, pick a tool and draw on the field. Write what you were thinking, then pin it to this moment.'),
      h('div', { class: 'rl-tools' }, toolBtns),
      h('div', { class: 'rl-swatches' }, colorBtns),
      draftLabel, draftText,
      h('div', { class: 'rl-row' }, pinBtn, undoBtn, discardBtn)) : null;

    root.replaceChildren(
      h('div', { class: 'rl-layout' },
        h('div', { class: 'rl-main' }, field, controls),
        h('aside', { class: 'rl-side' },
          toolsPanel,
          h('section', { class: 'rl-panel' }, h('h2', {}, 'Notes'), notesList),
          h('section', { class: 'rl-panel' }, h('h2', {}, 'Goals'), goalList),
          h('section', { class: 'rl-panel rl-board-wrap' }, h('h2', {}, 'Scoreboard'), board))),
      h('p', { class: 'muted small rl-keys' }, 'Keys: Space play/pause · ← → step · Shift+← → 1 second · J / L 5 seconds · Esc stop drawing'),
    );

    // ----- coordinates -----
    let cssW = 0;
    let cssH = 0;
    let scale = 1;
    function resize() {
      const w = field.clientWidth;
      if (!w) return;
      cssW = w;
      cssH = Math.round((w * VIEW.h) / VIEW.w);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.height = `${cssH}px`;
      scale = cssW / VIEW.w;
      draw();
    }
    const sgn = () => (flip ? -1 : 1);
    const toScreen = (x, y) => [(sgn() * y + VIEW.w / 2) * scale, (-sgn() * x + VIEW.h / 2) * scale];
    const toField = (sx, sy) => [-sgn() * (sy / scale - VIEW.h / 2), sgn() * (sx / scale - VIEW.w / 2)];

    // ----- drawing -----
    function fieldPath(ctx) {
      const { x: X, y: Y, corner: C, goalW: G, goalD: D } = F;
      const pts = [[-X, -Y + C], [-X + C, -Y], [-G, -Y], [-G, -Y - D], [G, -Y - D], [G, -Y], [X - C, -Y], [X, -Y + C], [X, Y - C], [X - C, Y], [G, Y], [G, Y + D], [-G, Y + D], [-G, Y], [-X + C, Y], [-X, Y - C]];
      ctx.beginPath();
      pts.forEach(([x, y], i) => { const [sx, sy] = toScreen(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
      ctx.closePath();
    }

    function drawField(ctx) {
      ctx.fillStyle = '#0f1a14';
      ctx.fillRect(0, 0, cssW, cssH);
      fieldPath(ctx);
      const [ax] = toScreen(0, -F.y);
      const [bx] = toScreen(0, F.y);
      const grad = ctx.createLinearGradient(ax, 0, bx, 0);
      grad.addColorStop(0, '#16324a');
      grad.addColorStop(0.5, '#1b3a26');
      grad.addColorStop(1, '#4a2c16');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
      // goals
      for (const [team, ys] of [[0, -1], [1, 1]]) {
        const [x1, y1] = toScreen(-F.goalW, ys * F.y);
        const [x2, y2] = toScreen(F.goalW, ys * (F.y + F.goalD));
        ctx.fillStyle = team ? 'rgba(255,138,42,.35)' : 'rgba(77,163,255,.35)';
        ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      }
      ctx.strokeStyle = 'rgba(255,255,255,.3)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let [sx, sy] = toScreen(-F.x, 0);
      ctx.moveTo(sx, sy);
      [sx, sy] = toScreen(F.x, 0);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      const [cx, cy] = toScreen(0, 0);
      ctx.beginPath();
      ctx.arc(cx, cy, 1000 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,210,63,.55)';
      for (const [x, y] of SMALL_PADS) { const [px, py] = toScreen(x, y); ctx.beginPath(); ctx.arc(px, py, Math.max(1.5, 70 * scale), 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = 'rgba(255,210,63,.85)';
      for (const [x, y] of BIG_PADS) { const [px, py] = toScreen(x, y); ctx.beginPath(); ctx.arc(px, py, Math.max(3, 150 * scale), 0, Math.PI * 2); ctx.fill(); }
    }

    function drawTrail(ctx, e, col, secs) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      let prev = null;
      const f1 = Math.floor(t * rate);
      for (let f = Math.max(0, f1 - Math.round(secs * rate)); f <= f1; f++) {
        if (at(f, e, 0) === MISSING) { started = false; continue; }
        const [sx, sy] = toScreen(at(f, e, 0), at(f, e, 1));
        if (started && prev && Math.hypot(sx - prev[0], sy - prev[1]) < 120 * scale * 10) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
        started = true;
        prev = [sx, sy];
      }
      const now = stateAt(t, e);
      if (now && started) { const [sx, sy] = toScreen(now.x, now.y); ctx.lineTo(sx, sy); }
      ctx.stroke();
    }

    function drawCar(ctx, s, team, name, isMe) {
      const [sx, sy] = toScreen(s.x, s.y);
      const L = Math.max(14, 250 * scale);
      const Wd = Math.max(9, 160 * scale);
      // heading on screen: field direction (cos yaw, sin yaw) in (x, y)
      const [hx, hy] = toScreen(s.x + Math.cos(s.yaw) * 100, s.y + Math.sin(s.yaw) * 100);
      const ang = Math.atan2(hy - sy, hx - sx);
      const air = s.z > 60;
      ctx.save();
      ctx.translate(sx, sy);
      if (isMe) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(0, 0, L * 0.85, 0, Math.PI * 2); ctx.stroke(); }
      ctx.rotate(ang);
      if (s.boost >= 256) { // boosting: flame out the back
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
      const boost = Math.round((s.boost % 256) / 2.55);
      // boost bar under the car
      const bw = L * 1.1;
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.fillRect(sx - bw / 2, sy + L * 0.62, bw, 4);
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(sx - bw / 2, sy + L * 0.62, (bw * boost) / 100, 4);
      if (opts.names || isMe) {
        ctx.font = `600 ${Math.max(10, Math.min(13, cssW / 75))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,.75)';
        const label = air ? `${name} ↑${Math.round(s.z)}` : name;
        ctx.strokeText(label, sx, sy - L * 0.7);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, sx, sy - L * 0.7);
      }
    }

    function drawBall(ctx, s) {
      const [sx, sy] = toScreen(s.x, s.y);
      const r = Math.max(6, 150 * scale);
      const lift = Math.min(1, Math.max(0, (s.z - 93) / 1900));
      ctx.fillStyle = 'rgba(0,0,0,.45)';
      ctx.beginPath(); ctx.ellipse(sx, sy, r * 0.9, r * 0.9, 0, 0, Math.PI * 2); ctx.fill();
      const rr = r * (1 + lift * 0.7);
      ctx.fillStyle = '#f4f4f4';
      ctx.strokeStyle = '#111';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(sx, sy, rr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (s.z > 250) {
        ctx.font = `600 ${Math.max(10, Math.min(12, cssW / 80))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,.75)';
        ctx.strokeText(`↑${Math.round(s.z)}`, sx, sy - rr - 4);
        ctx.fillStyle = '#fff';
        ctx.fillText(`↑${Math.round(s.z)}`, sx, sy - rr - 4);
      }
    }

    function drawShape(ctx, s) {
      const pts = s.points.map(([x, y]) => toScreen(x, y));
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

    // Notes on screen now: from their moment until NOTE_HOLD seconds later.
    const showing = () => notes.filter((n) => t >= n.t - 0.02 && t <= n.t + NOTE_HOLD && n.id !== editingId);

    function draw() {
      if (!cssW) return;
      const ctx = canvas.getContext('2d');
      const dpr = canvas.width / cssW;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawField(ctx);
      if (opts.trails) {
        drawTrail(ctx, 0, 'rgba(255,255,255,.45)', 2);
        if (meIdx != null) drawTrail(ctx, meIdx + 1, `${TEAM[players[meIdx].team]}aa`, 3);
      }
      const ball = stateAt(t, 0);
      // cars low to high, ball where it fits by height
      const items = players.map((p, i) => ({ p, i, s: stateAt(t, i + 1) })).filter((c) => c.s).sort((a, b) => a.s.z - b.s.z);
      let ballDrawn = false;
      for (const c of items) {
        if (ball && !ballDrawn && ball.z < c.s.z) { drawBall(ctx, ball); ballDrawn = true; }
        drawCar(ctx, c.s, c.p.team, c.p.name, c.i === meIdx);
      }
      if (ball && !ballDrawn) drawBall(ctx, ball);
      const visible = showing();
      for (const n of visible) for (const s of n.shapes) drawShape(ctx, s);
      if (draft) for (const s of draft.shapes) drawShape(ctx, s);
      if (drawing) drawShape(ctx, drawing);
      // text
      const c = clockAt(t);
      clockEl.textContent = clockText(c);
      const n = visible[visible.length - 1];
      caption.hidden = !(n && n.text);
      if (n && n.text) caption.replaceChildren(h('span', { class: 'rl-caption-time' }, clockText(clockAt(n.t))), n.text);
      timeEl.textContent = `${mmss(t)} / ${mmss(duration)}`;
      if (document.activeElement !== scrub) scrub.value = String(Math.round(t * 100));
      const f = Math.floor(t * rate);
      players.forEach((p, i) => {
        const v = data[Math.min(frames - 1, f) * W + 1 + (i + 1) * CH + 4];
        const txt = v === MISSING ? '–' : String(Math.round((v % 256) / 2.55));
        if (boostCells[i].textContent !== txt) boostCells[i].textContent = txt;
      });
    }

    // ----- playback -----
    let last = 0;
    let raf = 0;
    function frame(now) {
      raf = 0;
      if (!root.isConnected) return destroy();
      if (!playing) return;
      const dt = Math.min(0.1, (now - last) / 1000) * speed;
      last = now;
      const next = t + dt;
      if (opts.stopAtNotes) {
        const hit = notes.find((n) => n.pause !== false && n.t > t + 1e-6 && n.t <= next);
        if (hit) { t = hit.t; setPlaying(false); draw(); return; }
      }
      t = Math.min(duration, next);
      if (t >= duration) setPlaying(false);
      draw();
      if (playing) raf = requestAnimationFrame(frame);
    }
    function setPlaying(on) {
      if (on && draft) commitDraft();
      if (on && t >= duration - 0.01) t = 0;
      playing = on;
      playBtn.replaceChildren(icon(on ? 'M8 5v14M16 5v14' : 'M7 5l12 7-12 7Z'));
      playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
      if (on && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
    }
    function seek(to) {
      if (draft && Math.abs(to - draft.t) > 0.05) commitDraft();
      t = Math.max(0, Math.min(duration, to));
      draw();
    }

    // ----- notes and drawing -----
    function ensureDraft() {
      draft ||= { t, text: draftText.value, shapes: [] };
      updateDraftUi();
      return draft;
    }
    function updateDraftUi() {
      if (!editable) return;
      draftLabel.textContent = draft ? `${editingId ? 'Editing the note' : 'New note'} at ${clockText(clockAt(draft.t))} (${mmss(draft.t)} in)` : `Note at ${clockText(clockAt(t))}: draw or type to start one.`;
      pinBtn.disabled = undoBtn.disabled = discardBtn.disabled = !draft;
    }
    function commitDraft() {
      if (!draft) return;
      const text = draftText.value.trim();
      if (text || draft.shapes.length) {
        notes = notes.filter((n) => n.id !== editingId);
        notes.push({ id: editingId || noteId(), t: Math.round(draft.t * 100) / 100, text, shapes: draft.shapes, pause: true });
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
        h('button', { class: 'rl-note-time', type: 'button', title: 'Go to this moment', onclick: () => { setPlaying(false); seek(n.t); } }, clockText(clockAt(n.t))),
        h('span', { class: 'rl-note-body' }, n.text || h('em', { class: 'muted' }, `${n.shapes.length} drawing${n.shapes.length === 1 ? '' : 's'}`)),
        editable ? h('span', { class: 'rl-note-actions' },
          h('button', { class: 'linkish small', type: 'button', onclick: () => {
            commitDraft();
            setPlaying(false);
            t = n.t;
            editingId = n.id;
            draft = { t: n.t, text: n.text, shapes: n.shapes.map((s) => ({ ...s, points: s.points.map((p) => [...p]) })) };
            draftText.value = n.text;
            updateDraftUi();
            draw();
            draftText.focus();
          } }, 'Edit'),
          h('button', { class: 'linkish small', type: 'button', onclick: () => { notes = notes.filter((x) => x !== n); changed(); draw(); } }, 'Delete')) : null))
      : [h('li', { class: 'muted small rl-empty' }, editable ? 'No notes yet. Pause and draw on the field to add one.' : 'No notes on this replay.')]));
    }
    function drawMarks() {
      const pct = (s) => `${(100 * s) / duration}%`;
      marks.replaceChildren(
        ...goals.map((g) => h('span', { class: 'rl-mark goal', style: `left:${pct(g.t)};background:${TEAM[g.team]}`, title: `Goal: ${g.player}` })),
        ...notes.map((n) => h('span', { class: 'rl-mark note', style: `left:${pct(n.t)}`, title: n.text || 'Drawing' })));
    }
    function setTool(id) {
      tool = id;
      toolBtns.forEach((b, i) => { b.classList.toggle('on', TOOLS[i][0] === id); b.setAttribute('aria-pressed', String(TOOLS[i][0] === id)); });
      canvas.classList.toggle('drawing', Boolean(id));
      if (id) setPlaying(false);
      updateDraftUi();
    }

    function pointerPos(e) {
      const r = canvas.getBoundingClientRect();
      return toField(e.clientX - r.left, e.clientY - r.top).map(Math.round);
    }
    canvas.addEventListener('pointerdown', (e) => {
      if (!editable || !tool) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      setPlaying(false);
      if (draft && Math.abs(draft.t - t) > 0.05) commitDraft();
      ensureDraft();
      const p = pointerPos(e);
      drawing = { type: tool, color, points: [p, p] };
      draw();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pointerPos(e);
      if (drawing.type === 'pen') {
        const lastP = drawing.points[drawing.points.length - 1];
        if (Math.hypot(p[0] - lastP[0], p[1] - lastP[1]) > 40 && drawing.points.length < 300) drawing.points.push(p);
      } else {
        drawing.points[1] = p;
      }
      draw();
    });
    const endDraw = () => {
      if (!drawing) return;
      const [a, b] = [drawing.points[0], drawing.points[drawing.points.length - 1]];
      const long = drawing.type === 'pen' ? drawing.points.length > 2 : Math.hypot(b[0] - a[0], b[1] - a[1]) > 80;
      if (long && draft.shapes.length < 40) draft.shapes.push(drawing);
      drawing = null;
      draw();
    };
    canvas.addEventListener('pointerup', endDraw);
    canvas.addEventListener('pointercancel', endDraw);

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
      else if (k === 'Escape') setTool(null);
      else if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { if (draft) { e.preventDefault(); undo(); } }
    }
    const ro = new ResizeObserver(resize);
    function destroy() {
      playing = false;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      ro.disconnect();
    }
    document.addEventListener('keydown', onKey);
    ro.observe(field);

    setPlaying(false);
    drawNotesList();
    drawMarks();
    updateDraftUi();
    resize();
    return {
      notes: () => (commitDraft(), notes),
      setMe(i) {
        meIdx = i;
        if (i != null && players[i]) flip = players[i].team === 1;
        draw();
      },
    };
  }

  return { listView, replayView, readFile, packTrack, unpackTrack };
})();
