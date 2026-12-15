#!/usr/bin/env node
// Generates the illustrations for the sample courses: looping animated SVG
// "clips" and step-by-step picture strips. Run with `npm run media`.
//
// Each move is described once as a timeline (where the car and ball are at
// each moment). From that one timeline we render:
//   <name>-clip.svg   an animated loop with the current step highlighted
//   <name>-steps.svg  a comic strip of the key positions, numbered
//
// These are simplified illustrations, not exact game physics.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'courses');

// ---------- palette ----------
const C = {
  bg: '#11141b',
  turf: '#17251c',
  turfLine: '#2f6b3f',
  text: '#e9ecf2',
  muted: '#8a93a6',
  accent: '#ff7a1a',
  car: '#3b82f6',
  carDark: '#1d4ed8',
  glass: '#bfe3ff',
  ball: '#e5e7eb',
  ballLine: '#9ca3af',
  ghost: '#94a3b8',
  good: '#3ccf8e',
};
const FONT = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif";

// ---------- math helpers ----------
const r2 = (n) => Math.round(n * 100) / 100;
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const EASE = {
  lin: (u) => u,
  in: (u) => u * u, // speeding up (falling)
  out: (u) => 1 - (1 - u) * (1 - u), // slowing down (rising)
  io: (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u)),
};

// keys: [[time, {x, y, a, sx, sy}, ease], ...]; missing props carry forward.
function track(keys) {
  let prev = { x: 0, y: 0, a: 0, sx: 1, sy: 1 };
  const full = keys.map(([t, s, e]) => {
    prev = { ...prev, ...s };
    return { t, s: prev, e: EASE[e || 'lin'] };
  });
  return (t) => {
    if (t <= full[0].t) return full[0].s;
    for (let i = 1; i < full.length; i++) {
      if (t <= full[i].t) {
        const A = full[i - 1];
        const B = full[i];
        const u = B.e((t - A.t) / (B.t - A.t));
        const out = {};
        for (const k of Object.keys(B.s)) out[k] = A.s[k] + (B.s[k] - A.s[k]) * u;
        return out;
      }
    }
    return full[full.length - 1].s;
  };
}

const during = (intervals) => (t) => intervals.some(([a, b]) => t >= a && t < b);

// ---------- SMIL animation builders ----------
function grid(D) {
  const n = Math.ceil(D / 0.04);
  return Array.from({ length: n + 1 }, (_, i) => (D * i) / n);
}

function keyTimes(times, D) {
  return times.map((t) => (t / D).toFixed(4)).join(';');
}

function animTransform(type, D, times, values) {
  return `<animateTransform attributeName="transform" type="${type}" dur="${D}s" repeatCount="indefinite" keyTimes="${keyTimes(times, D)}" values="${values.join(';')}"/>`;
}

// Discrete on/off opacity from a list of visible [start, end) intervals.
function animVisible(D, intervals, on = 1, off = 0) {
  const vis = during(intervals);
  const pts = [[0, vis(0) ? on : off]];
  for (const [a, b] of intervals) {
    if (a > 0) pts.push([a, on]);
    if (b < D) pts.push([b, off]);
  }
  pts.sort((p, q) => p[0] - q[0]);
  const dedup = pts.filter((p, i) => i === 0 || p[0] > pts[i - 1][0]);
  return {
    initial: dedup[0][1],
    tag: `<animate attributeName="opacity" dur="${D}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${keyTimes(dedup.map((p) => p[0]), D)}" values="${dedup.map((p) => p[1]).join(';')}"/>`,
  };
}

// Car with translate → rotate → scale, each animated from its timeline.
function animatedCar(D, fn, inner, { boost } = {}) {
  const T = grid(D);
  const S = T.map(fn);
  const flame = boost ? animVisible(D, boost) : null;
  return `<g>${animTransform('translate', D, T, S.map((s) => `${r2(s.x)} ${r2(s.y)}`))}
  <g>${animTransform('rotate', D, T, S.map((s) => r2(s.a)))}
  <g>${animTransform('scale', D, T, S.map((s) => `${r2(s.sx)} ${r2(s.sy)}`))}
    ${flame ? `<g opacity="${flame.initial}">${flame.tag}<use href="#flame"/></g>` : ''}
    ${inner}
  </g></g></g>`;
}

function animatedPoint(D, fn, inner) {
  const T = grid(D);
  return `<g>${animTransform('translate', D, T, T.map(fn).map((p) => `${r2(p.x)} ${r2(p.y)}`))}${inner}</g>`;
}

// ---------- shapes ----------
// Side view: car faces right, centered on (0,0); wheels touch y = +12.
const DEFS_SIDE = `
<defs>
  <g id="car">
    <path d="M-38,-2 L-38,-11 Q-38,-15 -34,-15 L-20,-15 L-10,-27 L16,-27 L27,-15 L35,-15 Q39,-15 39,-11 L39,-2 Q39,2 35,2 L-34,2 Q-38,2 -38,-2 Z" fill="${C.car}" stroke="${C.carDark}" stroke-width="1.5"/>
    <path d="M-16,-15 L-8,-24 L5,-24 L5,-15 Z" fill="${C.glass}"/>
    <path d="M8,-24 L14,-24 L22,-15 L8,-15 Z" fill="${C.glass}"/>
    <rect x="34" y="-11" width="5" height="4" rx="1" fill="#ffe08a"/>
    <rect x="-38" y="-11" width="3" height="4" fill="#ef4444"/>
    <circle cx="-23" cy="4" r="8" fill="#1f2229" stroke="#4b5563" stroke-width="1.5"/><circle cx="-23" cy="4" r="3" fill="#9ca3af"/>
    <circle cx="24" cy="4" r="8" fill="#1f2229" stroke="#4b5563" stroke-width="1.5"/><circle cx="24" cy="4" r="3" fill="#9ca3af"/>
  </g>
  <g id="flame">
    <path d="M-38,-13 L-66,-8 L-38,-3 Z" fill="${C.accent}"/>
    <path d="M-38,-11 L-54,-8 L-38,-5 Z" fill="#ffd166"/>
  </g>
  <g id="ball">
    <circle r="18" fill="${C.ball}" stroke="${C.ballLine}" stroke-width="1.5"/>
    <path d="M-12,-13 Q0,-4 12,-13 M-17,5 Q0,0 17,5 M-6,17 Q0,8 6,17" fill="none" stroke="${C.ballLine}" stroke-width="1.5"/>
  </g>
</defs>`;

// Top-down view: car faces up (−y), centered on (0,0).
const DEFS_TOP = `
<defs>
  <g id="tcar">
    <rect x="-13" y="-22" width="26" height="44" rx="6" fill="${C.car}" stroke="${C.carDark}" stroke-width="1.5"/>
    <path d="M-10,-10 L10,-10 L8,-2 L-8,-2 Z" fill="${C.glass}"/>
    <rect x="-9" y="6" width="18" height="8" rx="2" fill="${C.carDark}"/>
    <rect x="-12" y="-22" width="6" height="3" fill="#ffe08a"/><rect x="6" y="-22" width="6" height="3" fill="#ffe08a"/>
  </g>
  <g id="tball">
    <circle r="14" fill="${C.ball}" stroke="${C.ballLine}" stroke-width="1.5"/>
    <path d="M-9,-10 Q0,-3 9,-10 M-13,4 Q0,0 13,4" fill="none" stroke="${C.ballLine}" stroke-width="1.5"/>
  </g>
</defs>`;

function svgDoc(W, H, defs, body, title) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">
<title>${esc(title)}</title>
<style>text{${FONT}}</style>
${defs}
<rect width="${W}" height="${H}" fill="${C.bg}"/>
${body}
</svg>
`;
}

// ---------- side-view scenes ----------
const W = 640;
const GROUND = 262;
const CAR_Y = GROUND - 12; // car center when sitting on its wheels
const BALL_Y = GROUND - 18;

function ground(H, y = GROUND) {
  return `<rect x="0" y="${y}" width="${W}" height="${H - y}" fill="${C.turf}"/><line x1="0" x2="${W}" y1="${y}" y2="${y}" stroke="${C.turfLine}" stroke-width="2"/>`;
}

// Numbered step list; the active step lights up while the clip plays.
function stepLegend(D, steps, x = 16, y = 20) {
  return steps
    .map((s, i) => {
      const yy = y + i * 24;
      const hi = animVisible(D, [[s.from, s.to]]);
      const dim = animVisible(D, [[s.from, s.to]], 0, 0.45); // hide the dim copy while lit
      const row = (fill, textFill, weight) => `<circle cx="${x + 10}" cy="${yy}" r="10" fill="${fill}"/>
        <text x="${x + 10}" y="${yy + 4}" font-size="12" font-weight="700" text-anchor="middle" fill="${fill === C.accent ? '#14161c' : C.text}">${i + 1}</text>
        <text x="${x + 28}" y="${yy + 5}" font-size="14" font-weight="${weight}" fill="${textFill}">${esc(s.label)}</text>`;
      return `<g opacity="${dim.initial}">${dim.tag}${row('#2a2f3b', C.muted, 500)}</g>
      <g opacity="${hi.initial}">${hi.tag}${row(C.accent, C.text, 700)}</g>`;
    })
    .join('\n');
}

function footer(H, text = 'Simplified illustration') {
  return `<text x="${W - 12}" y="${H - 10}" font-size="11" text-anchor="end" fill="${C.muted}">${text}</text>`;
}

function sideClip(m) {
  const H = m.height || 300;
  const parts = [ground(H)];
  if (m.decor) parts.push(m.decor);
  if (m.ball) parts.push(animatedPoint(m.D, m.ball, '<use href="#ball"/>'));
  if (m.ghost) {
    parts.push(`<g opacity="0.35">${animatedCar(m.D, m.ghost.fn, `<use href="#car"/>`)}</g>`);
    parts.push(animatedPoint(m.D, m.ghost.fn, `<text y="-34" font-size="12" text-anchor="middle" fill="${C.ghost}">${esc(m.ghost.label)}</text>`));
  }
  if (m.underCar) parts.push(m.underCar);
  parts.push(animatedCar(m.D, m.car, '<use href="#car"/>', { boost: m.boost }));
  if (m.overlay) parts.push(m.overlay);
  parts.push(stepLegend(m.D, m.steps));
  parts.push(footer(H));
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), `${m.title} (animated)`);
}

// Comic strip: one panel per key moment, camera follows the car.
function wrap(text, max) {
  const words = text.split(' ');
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if ((cur + ' ' + w).trim().length > max && cur) lines.push(w);
    else lines[lines.length - 1] = (cur + ' ' + w).trim();
  }
  return lines;
}

function sideSteps(m) {
  const frames = m.frames;
  const n = frames.length;
  const pw = W / n;
  const ph = 190;
  const pg = 160; // ground line inside a panel
  const k = Math.min(1, (pw - 24) / 110);
  const H = ph + 64;
  const panels = frames.map((f, i) => {
    const s = m.car(f.t);
    const px = i * pw;
    const cx = px + pw / 2;
    let cy = pg + (s.y - GROUND) * k;
    const cam = Math.max(0, (m.camTop || 48) - cy); // keep the car this far below the panel top
    cy += cam;
    const groundY = pg + cam;
    const boosting = m.boost && during(m.boost)(f.t);
    const ball = m.ball ? m.ball(f.t) : null;
    const ballSvg = ball
      ? `<g transform="translate(${r2(cx + (ball.x - s.x) * k)} ${r2(pg + (ball.y - GROUND) * k + cam)}) scale(${r2(k)})"><use href="#ball"/></g>`
      : '';
    const air = groundY > ph - 4 ? `<text x="${px + pw / 2}" y="${ph - 10}" font-size="11" text-anchor="middle" fill="${C.muted}">↑ high in the air</text>` : '';
    const lines = wrap(f.label, Math.floor(pw / 7.4));
    return `<g>
      <clipPath id="p${i}"><rect x="${px + 4}" y="4" width="${pw - 8}" height="${ph - 8}" rx="10"/></clipPath>
      <rect x="${px + 4}" y="4" width="${pw - 8}" height="${ph - 8}" rx="10" fill="#151923" stroke="#2a2f3b"/>
      <g clip-path="url(#p${i})">
        <rect x="${px}" y="${groundY}" width="${pw}" height="${Math.max(0, ph - groundY)}" fill="${C.turf}"/>
        <line x1="${px}" x2="${px + pw}" y1="${groundY}" y2="${groundY}" stroke="${C.turfLine}" stroke-width="2"/>
        ${ballSvg}
        ${f.fx === 'dust' ? `<g transform="translate(${r2(cx)} ${r2(cy)}) scale(${r2(k)})" fill="#6b7280"><circle cx="-34" cy="8" r="8" opacity=".6"/><circle cx="-20" cy="4" r="10" opacity=".5"/><circle cx="-6" cy="9" r="6" opacity=".6"/></g>` : ''}
        ${f.fx === 'roll' ? `<g transform="translate(${r2(cx)} ${r2(cy)})"><path d="M-30,-26 A40,30 0 1 1 -40,10" fill="none" stroke="${C.accent}" stroke-width="2.5" marker-end="url(#rollhead)"/></g>` : ''}
        ${f.fx === 'speed' ? `<g transform="translate(${r2(cx)} ${r2(cy)}) scale(${r2(k)})"><path d="M-46,-18 h-24 M-44,-8 h-34 M-46,2 h-22" stroke="${C.text}" stroke-width="3" stroke-linecap="round" opacity=".7"/></g>` : ''}
        <g transform="translate(${r2(cx)} ${r2(cy)}) scale(${r2(k)}) rotate(${r2(s.a)}) scale(${r2(s.sx)} ${r2(s.sy)})">
          ${boosting ? '<use href="#flame"/>' : ''}<use href="#car"/>
        </g>
        ${air}
      </g>
      <circle cx="${px + 22}" cy="24" r="12" fill="${C.accent}"/>
      <text x="${px + 22}" y="28.5" font-size="13" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text>
      ${lines.map((l, j) => `<text x="${cx}" y="${ph + 18 + j * 17}" font-size="13" font-weight="${j === 0 ? 600 : 500}" text-anchor="middle" fill="${C.text}">${esc(l)}</text>`).join('')}
    </g>`;
  });
  const extraDefs = `<defs><marker id="rollhead" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 Z" fill="${C.accent}"/></marker></defs>`;
  return svgDoc(W, H, DEFS_SIDE + extraDefs, panels.join('\n'), `${m.title} — step by step`);
}

// ---------- the moves ----------
const MOVES = {};

MOVES['aerial-foundations/first-touches'] = {
  title: 'First touch off the bounce',
  D: 6,
  car: track([
    [0, { x: 40, y: CAR_Y, a: 0 }],
    [2.3, { x: 395, y: CAR_Y }],
    [2.7, { x: 425, y: 194, a: -10 }, 'out'],
    [3.1, { x: 442, y: 180, a: -6 }, 'out'],
    [3.7, { x: 462, y: CAR_Y, a: 0 }, 'in'],
  ]),
  ball: track([
    [0, { x: 470, y: 40 }],
    [1.0, { y: BALL_Y }, 'in'],
    [2.0, { y: 110 }, 'out'],
    [2.7, { y: 160 }, 'in'],
    [3.4, { x: 680, y: 30 }, 'out'],
  ]),
  steps: [
    { label: 'Drive to where it will land', from: 0, to: 2.3 },
    { label: 'Jump as it starts to fall', from: 2.3, to: 2.7 },
    { label: 'Hit it with the front of the car', from: 2.7, to: 6 },
  ],
  frames: [
    { t: 1.6, label: 'Drive to the landing spot' },
    { t: 2.45, label: 'Jump as it comes down' },
    { t: 2.7, label: 'Front of the car hits it' },
  ],
};

MOVES['aerial-foundations/basic-aerial'] = {
  title: 'The basic aerial',
  D: 6.5,
  car: track([
    [0, { x: 40, y: CAR_Y, a: 0 }],
    [1.2, { x: 190 }],
    [1.5, { x: 215, y: 222, a: -30 }, 'out'],
    [1.75, { x: 234, y: 208, a: -40 }],
    [3.3, { x: 432, y: 124, a: -24 }],
    [3.9, { x: 482, y: 116, a: -14 }, 'out'],
    [4.8, { x: 540, y: CAR_Y, a: 0 }, 'in'],
  ]),
  ball: track([
    [0, { x: 470, y: 100 }],
    [3.3, {}],
    [3.9, { x: 680, y: 25 }, 'out'],
  ]),
  boost: [[1.5, 3.3]],
  steps: [
    { label: 'Line up facing the ball', from: 0, to: 1.2 },
    { label: 'Jump', from: 1.2, to: 1.5 },
    { label: 'Tilt back (nose up)', from: 1.5, to: 1.75 },
    { label: 'Hold boost, steer at the ball', from: 1.75, to: 3.3 },
    { label: 'Hit!', from: 3.3, to: 6.5 },
  ],
  frames: [
    { t: 0.6, label: 'Line up' },
    { t: 1.35, label: 'Jump' },
    { t: 1.75, label: 'Tilt back, start boosting' },
    { t: 2.6, label: 'Steer at the ball' },
    { t: 3.3, label: 'Hit' },
  ],
};

// Fast aerial: taller canvas with a controller-input timeline underneath.
{
  const D = 5.5;
  const inputs = [
    { label: 'Boost', bars: [[0.6, 2.2]] },
    { label: 'Jump', bars: [[0.6, 0.85], [0.95, 1.07]] },
    { label: 'Stick back', bars: [[0.6, 2.2]] },
  ];
  const x0 = 120;
  const x1 = 610;
  const top = 300;
  const tx = (t) => x0 + ((x1 - x0) * t) / D;
  const rows = inputs
    .map((row, i) => {
      const y = top + 12 + i * 22;
      return `<text x="${x0 - 10}" y="${y + 11}" font-size="12" text-anchor="end" fill="${C.muted}">${row.label}</text>
      <rect x="${x0}" y="${y}" width="${x1 - x0}" height="14" rx="4" fill="#1b1f29"/>
      ${row.bars.map(([a, b]) => `<rect x="${r2(tx(a))}" y="${y}" width="${r2(tx(b) - tx(a))}" height="14" rx="4" fill="${row.label === 'Jump' ? C.good : C.accent}"/>`).join('')}`;
    })
    .join('\n');
  const playhead = `<g>${animTransform('translate', D, [0, D], [`${x0} 0`, `${x1} 0`])}<line x1="0" x2="0" y1="${top + 6}" y2="${top + 80}" stroke="${C.text}" stroke-width="2"/></g>`;
  const note = `<text x="${r2(tx(0.95) + 4)}" y="${top + 4}" font-size="11" fill="${C.good}">↓ 2nd jump, quickly</text>`;

  MOVES['aerial-foundations/fast-aerial'] = {
    title: 'The fast aerial',
    D,
    height: 390,
    car: track([
      [0, { x: 340, y: CAR_Y, a: 0 }],
      [0.6, { x: 350 }],
      [0.95, { x: 362, y: 205, a: -45 }, 'out'],
      [1.4, { x: 378, y: 135, a: -62 }, 'out'],
      [2.2, { x: 402, y: 55, a: -70 }],
      [2.7, { x: 414, y: 42, a: -50 }, 'out'],
      [3.6, { x: 446, y: CAR_Y, a: 0 }, 'in'],
    ]),
    boost: [[0.6, 2.2]],
    steps: [
      { label: 'Boost + jump, hold jump', from: 0.6, to: 0.95 },
      { label: 'Jump again, stick still back', from: 0.95, to: 1.4 },
      { label: 'Keep boosting upward', from: 1.4, to: 2.2 },
      { label: 'Land on your wheels', from: 2.2, to: 5.5 },
    ],
    overlay: `<rect x="0" y="${GROUND + 26}" width="${W}" height="${390 - GROUND - 26}" fill="${C.bg}"/>
      <text x="16" y="${top - 4}" font-size="12" font-weight="700" fill="${C.text}">Controller inputs</text>
      ${note}${rows}${playhead}`,
    frames: [
      { t: 0.85, label: 'Boost + jump, tilt back' },
      { t: 1.2, label: 'Second jump, stick back' },
      { t: 2.0, label: 'Keep boosting up' },
    ],
  };
}

MOVES['recovery-and-movement/land-on-wheels'] = {
  title: 'Landing on your wheels',
  D: 5,
  car: track([
    [0, { x: 80, y: 205, a: 0 }],
    [0.6, { x: 220, y: 128, a: -200 }, 'out'],
    [1.3, { x: 330, y: 122, a: -300 }],
    [2.1, { x: 420, y: 195, a: -352 }, 'in'],
    [2.4, { x: 455, y: CAR_Y, a: -360 }, 'in'],
    [3.4, { x: 600 }],
  ]),
  steps: [
    { label: 'Knocked into the air: look at the ground', from: 0, to: 1.3 },
    { label: 'Rotate wheels-down (air roll / pitch)', from: 1.3, to: 2.1 },
    { label: 'Land level and drive away', from: 2.1, to: 5 },
  ],
  frames: [
    { t: 0.6, label: 'Spinning: find the ground' },
    { t: 1.7, label: 'Rotate wheels toward it' },
    { t: 2.4, label: 'Land level, keep driving' },
  ],
};

MOVES['recovery-and-movement/half-flip'] = {
  title: 'The half-flip',
  D: 6,
  car: track([
    [0, { x: 80, y: CAR_Y, a: 0, sx: -1, sy: 1 }],
    [1.2, { x: 250 }],
    [1.45, { x: 285, y: 215, a: 60 }, 'out'],
    [1.75, { x: 320, y: 196, a: 170 }],
    [2.0, { x: 345, y: 192, a: 180 }, 'out'],
    [2.5, { x: 385, y: 205, sy: -1 }, 'io'],
    [2.8, { x: 420, y: CAR_Y }, 'in'],
    [3.8, { x: 600 }],
  ]),
  steps: [
    { label: 'Drive backward', from: 0, to: 1.2 },
    { label: 'Backflip', from: 1.2, to: 1.75 },
    { label: 'Cancel: push stick forward', from: 1.75, to: 2.0 },
    { label: 'Air roll upright', from: 2.0, to: 2.5 },
    { label: 'Drive away forward', from: 2.5, to: 6 },
  ],
  decor: `<text x="${W / 2}" y="${GROUND + 26}" font-size="12" text-anchor="middle" fill="${C.muted}">momentum → keeps going the same way</text>`,
  frames: [
    { t: 0.8, label: 'Drive backward' },
    { t: 1.5, label: 'Backflip' },
    { t: 1.95, label: 'Cancel (stick forward)' },
    { t: 2.2, label: 'Air roll upright', fx: 'roll' },
    { t: 3.1, label: 'Drive away' },
  ],
};

{
  const slow = track([
    [0, { x: 40, y: CAR_Y, a: 0 }],
    [3.3, { x: 502 }],
  ]);
  MOVES['recovery-and-movement/wavedash'] = {
    title: 'The wavedash',
    D: 5,
    ghost: { fn: slow, label: 'no wavedash' },
    car: track([
      [0, { x: 40, y: CAR_Y, a: 0 }],
      [1.0, { x: 180 }],
      [1.3, { x: 215, y: CAR_Y - 26, a: -4 }, 'out'],
      [1.55, { x: 245, y: CAR_Y - 6, a: -12 }, 'in'],
      [1.65, { x: 262, y: CAR_Y, a: 0 }],
      [2.5, { x: 432 }, 'out'],
      [3.3, { x: 560 }],
    ]),
    underCar: (() => {
      const dust = animVisible(5, [[1.55, 1.95]]);
      const lines = animVisible(5, [[1.65, 2.45]]);
      const speed = track([[0, { x: 262, y: CAR_Y }], [1.65, {}], [2.5, { x: 432 }, 'out'], [3.3, { x: 560 }]]);
      return `<g opacity="${dust.initial}">${dust.tag}
          <circle cx="232" cy="${GROUND - 4}" r="7" fill="#6b7280" opacity=".6"/><circle cx="245" cy="${GROUND - 8}" r="9" fill="#6b7280" opacity=".5"/><circle cx="258" cy="${GROUND - 4}" r="6" fill="#6b7280" opacity=".6"/>
        </g>
        <g opacity="${lines.initial}">${lines.tag}${animatedPoint(5, speed, `<path d="M-70,-18 h-34 M-66,-8 h-46 M-70,2 h-30" stroke="${C.text}" stroke-width="3" stroke-linecap="round" opacity=".7"/>`)}</g>`;
    })(),
    steps: [
      { label: 'Small jump', from: 1.0, to: 1.3 },
      { label: 'Tilt nose up slightly', from: 1.3, to: 1.55 },
      { label: 'Dodge as back wheels touch', from: 1.55, to: 1.7 },
      { label: 'Skid away faster', from: 1.7, to: 5 },
    ],
    frames: [
      { t: 1.25, label: 'Small jump' },
      { t: 1.5, label: 'Nose up slightly' },
      { t: 1.6, label: 'Dodge as wheels touch', fx: 'dust' },
      { t: 2.1, label: 'Skid away faster', fx: 'speed' },
    ],
  };
}

// ---------- top-down scenes ----------
function topField(H) {
  let lines = '';
  for (let y = 60; y < H; y += 60) lines += `<line x1="0" x2="${W}" y1="${y}" y2="${y}" stroke="#1d3324" stroke-width="1"/>`;
  return `<rect width="${W}" height="${H}" fill="${C.turf}"/>${lines}`;
}

function aerialShots() {
  const D = 4.5;
  const H = 320;
  const goal = `<rect x="260" y="10" width="120" height="30" fill="#1b2a3a" stroke="${C.text}" stroke-width="2"/>
    <line x1="230" x2="410" y1="40" y2="40" stroke="${C.text}" stroke-width="3"/>
    <text x="320" y="31" font-size="13" font-weight="700" text-anchor="middle" fill="${C.text}">GOAL</text>`;
  const aim = `<line x1="320" y1="40" x2="320" y2="210" stroke="${C.accent}" stroke-width="2" stroke-dasharray="6 6" opacity=".8"/>`;
  const target = `<g transform="translate(320 166)"><circle r="6" fill="none" stroke="${C.accent}" stroke-width="2.5"/><circle r="2" fill="${C.accent}"/></g>`;
  const car = track([
    [0, { x: 130, y: 290, a: 40 }],
    [1.2, { x: 250, y: 240, a: 25 }, 'lin'],
    [2.0, { x: 320, y: 205, a: 0 }, 'out'],
    [2.3, { x: 320, y: 186 }],
    [3.0, { x: 320, y: 178 }, 'out'],
  ]);
  const ball = track([
    [0, { x: 320, y: 150 }],
    [2.3, {}],
    [2.9, { y: 24 }, 'out'],
  ]);
  const goalFlash = animVisible(D, [[2.9, 4.5]]);
  const steps = [
    { label: 'Check where the goal is', from: 0, to: 1.2 },
    { label: 'Line up behind the ball', from: 1.2, to: 2.0 },
    { label: 'Hit the side facing away from goal', from: 2.0, to: 2.9 },
    { label: 'The ball goes the opposite way', from: 2.9, to: 4.5 },
  ];
  const T = grid(D);
  const S = T.map(car);
  const carSvg = `<g>${animTransform('translate', D, T, S.map((s) => `${r2(s.x)} ${r2(s.y)}`))}<g>${animTransform('rotate', D, T, S.map((s) => r2(s.a)))}<use href="#tcar"/></g></g>`;
  const clip = svgDoc(W, H, DEFS_TOP, [
    topField(H), goal, aim, target,
    animatedPoint(D, ball, '<use href="#tball"/>'),
    carSvg,
    `<g opacity="${goalFlash.initial}">${goalFlash.tag}<text x="430" y="34" font-size="18" font-weight="800" fill="${C.good}">GOAL!</text></g>`,
    `<rect x="${W - 312}" y="${H - 116}" width="304" height="108" rx="10" fill="${C.bg}" opacity=".85"/>`,
    stepLegend(D, steps, W - 304, H - 96),
    `<text x="12" y="22" font-size="11" fill="${C.muted}">View from above · simplified illustration</text>`,
  ].join('\n'), 'Aiming an aerial shot (animated, view from above)');

  // Static diagram: where to hit the ball.
  const diagram = svgDoc(W, H, DEFS_TOP, [
    topField(H), goal, aim,
    `<g transform="translate(320 150)"><use href="#tball"/></g>`,
    `<g transform="translate(320 166)"><circle r="7" fill="none" stroke="${C.accent}" stroke-width="3"/><circle r="2.5" fill="${C.accent}"/></g>`,
    `<g transform="translate(320 205)"><use href="#tcar"/></g>`,
    `<g opacity=".3"><g transform="translate(250 240) rotate(25)"><use href="#tcar"/></g><g transform="translate(130 290) rotate(40)"><use href="#tcar"/></g></g>`,
    `<path d="M352,140 L352,60" stroke="${C.good}" stroke-width="4" marker-end="url(#arrow)"/>`,
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 Z" fill="${C.good}"/></marker></defs>`,
    `<text x="362" y="100" font-size="14" font-weight="700" fill="${C.good}">ball travels this way</text>`,
    `<line x1="338" y1="168" x2="430" y2="190" stroke="${C.accent}" stroke-width="1.5"/>`,
    `<text x="436" y="186" font-size="14" font-weight="700" fill="${C.accent}">hit here:</text>`,
    `<text x="436" y="204" font-size="13" fill="${C.text}">the side facing</text>`,
    `<text x="436" y="220" font-size="13" fill="${C.text}">away from the goal</text>`,
    `<text x="200" y="276" font-size="12" fill="${C.muted}">approach, then line up</text>`,
    `<text x="${W - 12}" y="${H - 10}" font-size="11" text-anchor="end" fill="${C.muted}">View from above · simplified illustration</text>`,
  ].join('\n'), 'Where to hit the ball to aim at the goal (view from above)');
  return { clip, diagram };
}

function powerslide() {
  const D = 4.5;
  const H = 320;
  const yBottom = 290;
  const yTurn = 140;
  const lane = (cx, R, turnSpeed, slide) => {
    const v = 200;
    const straight = (yBottom - yTurn) / v;
    const turn = (Math.PI * R) / turnSpeed;
    const end = straight * 2 + turn;
    const fn = (t) => {
      if (t <= straight) return { x: cx - R, y: yBottom - v * t, a: 0, sx: 1, sy: 1 };
      if (t <= straight + turn) {
        const u = (t - straight) / turn;
        const th = Math.PI * u; // 0 → π over the top, clockwise
        const drift = slide ? 22 * Math.sin(Math.PI * u) : 0;
        return { x: cx - R * Math.cos(th), y: yTurn - R * Math.sin(th), a: (180 * u) + drift, sx: 1, sy: 1 };
      }
      const tt = Math.min(t, end) - straight - turn;
      return { x: cx + R, y: yTurn + v * tt, a: 180, sx: 1, sy: 1 };
    };
    return { fn, start: straight, end: straight + turn, finish: end, R, cx };
  };
  const wide = lane(170, 78, 200, false);
  const tight = lane(470, 30, 150, true);
  const pathD = (l) => `M${l.cx - l.R},${yBottom} L${l.cx - l.R},${yTurn} A${l.R},${l.R} 0 0 1 ${l.cx + l.R},${yTurn} L${l.cx + l.R},${yBottom}`;
  const T = grid(D);
  const carFor = (l) => {
    const S = T.map(l.fn);
    return `<g>${animTransform('translate', D, T, S.map((s) => `${r2(s.x)} ${r2(s.y)}`))}<g>${animTransform('rotate', D, T, S.map((s) => r2(s.a)))}<use href="#tcar"/></g></g>`;
  };
  const skid = animVisible(D, [[tight.start, D]]);
  const slideLabel = animVisible(D, [[tight.start, tight.end + 0.2]]);
  const wideDone = animVisible(D, [[wide.finish, D]]);
  const tightDone = animVisible(D, [[tight.finish, D]]);
  const body = [
    topField(H),
    `<line x1="320" x2="320" y1="0" y2="${H}" stroke="${C.bg}" stroke-width="6"/>`,
    `<text x="160" y="28" font-size="15" font-weight="700" text-anchor="middle" fill="${C.text}">No powerslide</text>`,
    `<text x="160" y="46" font-size="12" text-anchor="middle" fill="${C.muted}">wide, slow turn</text>`,
    `<text x="480" y="28" font-size="15" font-weight="700" text-anchor="middle" fill="${C.text}">Short powerslide</text>`,
    `<text x="480" y="46" font-size="12" text-anchor="middle" fill="${C.muted}">tight, quick turn</text>`,
    `<path d="${pathD(wide)}" fill="none" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 8" opacity=".35"/>`,
    `<path d="${pathD(tight)}" fill="none" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 8" opacity=".35"/>`,
    `<g opacity="${skid.initial}">${skid.tag}<path d="M${tight.cx - tight.R - 9},${yTurn} A${tight.R + 9},${tight.R + 9} 0 0 1 ${tight.cx + tight.R + 9},${yTurn} M${tight.cx - tight.R + 9},${yTurn} A${tight.R - 9},${tight.R - 9} 0 0 1 ${tight.cx + tight.R - 9},${yTurn}" fill="none" stroke="#0b0d12" stroke-width="5" opacity=".7"/></g>`,
    carFor(wide),
    carFor(tight),
    `<g opacity="${slideLabel.initial}">${slideLabel.tag}<rect x="530" y="${yTurn - 70}" width="96" height="24" rx="12" fill="${C.accent}"/><text x="578" y="${yTurn - 53}" font-size="12" font-weight="800" text-anchor="middle" fill="#14161c">POWERSLIDE</text></g>`,
    `<g opacity="${tightDone.initial}">${tightDone.tag}<text x="${tight.cx + tight.R + 26}" y="${yBottom - 8}" font-size="14" font-weight="800" fill="${C.good}">done ✓</text></g>`,
    `<g opacity="${wideDone.initial}">${wideDone.tag}<text x="${wide.cx + wide.R + 22}" y="${yBottom - 8}" font-size="14" font-weight="800" fill="${C.muted}">done</text></g>`,
    `<text x="${W - 12}" y="${H - 10}" font-size="11" text-anchor="end" fill="${C.muted}">View from above · simplified illustration</text>`,
  ];
  return svgDoc(W, H, DEFS_TOP, body.join('\n'), 'Turning with and without a short powerslide (animated, view from above)');
}

// Static version: both turn paths with the car shown at a few moments.
function powerslideDiagram() {
  const H = 320;
  const yBottom = 290;
  const yTurn = 140;
  const lanes = [
    { cx: 170, R: 78, title: 'No powerslide', sub: 'wide, slow turn', drift: 0 },
    { cx: 470, R: 30, title: 'Short powerslide', sub: 'tight, quick turn', drift: 22 },
  ];
  const parts = [topField(H), `<line x1="320" x2="320" y1="0" y2="${H}" stroke="${C.bg}" stroke-width="6"/>`];
  for (const l of lanes) {
    const tx = l.cx < 320 ? 160 : 480;
    parts.push(`<text x="${tx}" y="28" font-size="15" font-weight="700" text-anchor="middle" fill="${C.text}">${l.title}</text>`);
    parts.push(`<text x="${tx}" y="46" font-size="12" text-anchor="middle" fill="${C.muted}">${l.sub}</text>`);
    parts.push(`<path d="M${l.cx - l.R},${yBottom} L${l.cx - l.R},${yTurn} A${l.R},${l.R} 0 0 1 ${l.cx + l.R},${yTurn} L${l.cx + l.R},${yBottom}" fill="none" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 8" opacity=".4"/>`);
    if (l.drift) parts.push(`<path d="M${l.cx - l.R - 9},${yTurn} A${l.R + 9},${l.R + 9} 0 0 1 ${l.cx + l.R + 9},${yTurn} M${l.cx - l.R + 9},${yTurn} A${l.R - 9},${l.R - 9} 0 0 1 ${l.cx + l.R - 9},${yTurn}" fill="none" stroke="#0b0d12" stroke-width="5" opacity=".7"/>`);
    [0, 0.5, 1].forEach((u, i) => {
      const th = Math.PI * u;
      const x = l.cx - l.R * Math.cos(th);
      const y = yTurn - l.R * Math.sin(th);
      const a = 180 * u + (l.drift ? l.drift * Math.sin(th) : 0);
      parts.push(`<g opacity="${[0.4, 0.7, 1][i]}" transform="translate(${r2(x)} ${r2(y)}) rotate(${r2(a)})"><use href="#tcar"/></g>`);
    });
  }
  parts.push(`<rect x="530" y="${yTurn - 78}" width="96" height="24" rx="12" fill="${C.accent}"/><text x="578" y="${yTurn - 61}" font-size="12" font-weight="800" text-anchor="middle" fill="#14161c">POWERSLIDE</text>`);
  parts.push(`<text x="${W - 12}" y="${H - 10}" font-size="11" text-anchor="end" fill="${C.muted}">View from above · simplified illustration</text>`);
  return svgDoc(W, H, DEFS_TOP, parts.join('\n'), 'Turning with and without a short powerslide (view from above)');
}

function practiceLoop() {
  const H = 300;
  const cx = 320;
  const cy = 150;
  const RX = 225;
  const RY = 100;
  const nodes = [
    { a: -90, label: 'Pick a unit', sub: 'one mechanic' },
    { a: 0, label: 'Do the reps', sub: 'count with +1' },
    { a: 90, label: 'Complete & next', sub: 'progress is saved' },
    { a: 180, label: 'Come back tomorrow', sub: 'keep the streak' },
  ];
  const pt = (deg) => [cx + RX * Math.cos((deg * Math.PI) / 180), cy + RY * Math.sin((deg * Math.PI) / 180)];
  const arcs = nodes
    .map((n, i) => {
 const [x1, y1] = pt(n.a + 30);
      const [x2, y2] = pt(n.a + 60);
      return `<path d="M${r2(x1)},${r2(y1)} A${RX},${RY} 0 0 1 ${r2(x2)},${r2(y2)}" fill="none" stroke="${C.accent}" stroke-width="3" marker-end="url(#ah)"/>`;
    })
    .join('');
  const boxes = nodes
    .map((n, i) => {
      const [x, y] = pt(n.a);
      return `<g transform="translate(${r2(x)} ${r2(y)})">
        <rect x="-82" y="-26" width="164" height="52" rx="12" fill="#1b1f29" stroke="#2f3646"/>
        <circle cx="-62" cy="0" r="12" fill="${C.accent}"/><text x="-62" y="4.5" font-size="13" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text>
        <text x="-44" y="-3" font-size="14" font-weight="700" fill="${C.text}">${esc(n.label)}</text>
        <text x="-44" y="14" font-size="12" fill="${C.muted}">${esc(n.sub)}</text>
      </g>`;
    })
    .join('');
  const center = `<text x="${cx}" y="${cy - 2}" font-size="18" font-weight="800" text-anchor="middle" fill="${C.text}">The rep loop</text>
    <text x="${cx}" y="${cy + 18}" font-size="12" text-anchor="middle" fill="${C.muted}">10–20 focused minutes</text>`;
  const defs = `<defs><marker id="ah" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 Z" fill="${C.accent}"/></marker></defs>`;
  return svgDoc(W, H, defs, arcs + boxes + center, 'The practice loop');
}


// ---------- controller-input clips (analog stick + buttons) ----------
// Stick: x = left(−1)…right(+1), y = forward(−1)…back(+1). With default
// controls, pulling the stick back tilts the car's nose up in the air.
const INPUT_BUTTONS = {
  Throttle: C.good,
  Reverse: '#a78bfa',
  Jump: '#38bdf8',
  Boost: C.accent,
  'Air roll': '#f472b6',
  'Roll left': '#c084fc', // directional "Air Roll Left" button
  Powerslide: '#facc15',
};

// Stretch every time in a move by `f` (f = 2 → half speed).
function slowDown(m, f) {
  const iv = (list) => list.map(([a, b]) => [a * f, b * f]);
  return {
    ...m,
    D: m.D * f,
    stick: m.stick.map(([t, st, e]) => [t * f, st, e]),
    buttons: m.buttons.map((b) => ({ ...b, on: iv(b.on) })),
    notes: (m.notes || []).map((n) => ({ ...n, from: n.from * f, to: n.to * f })),
    steps: m.steps.map((st) => ({ ...st, from: st.from * f, to: st.to * f })),
  };
}

function inputsClip(key, spec) {
  const f = spec.slow || 1.5;
  const m = slowDown(spec, f);
  const speed = f === 1 ? 'real speed' : f === 2 ? 'half speed' : `${Math.round(100 / f)}% speed`;
  const D = m.D;
  const H = 300;
  const sx = 150;
  const sy = 132;
  const R = 74;
  const travel = 50;
  const T = grid(D);

  // Stick base, axis labels and the moving thumb cap.
  const stickFn = track(m.stick);
  const cap = T.map(stickFn).map((p) => `${r2(sx + p.x * travel)} ${r2(sy + p.y * travel)}`);
  const stick = `
    <circle cx="${sx}" cy="${sy}" r="${R}" fill="#1b1f29" stroke="#2f3646" stroke-width="2"/>
    <circle cx="${sx}" cy="${sy}" r="${travel}" fill="none" stroke="#2a2f3b" stroke-dasharray="3 6"/>
    <line x1="${sx - R + 8}" x2="${sx + R - 8}" y1="${sy}" y2="${sy}" stroke="#2a2f3b"/>
    <line x1="${sx}" x2="${sx}" y1="${sy - R + 8}" y2="${sy + R - 8}" stroke="#2a2f3b"/>
    <text x="${sx}" y="${sy - R - 8}" font-size="12" text-anchor="middle" fill="${C.muted}">forward · nose down</text>
    <text x="${sx}" y="${sy + R + 18}" font-size="12" text-anchor="middle" fill="${C.muted}">back · nose up</text>
    <text x="${sx - R - 8}" y="${sy + 4}" font-size="12" text-anchor="end" fill="${C.muted}">left</text>
    <text x="${sx + R + 8}" y="${sy + 4}" font-size="12" fill="${C.muted}">right</text>
    <g>${animTransform('translate', D, T, cap)}
      <circle r="30" fill="#0b0d12" opacity=".5" cy="3"/>
      <circle r="28" fill="#3a4152" stroke="${C.accent}" stroke-width="3"/>
      <circle r="18" fill="#2b313f"/>
    </g>
    <text x="${sx}" y="22" font-size="13" font-weight="700" text-anchor="middle" fill="${C.text}">Left stick</text>`;

  // What the stick is doing right now, in words.
  const notes = (m.notes || [])
    .map((n) => {
      const v = animVisible(D, [[n.from, n.to]]);
      return `<g opacity="${v.initial}">${v.tag}<text x="${sx}" y="${H - 20}" font-size="13" font-weight="600" text-anchor="middle" fill="${C.accent}">${esc(n.text)}</text></g>`;
    })
    .join('');

  // Buttons: dim pill, lit while held.
  const bx = 318;
  const bw = 148;
  const bh = 30;
  const buttons = m.buttons
    .map((b, i) => {
      const x = bx + (i % 2) * (bw + 10);
      const y = 40 + Math.floor(i / 2) * (bh + 10);
      const color = INPUT_BUTTONS[b.label];
      const lit = animVisible(D, b.on);
      const dim = animVisible(D, b.on, 0, 1);
      return `<g opacity="${dim.initial}">${dim.tag}<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="15" fill="#1b1f29" stroke="#2f3646"/>
        <text x="${x + bw / 2}" y="${y + 20}" font-size="13" font-weight="600" text-anchor="middle" fill="${C.muted}">${esc(b.label)}</text></g>
        <g opacity="${lit.initial}">${lit.tag}<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="15" fill="${color}"/>
        <text x="${x + bw / 2}" y="${y + 20}" font-size="13" font-weight="800" text-anchor="middle" fill="#14161c">${esc(b.label)} — held</text></g>`;
    })
    .join('');
  const rows = Math.ceil(m.buttons.length / 2);
  const legendY = 40 + rows * (bh + 10) + 24;

  const body = [
    `<text x="${bx}" y="22" font-size="13" font-weight="700" fill="${C.text}">Buttons</text>`,
    stick, notes, buttons,
    stepLegend(D, m.steps, bx - 2, legendY),
    footer(H, `Default controls · shown at ${speed}`),
  ].join('\n');
  return svgDoc(W, H, '', body, `${m.title}: what to press (animated)`);
}

const INPUTS = {
  'aerial-foundations/first-touches': {
    stick: [[0, { x: 0, y: 0 }], [0.5, { x: 0.25 }], [1.6, { x: 0.25 }], [2.0, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3.7]] }, { label: 'Jump', on: [[2.3, 2.7]] }],
    notes: [
      { from: 0, to: 2.3, text: 'Steer to where the ball will land' },
      { from: 2.3, to: 2.7, text: 'Jump as the ball starts to fall' },
      { from: 2.7, to: 6, text: 'Stick centered: hit it with the front' },
    ],
  },
  'aerial-foundations/basic-aerial': {
    stick: [[0, { x: 0, y: 0 }], [1.5, {}], [1.6, { y: 1 }], [1.75, {}], [2.0, { y: 0.35 }], [2.6, { x: 0.15, y: 0.45 }], [3.3, { x: 0, y: 0.3 }], [3.5, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 1.5]] }, { label: 'Jump', on: [[1.2, 1.5]] }, { label: 'Boost', on: [[1.5, 3.3]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Drive at the ball' },
      { from: 1.2, to: 1.5, text: 'Jump' },
      { from: 1.5, to: 1.75, text: 'Pull back: nose up' },
      { from: 1.75, to: 3.3, text: 'Small corrections to aim' },
      { from: 3.3, to: 6.5, text: 'Let go after the touch' },
    ],
  },
  'aerial-foundations/fast-aerial': {
    slow: 2,
    stick: [[0, { x: 0, y: 0 }], [0.6, {}], [0.7, { y: 1 }], [2.2, {}], [2.45, { y: -0.4 }], [3.2, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 0.6]] }, { label: 'Jump', on: [[0.6, 0.85], [0.95, 1.07]] }, { label: 'Boost', on: [[0.6, 2.2]] }],
    notes: [
      { from: 0.6, to: 0.95, text: 'Boost + jump (hold), pull back' },
      { from: 0.95, to: 1.4, text: 'Tap jump again, stick STILL back' },
      { from: 1.4, to: 2.2, text: 'Keep boosting, nose up' },
      { from: 2.2, to: 3.4, text: 'Ease forward to level out' },
    ],
  },
  'aerial-foundations/aerial-shots': {
    title: 'Aerial shots',
    D: 4.5,
    steps: [
      { label: 'Check where the goal is', from: 0, to: 1.2 },
      { label: 'Line up behind the ball', from: 1.2, to: 2.0 },
      { label: 'Jump, tilt back, boost', from: 2.0, to: 2.9 },
      { label: 'Hit the far side of the ball', from: 2.9, to: 4.5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.2, { x: -0.55 }], [1.6, {}], [1.9, { x: 0 }], [2.1, { y: 1 }], [2.3, {}], [2.5, { y: 0.35 }], [2.9, {}], [3.1, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 2.0]] }, { label: 'Jump', on: [[2.0, 2.25]] }, { label: 'Boost', on: [[2.25, 2.9]] }],
    notes: [
      { from: 0, to: 1.9, text: 'Steer to get behind the ball' },
      { from: 2.0, to: 2.4, text: 'Jump and pull back' },
      { from: 2.4, to: 2.9, text: 'Aim the nose at the far side' },
      { from: 2.9, to: 4.5, text: 'Ball goes away from your hit' },
    ],
  },
  'recovery-and-movement/land-on-wheels': {
    stick: [[0, { x: 0, y: 0 }], [1.3, {}], [1.4, { x: -1 }], [2.0, {}], [2.15, { x: 0 }]],
    buttons: [{ label: 'Air roll', on: [[1.3, 2.1]] }, { label: 'Throttle', on: [[2.4, 3.4]] }],
    notes: [
      { from: 0, to: 1.3, text: 'Hands off: look for the ground' },
      { from: 1.3, to: 2.1, text: 'Hold air roll + stick left/right' },
      { from: 2.1, to: 5, text: 'Land level, then drive' },
    ],
  },
  'recovery-and-movement/powerslide-turns': {
    slow: 2,
    title: 'Powerslide turns',
    D: 4.5,
    steps: [
      { label: 'Drive in straight', from: 0, to: 0.75 },
      { label: 'Steer + tap powerslide', from: 0.75, to: 1.1 },
      { label: 'Let go, keep steering', from: 1.1, to: 1.34 },
      { label: 'Drive out with speed', from: 1.34, to: 4.5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.7, {}], [0.8, { x: 1 }], [1.3, {}], [1.42, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 2.1]] }, { label: 'Powerslide', on: [[0.8, 1.1]] }],
    notes: [
      { from: 0, to: 0.75, text: 'Straight' },
      { from: 0.75, to: 1.1, text: 'Full steer + a SHORT powerslide' },
      { from: 1.1, to: 1.42, text: 'Release powerslide as you face out' },
      { from: 1.42, to: 4.5, text: 'Straighten up' },
    ],
  },
  'recovery-and-movement/half-flip': {
    slow: 2,
    stick: [[0, { x: 0, y: 0 }], [1.25, {}], [1.32, { y: 1 }], [1.62, {}], [1.7, { y: -1 }], [2.0, {}], [2.08, { x: -1, y: 0 }], [2.45, {}], [2.55, { x: 0 }]],
    buttons: [
      { label: 'Reverse', on: [[0, 1.3]] },
      { label: 'Jump', on: [[1.2, 1.28], [1.4, 1.48]] },
      { label: 'Air roll', on: [[2.0, 2.5]] },
      { label: 'Throttle', on: [[2.5, 3.8]] },
    ],
    notes: [
      { from: 0, to: 1.2, text: 'Reverse away from where you want to go' },
      { from: 1.2, to: 1.7, text: 'Jump, then stick back + jump = backflip' },
      { from: 1.7, to: 2.0, text: 'Snap the stick FORWARD to cancel' },
      { from: 2.0, to: 2.5, text: 'Air roll + stick sideways to flip upright' },
      { from: 2.5, to: 6, text: 'Throttle: drive away' },
    ],
  },
  'recovery-and-movement/wavedash': {
    slow: 2.5,
    stick: [[0, { x: 0, y: 0 }], [1.3, {}], [1.38, { y: 0.45 }], [1.53, {}], [1.57, { y: -1 }], [1.7, {}], [1.82, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3.3]] }, { label: 'Jump', on: [[1.0, 1.08], [1.55, 1.63]] }],
    notes: [
      { from: 1.0, to: 1.3, text: 'Tap jump for a small hop' },
      { from: 1.3, to: 1.55, text: 'Tilt back a little: nose up' },
      { from: 1.55, to: 1.7, text: 'Stick forward + jump as wheels touch' },
      { from: 1.7, to: 5, text: 'Skid away faster' },
    ],
  },
};


// ---------- backboard scenes (side view, YOUR goal on the right) ----------
const WALL_X = 600; // the backwall's face
const GOAL_TOP = GROUND - 70; // crossbar height
const ON_WALL_X = WALL_X - 12; // car center when driving on the wall

function backboardDecor() {
  let net = '';
  for (let y = GOAL_TOP + 10; y < GROUND; y += 12) net += `<line x1="${WALL_X}" x2="${W}" y1="${y}" y2="${y}" stroke="#2a3140" stroke-width="1"/>`;
  for (let x = WALL_X + 10; x < W; x += 12) net += `<line x1="${x}" x2="${x}" y1="${GOAL_TOP}" y2="${GROUND}" stroke="#2a3140" stroke-width="1"/>`;
  return `<rect x="${WALL_X}" y="0" width="${W - WALL_X}" height="${GOAL_TOP}" fill="#1c2a22"/>
    <line x1="${WALL_X}" x2="${WALL_X}" y1="0" y2="${GOAL_TOP}" stroke="${C.turfLine}" stroke-width="3"/>
    <rect x="${WALL_X}" y="${GOAL_TOP}" width="${W - WALL_X}" height="${GROUND - GOAL_TOP}" fill="#0b0f16"/>${net}
    <line x1="${WALL_X}" x2="${W}" y1="${GOAL_TOP}" y2="${GOAL_TOP}" stroke="${C.text}" stroke-width="4"/>
    <text transform="translate(${WALL_X + 24} ${GOAL_TOP / 2}) rotate(-90)" font-size="12" font-weight="700" text-anchor="middle" fill="${C.muted}" letter-spacing="2">BACKBOARD</text>
    <text x="${WALL_X + 20}" y="${GROUND - 10}" font-size="10" font-weight="700" text-anchor="middle" fill="${C.muted}">GOAL</text>`;
}

// One static picture: the whole scene, the ball's path, and the car at each
// numbered moment (faded → solid), with the step list underneath.
function sceneSteps(m) {
  const sceneH = 300;
  const H = sceneH + 16 + m.frames.length * 22;
  const parts = [ground(sceneH), m.decor === undefined ? backboardDecor() : m.decor];
  if (m.extras) parts.push(m.extras);
  if (m.ball) {
    const [a, b] = m.ballPath || [0, m.D];
    const pts = [];
    for (let t = a; t <= b + 1e-9; t += (b - a) / 60) { const p = m.ball(t); pts.push(`${r2(p.x)},${r2(p.y)}`); }
    parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${C.ball}" stroke-width="2" stroke-dasharray="3 7" opacity=".55"/>`);
  }
  m.frames.forEach((f, i) => {
    const s = m.car(f.t);
    const op = (0.45 + (0.55 * (i + 1)) / m.frames.length).toFixed(2);
    if (m.ball && f.showBall !== false) {
      const p = m.ball(f.t);
      parts.push(`<g opacity="${op}" transform="translate(${r2(p.x)} ${r2(p.y)})"><use href="#ball"/></g>`);
    }
    const boosting = m.boost && during(m.boost)(f.t);
    parts.push(`<g opacity="${op}" transform="translate(${r2(s.x)} ${r2(s.y)}) rotate(${r2(s.a)}) scale(${r2(s.sx)} ${r2(s.sy)})">${boosting ? '<use href="#flame"/>' : ''}<use href="#car"/></g>`);
    const [dx, dy] = f.badge || [0, -44];
    const bx = Math.min(W - 16, Math.max(16, s.x + dx));
    const by = Math.max(16, s.y + dy);
    parts.push(`<circle cx="${r2(bx)}" cy="${r2(by)}" r="12" fill="${C.accent}"/><text x="${r2(bx)}" y="${r2(by + 4.5)}" font-size="13" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text>`);
  });
  parts.push(`<rect x="0" y="${sceneH}" width="${W}" height="${H - sceneH}" fill="${C.bg}"/>`);
  m.frames.forEach((f, i) => {
    const y = sceneH + 22 + i * 22;
    parts.push(`<circle cx="26" cy="${y - 4}" r="9" fill="${C.accent}"/><text x="26" y="${y}" font-size="11" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text><text x="44" y="${y}" font-size="14" fill="${C.text}">${esc(f.label)}</text>`);
  });
  parts.push(`<text x="${W - 12}" y="${H - 8}" font-size="11" text-anchor="end" fill="${C.muted}">Side view · simplified illustration</text>`);
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), `${m.title}: step by step`);
}

const teammate = (x, label = 'teammate in net') => `<g opacity=".4" transform="translate(${x} ${CAR_Y}) scale(-1 1)"><use href="#car"/></g><text x="${x}" y="${CAR_Y - 34}" font-size="11" text-anchor="middle" fill="${C.ghost}">${label}</text>`;

const BACKBOARD = {
  'backboard-defense/backboard-rotation': {
    title: 'Backboard rotation',
    D: 4.5,
    car: track([
      [0, { x: 120, y: CAR_Y, a: 0 }],
      [1.4, { x: 500 }],
      [1.62, { x: 574, y: CAR_Y - 2, a: -35 }],
      [1.8, { x: ON_WALL_X, y: 232, a: -90 }],
      [2.4, { y: 168 }],
      [3.0, {}],
      [3.6, { y: 86 }, 'out'],
    ]),
    ball: track([[0, { x: 60, y: 210 }], [2.4, {}], [3.6, { x: 548, y: 76 }, 'out']]),
    ballPath: [2.4, 3.6],
    boost: [[0.2, 1.4], [3.0, 3.5]],
    extras: teammate(500),
    steps: [
      { label: 'Rotate back on the backboard side', from: 0, to: 1.6 },
      { label: 'Drive up the wall, not into the net', from: 1.6, to: 2.4 },
      { label: 'Wait on the backboard', from: 2.4, to: 3.0 },
      { label: 'Meet the shot on the wall', from: 3.0, to: 4.5 },
    ],
    frames: [
      { t: 0.8, label: 'Rotate back toward the backboard, not behind your teammate', showBall: false },
      { t: 1.62, label: 'Drive up the wall above the goal', showBall: false, badge: [-6, -52] },
      { t: 2.4, label: 'Wait on the backboard, watching the play', showBall: false, badge: [-44, 0] },
      { t: 3.6, label: 'Meet the shot on the wall before it rebounds', badge: [-44, -40] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [0.3, { x: 0.4 }], [1.3, {}], [1.5, { x: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 2.4], [3.0, 3.6]] }, { label: 'Boost', on: [[0.2, 1.4], [3.0, 3.5]] }],
      notes: [
        { from: 0, to: 1.6, text: 'Steer toward the backboard side' },
        { from: 1.6, to: 2.4, text: 'Keep throttle: drive up the wall' },
        { from: 2.4, to: 3.0, text: 'Hold position, watch the ball' },
        { from: 3.0, to: 4.5, text: 'Throttle + boost to meet it' },
      ],
    },
  },
  'backboard-defense/reading-the-rebound': {
    title: 'Reading the rebound',
    D: 4.5,
    car: track([
      [0, { x: 556, y: CAR_Y, a: 0, sx: -1 }],
      [1.9, {}],
      [2.5, { x: 440 }],
      [2.9, { x: 410, y: 200, a: 15 }, 'out'],
      [3.5, { x: 430, y: CAR_Y, a: 0 }, 'in'],
    ]),
    ball: track([
      [0, { x: 120, y: 150 }],
      [1.6, { x: 582, y: 80 }, 'out'],
      [2.9, { x: 386, y: 184 }, 'in'],
      [3.5, { x: 150, y: 110 }, 'out'],
    ]),
    ballPath: [0, 2.9],
    extras: `<text x="300" y="${GROUND + 26}" font-size="12" text-anchor="middle" fill="${C.muted}">← the opponent is coming for this rebound</text>`,
    steps: [
      { label: 'Watch the ball onto the backboard', from: 0, to: 1.6 },
      { label: 'Read the rebound, move under it', from: 1.6, to: 2.5 },
      { label: 'Jump and clear it first', from: 2.5, to: 4.5 },
    ],
    frames: [
      { t: 1.2, label: 'Stay in front of the net and watch it hit the backboard', badge: [0, -44] },
      { t: 2.4, label: 'Read where it will come down and drive under it', badge: [0, -44] },
      { t: 2.9, label: 'Jump and meet it before the opponent can', badge: [10, -50] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [2.5, {}], [2.58, { y: 0.5 }], [2.9, {}], [3.0, { y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[1.9, 2.6]] }, { label: 'Jump', on: [[2.5, 2.9]] }],
      notes: [
        { from: 0, to: 1.6, text: 'Hands steady: watch, don’t guess' },
        { from: 1.6, to: 2.5, text: 'Drive out under where it will drop' },
        { from: 2.5, to: 3.2, text: 'Jump, tilt back slightly, hit it away' },
      ],
    },
  },
  'backboard-defense/half-volley-boom': {
    title: 'The half-volley boom',
    D: 4.5,
    car: track([
      [0, { x: ON_WALL_X, y: 200, a: -90, sx: 1 }],
      [1.5, { y: 120 }],
      [1.85, {}],
      [1.95, { x: 566, y: 120 }, 'out'],
      [2.2, { x: 520, y: 96, a: -55 }],
      [3.2, { x: 520, y: CAR_Y, a: 0 }, 'in'],
    ]),
    ball: track([
      [0, { x: 150, y: 40 }],
      [1.85, { x: 582, y: 80 }],
      [2.2, { x: 548, y: 54 }],
      [2.9, { x: 250, y: -40 }, 'out'],
    ]),
    ballPath: [0.6, 2.9],
    steps: [
      { label: 'Drive up under the ball', from: 0, to: 1.85 },
      { label: 'Let it bounce off the wall, jump', from: 1.85, to: 2.0 },
      { label: 'Side flip into the underside', from: 2.0, to: 2.4 },
      { label: 'Boom: it flies out, away from goal', from: 2.4, to: 4.5 },
    ],
    frames: [
      { t: 0.2, label: 'Get directly under the ball on the wall', showBall: false, badge: [-44, 10] },
      { t: 1.92, label: 'Let it hit the wall first, then jump off', badge: [-46, 34] },
      { t: 2.2, label: 'Side flip into its underside: it booms out', badge: [-40, 46] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [1.98, {}], [2.02, { x: 1 }], [2.3, {}], [2.4, { x: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 1.85]] }, { label: 'Jump', on: [[1.85, 1.95], [2.0, 2.08]] }],
      notes: [
        { from: 0, to: 1.85, text: 'Throttle: line up under it on the wall' },
        { from: 1.85, to: 2.0, text: 'Jump off the wall after the bounce' },
        { from: 2.0, to: 2.4, text: 'Stick sideways + jump = side flip' },
        { from: 2.4, to: 4.5, text: 'Land and recover' },
      ],
    },
  },
  'backboard-defense/defending-from-the-ground': {
    title: 'Defending from the ground',
    D: 4.5,
    car: track([
      [0, { x: 556, y: CAR_Y, a: 0, sx: -1 }],
      [0.8, {}],
      [1.3, { x: 470 }],
      [1.7, { x: 440, y: 178, a: 15 }, 'out'],
      [2.4, { x: 430, y: CAR_Y, a: 0 }, 'in'],
    ]),
    ball: track([
      [0, { x: 80, y: 140 }],
      [1.7, { x: 408, y: 150 }],
      [2.4, { x: 330, y: 40 }, 'out'],
    ]),
    ballPath: [0, 1.7],
    boost: [[0.9, 1.5]],
    extras: `<path d="M408,150 L548,126" stroke="${C.ball}" stroke-width="2" stroke-dasharray="3 6" opacity=".35"/><text x="520" y="110" font-size="11" text-anchor="middle" fill="${C.ghost}">where it was going</text>`,
    steps: [
      { label: 'Read: it’s heading for your backboard', from: 0, to: 0.8 },
      { label: 'Drive out and jump early', from: 0.8, to: 1.7 },
      { label: 'Cut it off toward the corner', from: 1.7, to: 4.5 },
    ],
    frames: [
      { t: 0.6, label: 'Read it: the ball is heading for your backboard', showBall: true },
      { t: 1.25, label: 'Go early, don’t wait on the goal line', badge: [0, -48] },
      { t: 1.7, label: 'Cut it off before the wall and send it toward a corner', badge: [30, -46] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [1.35, {}], [1.42, { x: -0.7, y: 0.3 }], [1.9, {}], [2.0, { x: 0, y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0.8, 1.6]] }, { label: 'Boost', on: [[0.9, 1.5]] }, { label: 'Jump', on: [[1.3, 1.7]] }],
      notes: [
        { from: 0, to: 0.8, text: 'Read the shot’s height and speed' },
        { from: 0.8, to: 1.35, text: 'Throttle + boost out of the net' },
        { from: 1.35, to: 1.9, text: 'Jump, aim the nose toward a corner' },
        { from: 1.9, to: 4.5, text: 'Land and recover to back post' },
      ],
    },
  },
};

// View looking straight at your backwall: goal at the bottom, corners on each side.
function catchAndDumpDiagram() {
  const H = 300;
  const goalL = 230;
  const goalR = 410;
  const goalTop = 196;
  const floor = 262;
  const frames = [
    { x: 320, y: 120, a: 0, ball: [320, 92], label: 'Meet it high and take a soft first touch on the top-front of your car' },
    { x: 420, y: 112, a: 55, ball: [446, 96], label: 'Carry it along the wall with small touches' },
    { x: 545, y: 130, a: 90, ball: [586, 128], label: 'Dump it into the corner, or pass to a teammate' },
  ];
  const parts = [
    `<rect width="${W}" height="${H}" fill="#1c2a22"/>`,
    `<rect x="0" y="${floor}" width="${W}" height="${H - floor}" fill="${C.turf}"/><line x1="0" x2="${W}" y1="${floor}" y2="${floor}" stroke="${C.turfLine}" stroke-width="2"/>`,
    `<rect x="${goalL}" y="${goalTop}" width="${goalR - goalL}" height="${floor - goalTop}" fill="#0b0f16" stroke="${C.text}" stroke-width="4"/>`,
    `<text x="320" y="${goalTop + 40}" font-size="12" font-weight="700" text-anchor="middle" fill="${C.muted}">YOUR GOAL</text>`,
    `<path d="M0,0 Q40,150 0,${floor}" fill="#13201a"/><path d="M${W},0 Q${W - 40},150 ${W},${floor}" fill="#13201a"/>`,
    `<text x="22" y="40" font-size="11" font-weight="700" fill="${C.muted}">CORNER</text><text x="${W - 22}" y="40" font-size="11" font-weight="700" text-anchor="end" fill="${C.muted}">CORNER</text>`,
    `<path d="M320,92 C380,70 470,80 590,128" fill="none" stroke="${C.ball}" stroke-width="2" stroke-dasharray="3 7" opacity=".6"/>`,
  ];
  frames.forEach((f, i) => {
    const op = (0.5 + (0.5 * (i + 1)) / frames.length).toFixed(2);
    parts.push(`<g opacity="${op}" transform="translate(${f.x} ${f.y}) rotate(${f.a})"><use href="#tcar"/></g>`);
    parts.push(`<g opacity="${op}" transform="translate(${f.ball[0]} ${f.ball[1]})"><use href="#tball"/></g>`);
    parts.push(`<circle cx="${f.x - 34}" cy="${f.y + 30}" r="12" fill="${C.accent}"/><text x="${f.x - 34}" y="${f.y + 34.5}" font-size="13" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text>`);
  });
  const legendTop = H;
  const HH = H + 16 + frames.length * 22;
  parts.push(`<rect x="0" y="${legendTop}" width="${W}" height="${HH - legendTop}" fill="${C.bg}"/>`);
  frames.forEach((f, i) => {
    const y = legendTop + 22 + i * 22;
    parts.push(`<circle cx="26" cy="${y - 4}" r="9" fill="${C.accent}"/><text x="26" y="${y}" font-size="11" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text><text x="44" y="${y}" font-size="14" fill="${C.text}">${esc(f.label)}</text>`);
  });
  parts.push(`<text x="${W - 12}" y="${HH - 8}" font-size="11" text-anchor="end" fill="${C.muted}">Looking at your backwall · simplified illustration</text>`);
  return svgDoc(W, HH, DEFS_TOP, parts.join('\n'), 'Catch and dump to the corner: step by step');
}

const CATCH_AND_DUMP_INPUTS = {
  title: 'Catch and dump',
  D: 4.5,
  steps: [
    { label: 'Meet it high on the wall', from: 0, to: 1.0 },
    { label: 'Soft first touch: let it land on you', from: 1.0, to: 1.6 },
    { label: 'Carry it along the wall to the corner', from: 1.6, to: 2.8 },
    { label: 'Dump it into the corner or pass', from: 2.8, to: 4.5 },
  ],
  stick: [[0, { x: 0, y: 0 }], [1.6, {}], [1.75, { x: 0.6 }], [2.7, {}], [2.85, { x: 1 }], [3.1, {}], [3.25, { x: 0 }]],
  buttons: [{ label: 'Throttle', on: [[0, 1.0], [1.6, 3.1]] }, { label: 'Jump', on: [[2.85, 2.95]] }],
  notes: [
    { from: 0, to: 1.0, text: 'Drive up to meet it high' },
    { from: 1.0, to: 1.6, text: 'Ease off: cushion the first touch' },
    { from: 1.6, to: 2.8, text: 'Steer gently toward the corner' },
    { from: 2.8, to: 4.5, text: 'Flick it off the wall into the corner' },
  ],
};

// Overview for the first lesson: what a backboard attack looks like.
function backboardOverview() {
  const H = 300;
  const ball = track([[0, { x: 140, y: 200 }], [1, { x: 582, y: 70 }, 'out'], [2, { x: 400, y: 170 }, 'in']]);
  const pts = [];
  for (let t = 0; t <= 2.0001; t += 0.04) { const p = ball(t); pts.push(`${r2(p.x)},${r2(p.y)}`); }
  const parts = [
    ground(H), backboardDecor(),
    `<polyline points="${pts.join(' ')}" fill="none" stroke="${C.ball}" stroke-width="2.5" stroke-dasharray="4 7" opacity=".8"/>`,
    `<g transform="translate(140 200)"><use href="#ball"/></g>`,
    `<g opacity=".55" transform="translate(110 ${CAR_Y})"><use href="#car"/></g>`,
    `<text x="110" y="${GROUND + 24}" font-size="12" text-anchor="middle" fill="${C.ghost}">opponent</text>`,
    `<g transform="translate(582 70)"><circle r="22" fill="none" stroke="${C.accent}" stroke-width="2.5" stroke-dasharray="4 4"/></g>`,
    `<text x="588" y="34" font-size="13" font-weight="700" text-anchor="end" fill="${C.accent}">1. ball hits your backboard</text>`,
    `<ellipse cx="410" cy="168" rx="58" ry="34" fill="${C.accent}" opacity=".14" stroke="${C.accent}" stroke-dasharray="4 4"/>`,
    `<text x="410" y="222" font-size="13" font-weight="700" text-anchor="middle" fill="${C.accent}">2. the rebound: danger zone</text>`,
    `<text x="410" y="238" font-size="11" text-anchor="middle" fill="${C.muted}">opponents follow up here (double tap)</text>`,
    `<text x="20" y="26" font-size="15" font-weight="800" fill="${C.text}">What you're defending</text>`,
    `<text x="20" y="46" font-size="12" fill="${C.muted}">High balls at your backwall come back out fast and hard to read.</text>`,
    `<text x="${W - 12}" y="${H - 10}" font-size="11" text-anchor="end" fill="${C.muted}">Side view · simplified illustration</text>`,
  ];
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), 'A backboard attack: the ball hits your backwall and rebounds into the danger zone');
}


// ---------- intermediate courses: free air roll & shooting ----------
// View from BEHIND the car: shows roll. Wheels at the bottom (y ≈ +18).
const DEFS_REAR = `<defs><g id="rcar">
  <rect x="-36" y="-8" width="72" height="20" rx="7" fill="${C.car}" stroke="${C.carDark}" stroke-width="1.5"/>
  <path d="M-24,-8 L-17,-24 L17,-24 L24,-8 Z" fill="${C.car}" stroke="${C.carDark}" stroke-width="1.5"/>
  <path d="M-18,-10 L-13,-21 L13,-21 L18,-10 Z" fill="${C.glass}"/>
  <rect x="-33" y="-3" width="9" height="5" rx="1.5" fill="#ef4444"/><rect x="24" y="-3" width="9" height="5" rx="1.5" fill="#ef4444"/>
  <rect x="-35" y="9" width="12" height="9" rx="3" fill="#1f2229"/><rect x="23" y="9" width="12" height="9" rx="3" fill="#1f2229"/>
</g>
<marker id="ah2" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 Z" fill="${C.accent}"/></marker>
<marker id="ahg" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 Z" fill="${C.good}"/></marker>
</defs>`;
const ALL_DEFS = DEFS_SIDE + DEFS_TOP + DEFS_REAR;

function rollArrow(dir, r = 50) {
  // Arc over the top of the car; "right" = clockwise as seen from behind.
  const a1 = dir === 'right' ? -150 : -30;
  const a2 = dir === 'right' ? -30 : -150;
  const p = (a) => [r * Math.cos((a * Math.PI) / 180), r * Math.sin((a * Math.PI) / 180)];
  const [x1, y1] = p(a1);
  const [x2, y2] = p(a2);
  return `<path d="M${r2(x1)},${r2(y1)} A${r},${r} 0 0 ${dir === 'right' ? 1 : 0} ${r2(x2)},${r2(y2)}" fill="none" stroke="${C.accent}" stroke-width="3" marker-end="url(#ah2)"/>`;
}

function miniStick(x, y, st = {}) {
  const sx = st.x || 0;
  const sy = st.y || 0;
  return `<g transform="translate(${x} ${y})">
    <circle r="15" fill="#1b1f29" stroke="#2f3646"/>
    <circle cx="${r2(sx * 8)}" cy="${r2(sy * 8)}" r="6" fill="${C.accent}"/>
    ${st.ar ? `<rect x="-26" y="19" width="52" height="15" rx="7.5" fill="#f472b6"/><text y="30" font-size="9" font-weight="800" text-anchor="middle" fill="#14161c">AIR ROLL</text>` : ''}${st.arl ? `<rect x="-28" y="19" width="56" height="15" rx="7.5" fill="${INPUT_BUTTONS['Roll left']}"/><text y="30" font-size="9" font-weight="800" text-anchor="middle" fill="#14161c">ROLL LEFT</text>` : ''}
    ${st.jump ? `<rect x="-26" y="${st.ar || st.arl ? 37 : 19}" width="52" height="15" rx="7.5" fill="#38bdf8"/><text y="${st.ar || st.arl ? 48 : 30}" font-size="9" font-weight="800" text-anchor="middle" fill="#14161c">JUMP</text>` : ''}
  </g>`;
}

// Comic strip of the car seen from behind, one panel per moment.
function rollStrip(m) {
  const n = m.frames.length;
  const pw = W / n;
  const ph = 190;
  const H = ph + 64;
  const panels = m.frames.map((f, i) => {
    const px = i * pw;
    const cx = px + pw / 2;
    const cy = 104;
    const ground = f.ground ? `<rect x="${px + 4}" y="${ph - 30}" width="${pw - 8}" height="26" fill="${C.turf}"/><line x1="${px + 4}" x2="${px + pw - 4}" y1="${ph - 30}" y2="${ph - 30}" stroke="${C.turfLine}" stroke-width="2"/>` : '';
    const ball = f.ball ? `<g transform="translate(${r2(cx + f.ball[0])} ${r2(cy + f.ball[1])}) scale(.8)"><use href="#ball"/></g>` : '';
    const ballArrow = f.ballArrow !== undefined ? `<path d="M${r2(cx + (f.ball ? f.ball[0] : 0))},${r2(cy + (f.ball ? f.ball[1] : -60) - 18)} l${r2(f.ballArrow * 0.6)},-20" stroke="${C.good}" stroke-width="3" marker-end="url(#ahg)"/>` : '';
    const roof = f.roofArrow ? (() => {
      const a = ((f.roll - 90) * Math.PI) / 180;
      return `<path d="M${r2(cx + 30 * Math.cos(a))},${r2(cy + 30 * Math.sin(a))} L${r2(cx + 62 * Math.cos(a))},${r2(cy + 62 * Math.sin(a))}" stroke="${C.good}" stroke-width="3" marker-end="url(#ahg)"/>`;
    })() : '';
    const lines = wrap(f.label, Math.floor(pw / 7.4));
    return `<g>
      <rect x="${px + 4}" y="4" width="${pw - 8}" height="${ph - 8}" rx="10" fill="#151923" stroke="#2a2f3b"/>
      ${ground}${ball}${ballArrow}
      <g transform="translate(${r2(cx)} ${cy})">${f.arrow ? rollArrow(f.arrow) : ''}<g transform="rotate(${r2(f.roll || 0)})"><use href="#rcar"/></g></g>
      ${roof}
      ${f.st ? miniStick(px + pw - 30, 30, f.st) : ''}
      <circle cx="${px + 22}" cy="24" r="12" fill="${C.accent}"/>
      <text x="${px + 22}" y="28.5" font-size="13" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text>
      ${lines.map((l, j) => `<text x="${cx}" y="${ph + 18 + j * 17}" font-size="13" font-weight="${j === 0 ? 600 : 500}" text-anchor="middle" fill="${C.text}">${esc(l)}</text>`).join('')}
    </g>`;
  });
  panels.push(`<text x="${W - 10}" y="${H - 6}" font-size="10" text-anchor="end" fill="${C.muted}">View from behind the car · simplified</text>`);
  return svgDoc(W, H, ALL_DEFS, panels.join('\n'), `${m.title}: step by step`);
}

// Three panels: what the stick does with and without air roll.
function freeAirRollExplained() {
  const H = 280;
  const pw = W / 3;
  const panel = (i, title, sub, inner, st) => {
    const px = i * pw;
    return `<rect x="${px + 6}" y="6" width="${pw - 12}" height="${H - 12}" rx="12" fill="#151923" stroke="#2a2f3b"/>
      <text x="${px + pw / 2}" y="32" font-size="14" font-weight="700" text-anchor="middle" fill="${C.text}">${esc(title)}</text>
      <g transform="translate(${px + pw / 2} 120)">${inner}</g>
      ${miniStick(px + pw / 2, 192, st)}
      <text x="${px + pw / 2}" y="${H - 18}" font-size="13" font-weight="700" text-anchor="middle" fill="${C.accent}">${esc(sub)}</text>`;
  };
  const yaw = `<g opacity=".3"><use href="#tcar"/></g><g transform="rotate(35)"><use href="#tcar"/></g><path d="M-8,-44 A44,44 0 0 1 30,-30" fill="none" stroke="${C.accent}" stroke-width="3" marker-end="url(#ah2)"/><text y="-62" font-size="11" text-anchor="middle" fill="${C.muted}">seen from above</text>`;
  const roll = `<g opacity=".3"><use href="#rcar"/></g><g transform="rotate(35)"><use href="#rcar"/></g>${rollArrow('right', 48)}<text y="-62" font-size="11" text-anchor="middle" fill="${C.muted}">seen from behind</text>`;
  const pitch = `<g opacity=".3"><use href="#car"/></g><g transform="rotate(-30)"><use href="#car"/></g><path d="M50,8 A50,50 0 0 0 40,-30" fill="none" stroke="${C.accent}" stroke-width="3" marker-end="url(#ah2)"/><text y="-62" font-size="11" text-anchor="middle" fill="${C.muted}">seen from the side</text>`;
  const body = [
    panel(0, 'Stick left/right', 'turns the car (yaw)', yaw, { x: 1 }),
    panel(1, 'Hold air roll + left/right', 'rolls the car', roll, { x: 1, ar: true }),
    panel(2, 'Stick back/forward', 'tilts nose up/down (pitch)', pitch, { y: 1 }),
  ].join('\n');
  return svgDoc(W, H, ALL_DEFS, body, 'What the stick does in the air, with and without air roll');
}

// Top-down helpers (goal at the top).
function topGoal(cx = 320, w = 120) {
  return `<rect x="${cx - w / 2}" y="10" width="${w}" height="28" fill="#1b2a3a" stroke="${C.text}" stroke-width="2"/><line x1="${cx - w / 2 - 30}" x2="${cx + w / 2 + 30}" y1="38" y2="38" stroke="${C.text}" stroke-width="3"/><text x="${cx}" y="29" font-size="12" font-weight="700" text-anchor="middle" fill="${C.text}">GOAL</text>`;
}
const arrowTo = (x1, y1, x2, y2, color = C.good, dash = '') => `<path d="M${x1},${y1} L${x2},${y2}" stroke="${color}" stroke-width="3" ${dash ? `stroke-dasharray="${dash}"` : ''} marker-end="url(#${color === C.good ? 'ahg' : 'ah2'})"/>`;
const note = (x, y, t, anchor = 'start', color = C.text, size = 13, weight = 600) => `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" fill="${color}">${esc(t)}</text>`;
const badge = (x, y, n) => `<circle cx="${x}" cy="${y}" r="11" fill="${C.accent}"/><text x="${x}" y="${y + 4.5}" font-size="12" font-weight="800" text-anchor="middle" fill="#14161c">${n}</text>`;

function powerBasics() {
  const H = 320;
  const parts = [topField(H), topGoal(),
    `<path d="M150,300 L300,200" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 8" opacity=".4"/>`,
    `<g opacity=".35" transform="translate(190 273) rotate(56)"><use href="#tcar"/></g>`,
    `<g transform="translate(296 204) rotate(56)"><use href="#tcar"/></g>`,
    `<path d="M150,300 h-40 M160,288 h-46 M150,276 h-34" stroke="${C.text}" stroke-width="3" opacity=".5" stroke-linecap="round"/>`,
    `<g transform="translate(320 170)"><use href="#tball"/></g>`,
    arrowTo(320, 152, 320, 48),
    badge(118, 248, 1), note(134, 252, 'Speed into the ball (yours + the ball’s)'),
    badge(390, 196, 2), note(406, 200, 'Hit it with your nose or front corner'),
    badge(390, 106, 3), note(406, 110, 'Flip direction = shot direction'),
    note(W - 12, H - 10, 'View from above · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'What makes a powerful shot');
}

function contactPoints() {
  const H = 300;
  const pw = W / 3;
  const scene = (i, offset, label) => {
    const px = i * pw;
    const cx = px + pw / 2;
    const bx = cx;
    const by = 150;
    const carX = bx + offset;
    const dir = -offset * 2.2;
    return `<g>
      <rect x="${px + 6}" y="6" width="${pw - 12}" height="${H - 12}" rx="12" fill="${C.turf}" stroke="#2a2f3b"/>
      <rect x="${cx - 40}" y="14" width="80" height="20" fill="#1b2a3a" stroke="${C.text}"/><text x="${cx}" y="28" font-size="10" font-weight="700" text-anchor="middle" fill="${C.text}">GOAL</text>
      <g transform="translate(${bx} ${by})"><use href="#tball"/></g>
      <g transform="translate(${carX} ${by + 37})"><use href="#tcar"/></g>
      ${arrowTo(bx, by - 18, bx + dir, 52)}
      <circle cx="${bx + offset * 0.55}" cy="${by + 13}" r="4" fill="${C.accent}"/>
      ${note(cx, H - 40, label, 'middle', C.text, 13, 700)}
    </g>`;
  };
  const body = [
    scene(0, -14, 'Hit its left side → goes right'),
    scene(1, 0, 'Hit dead center → straight'),
    scene(2, 14, 'Hit its right side → goes left'),
    note(W - 12, H - 14, 'View from above · simplified', 'end', C.muted, 10, 400),
  ].join('\n');
  return svgDoc(W, H, ALL_DEFS, body, 'Where you hit the ball decides where it goes');
}

function turnShot() {
  const H = 320;
  const parts = [topField(H), topGoal(),
    `<path d="M320,300 L320,150" stroke="${C.ball}" stroke-width="2" stroke-dasharray="3 7" opacity=".6"/>`,
    `<g opacity=".35" transform="translate(320 270)"><use href="#tball"/></g>`,
    `<g opacity=".35" transform="translate(262 292)"><use href="#tcar"/></g>`,
    `<g opacity=".6" transform="translate(262 232) rotate(-6)"><use href="#tcar"/></g>`,
    `<path d="M262,292 C262,220 270,190 305,168" fill="none" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 8" opacity=".5"/>`,
    `<g transform="translate(298 176) rotate(48)"><use href="#tcar"/></g>`,
    `<g transform="translate(320 150)"><use href="#tball"/></g>`,
    arrowTo(326, 134, 360, 48),
    badge(232, 300, 1), note(150, 304, 'Stay close', 'start'),
    badge(232, 230, 2), note(70, 234, 'Drift to one side', 'start'),
    badge(272, 160, 3), note(120, 150, 'Turn into it — no flip', 'start'),
    note(380, 110, 'nose or corner hits it', 'start', C.good, 12, 700),
    note(W - 12, H - 10, 'View from above · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'The ground power shot (turn shot): step by step');
}

function aimWithRoll() {
  const H = 320;
  const parts = [topField(H),
    `<rect x="200" y="10" width="240" height="28" fill="#1b2a3a" stroke="${C.text}" stroke-width="2"/><line x1="170" x2="470" y1="38" y2="38" stroke="${C.text}" stroke-width="3"/>`,
    `<g opacity=".7" transform="translate(320 58) rotate(180)"><use href="#tcar"/></g>`, note(320, 116, 'defender', 'middle', C.ghost, 11, 400),
    `<g transform="translate(320 230)"><use href="#tball"/></g>`,
    arrowTo(320, 212, 220, 30, C.good, '6 6'), arrowTo(320, 212, 290, 30, C.good), arrowTo(320, 212, 420, 30, C.good, '6 6'),
    note(150, 140, 'big roll right →', 'start', C.text, 12), note(150, 156, 'far left', 'start', C.good, 12, 700),
    note(250, 190, 'slight roll:', 'end', C.text, 12), note(250, 206, 'near the middle', 'end', C.good, 12, 700),
    note(470, 140, '← big roll left', 'end', C.text, 12), note(470, 156, 'far right', 'end', C.good, 12, 700),
    note(320, 300, 'Rolling right aims left of the defender; rolling left aims right. More roll = further to that side.', 'middle', C.muted, 12, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'Aiming your shot with air roll (view from above)');
}

function redirectDiagram() {
  const H = 320;
  const parts = [topField(H), topGoal(),
    `<path d="M610,250 C520,210 420,180 330,160" fill="none" stroke="${C.ball}" stroke-width="2" stroke-dasharray="3 7" opacity=".7"/>`,
    `<g opacity=".4" transform="translate(560 230)"><use href="#tball"/></g>`, note(600, 290, 'pass', 'end', C.ghost, 12, 400),
    `<g transform="translate(330 160)"><use href="#tball"/></g>`,
    `<g opacity=".35" transform="translate(300 290) rotate(-10)"><use href="#tcar"/></g>`,
    `<g transform="translate(318 196) rotate(-20)"><use href="#tcar"/></g>`,
    arrowTo(330, 142, 320, 48),
    badge(74, 296, 1), note(90, 300, 'Read the pass, take off early', 'start', C.text, 12),
    badge(74, 192, 2), note(90, 196, 'Air roll to angle your car', 'start', C.text, 12),
    badge(372, 150, 3), note(392, 132, 'The angle of your car', 'start', C.text, 12), note(392, 148, 'sends it at the goal', 'start', C.good, 12, 700),
    note(W - 12, H - 10, 'View from above · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'Air roll redirects: step by step');
}

// Side-view strips for the power shots (reuse sideSteps).
const SHOT_MOVES = {
  'shooting-and-power-shooting/bounce-powershot': {
    title: 'The bounce power shot',
    D: 3,
    car: track([
      [0, { x: 60, y: CAR_Y, a: 0 }],
      [1.4, { x: 330 }],
      [1.6, { x: 360, y: 236, a: -5 }, 'out'],
      [1.75, { x: 385, y: 228, a: 25 }],
    ]),
    ball: track([[0, { x: 470, y: 110 }], [1.0, { x: 440, y: BALL_Y }, 'in'], [1.75, { x: 425, y: 212 }, 'out']]),
    boost: [[0.4, 1.5]],
    frames: [
      { t: 0.95, label: 'Read the bounce, drive to meet it' },
      { t: 1.6, label: 'Jump as it comes up' },
      { t: 1.75, label: 'Flip into it: nose or corner' },
    ],
  },
  'shooting-and-power-shooting/aerial-powershot': {
    title: 'The aerial power shot',
    D: 3,
    car: track([
      [0, { x: 80, y: CAR_Y, a: 0 }],
      [1.0, { x: 220 }],
      [1.3, { x: 250, y: 215, a: -35 }, 'out'],
      [2.4, { x: 400, y: 110, a: -30 }],
      [2.55, { x: 425, y: 104, a: 20 }],
    ]),
    ball: track([[0, { x: 560, y: 60 }], [2.55, { x: 466, y: 86 }]]),
    boost: [[1.3, 2.5]],
    frames: [
      { t: 1.2, label: 'Line it up, then jump' },
      { t: 2.0, label: 'Boost to meet it' },
      { t: 2.55, label: 'Flip toward goal as you hit it' },
    ],
  },
};

const ROLL_STRIPS = {
  'free-air-roll/rolling-control': { title: 'Rolling control', frames: [
    { roll: 0, ground: true, st: { ar: true, jump: true }, label: 'Jump, then hold air roll' },
    { roll: -90, arrow: 'left', st: { x: -1, ar: true }, label: 'Stick left: it rolls left' },
    { roll: -180, arrow: 'left', st: { x: -1, ar: true }, label: 'Keep rolling: upside down' },
    { roll: -320, arrow: 'left', st: { x: -0.4, ar: true }, label: 'Ease off as the wheels come round' },
    { roll: -360, ground: true, st: {}, label: 'Center the stick: stop level' },
  ] },
  'free-air-roll/stop-on-an-angle': { title: 'Stopping on an angle', frames: [
    { roll: 0, st: { ar: true }, label: 'Start level, hold air roll' },
    { roll: -90, arrow: 'left', st: { x: -1, ar: true }, label: 'Tap left: stop at 90°' },
    { roll: -180, arrow: 'left', st: { x: -1, ar: true }, label: 'Tap again: stop upside down' },
    { roll: 0, arrow: 'right', st: { x: 1, ar: true }, label: 'Roll back right to level' },
  ] },
  'free-air-roll/roll-to-steer': { title: 'Roll, then pitch, to steer', frames: [
    { roll: 0, ball: [62, 14], st: { y: 1 }, label: 'The ball is off to your right' },
    { roll: 90, arrow: 'right', ball: [62, 14], st: { x: 1, ar: true }, label: 'Air roll right 90°' },
    { roll: 90, roofArrow: true, ball: [62, 14], st: { y: 1 }, label: 'Stick back: the nose swings toward it' },
  ] },
  'shooting-with-free-air-roll/roll-and-aim': { title: 'Roll changes where the ball goes', frames: [
    { roll: -30, ball: [0, -52], ballArrow: 40, st: { x: -1, ar: true }, label: 'Roll left → ball goes right' },
    { roll: 0, ball: [0, -52], ballArrow: 0, st: {}, label: 'Level → straight' },
    { roll: 30, ball: [0, -52], ballArrow: -40, st: { x: 1, ar: true }, label: 'Roll right → ball goes left' },
  ] },
  'shooting-with-free-air-roll/air-roll-shot': { title: 'The air roll shot', frames: [
    { roll: 0, ground: true, ball: [0, -52], st: { jump: true }, label: 'Jump toward the ball' },
    { roll: -35, arrow: 'left', ball: [0, -52], st: { x: -0.6, ar: true }, label: 'Air roll a little: line up a front corner' },
    { roll: -35, ball: [0, -52], ballArrow: 34, st: { x: 0.7, y: -0.7, jump: true }, label: 'Dodge diagonally: the corner hits it' },
  ] },
};

const INTERMEDIATE_INPUTS = {
  'free-air-roll/rolling-control': { title: 'Rolling control', D: 5, slow: 1.5,
    steps: [
      { label: 'Jump', from: 0.3, to: 0.6 },
      { label: 'Hold air roll + stick left', from: 0.6, to: 3.0 },
      { label: 'Ease off to stop level', from: 3.0, to: 3.6 },
      { label: 'Land on your wheels', from: 3.6, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.8, {}], [0.9, { x: -1 }], [3.0, {}], [3.3, { x: 0 }]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55]] }, { label: 'Air roll', on: [[0.6, 3.6]] }],
    notes: [
      { from: 0.3, to: 0.6, text: 'Jump (hold it for height)' },
      { from: 0.6, to: 3.0, text: 'Air roll held: left/right now ROLLS' },
      { from: 3.0, to: 3.6, text: 'Center the stick to stop the roll' },
      { from: 3.6, to: 5, text: 'Wheels down, land and drive' },
    ] },
  'free-air-roll/stop-on-an-angle': { title: 'Stopping on an angle', D: 6, slow: 1.5,
    steps: [
      { label: 'Roll left to 90° and stop', from: 1.0, to: 2.4 },
      { label: 'Roll to upside down and stop', from: 2.4, to: 3.8 },
      { label: 'Roll back to level', from: 3.8, to: 6 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.0, {}], [1.05, { x: -1 }], [1.55, {}], [1.6, { x: 0 }], [2.4, {}], [2.45, { x: -1 }], [2.95, {}], [3.0, { x: 0 }], [3.8, {}], [3.85, { x: 1 }], [4.95, {}], [5.0, { x: 0 }]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55]] }, { label: 'Air roll', on: [[0.6, 5.2]] }],
    notes: [
      { from: 1.0, to: 1.6, text: 'Short tap left: a quarter roll' },
      { from: 1.6, to: 2.4, text: 'Stick centered: it stays at 90°' },
      { from: 2.4, to: 3.8, text: 'Another tap: now upside down' },
      { from: 3.8, to: 5.2, text: 'Hold right to roll back level' },
    ] },
  'free-air-roll/roll-to-steer': { title: 'Roll, then pitch, to steer', D: 5, slow: 1.5,
    steps: [
      { label: 'Take off toward the ball', from: 0.3, to: 1.2 },
      { label: 'Air roll right 90°', from: 1.2, to: 1.8 },
      { label: 'Stick back: nose swings to it', from: 1.9, to: 3.0 },
      { label: 'Boost into the ball', from: 3.0, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.35, { y: 1 }], [1.1, {}], [1.2, { y: 0 }], [1.25, { x: 1 }], [1.75, {}], [1.85, { x: 0 }], [1.95, { y: 1 }], [2.9, {}], [3.0, { y: 0 }]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55], [0.65, 0.75]] }, { label: 'Boost', on: [[0.3, 3.6]] }, { label: 'Air roll', on: [[1.2, 1.8]] }],
    notes: [
      { from: 0.3, to: 1.2, text: 'Aerial up as normal' },
      { from: 1.2, to: 1.8, text: 'Air roll + right: a quarter roll' },
      { from: 1.9, to: 3.0, text: 'Pitch (stick back) now turns you right' },
      { from: 3.0, to: 5, text: 'Keep boosting at the ball' },
    ] },
  'shooting-and-power-shooting/ground-shots': { title: 'Ground shots', D: 4,
    steps: [
      { label: 'Line up behind the ball', from: 0, to: 1.2 },
      { label: 'Drive through it', from: 1.2, to: 2.0 },
      { label: 'Follow through', from: 2.0, to: 4 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.4, { x: 0.3 }], [1.1, {}], [1.2, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 2.4]] }, { label: 'Boost', on: [[0.8, 2.0]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Steer to hit the side you want' },
      { from: 1.2, to: 2.0, text: 'Throttle + boost through the ball' },
      { from: 2.0, to: 4, text: 'Keep driving: don’t brake into it' },
    ] },
  'shooting-and-power-shooting/turn-powershot': { title: 'The turn shot', D: 4.5,
    steps: [
      { label: 'Stay close to the ball', from: 0, to: 0.6 },
      { label: 'Drift to one side', from: 0.6, to: 1.4 },
      { label: 'Turn into it', from: 1.4, to: 2.3 },
      { label: 'No flip: recover fast', from: 2.3, to: 4.5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.6, {}], [0.7, { x: -0.4 }], [1.2, {}], [1.4, { x: 1 }], [2.2, {}], [2.3, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3]] }, { label: 'Boost', on: [[1.4, 2.4]] }],
    notes: [
      { from: 0, to: 0.6, text: 'Drive alongside the rolling ball' },
      { from: 0.6, to: 1.4, text: 'Slight steer away to make space' },
      { from: 1.4, to: 2.3, text: 'Hard turn + boost into the ball' },
      { from: 2.3, to: 4.5, text: 'You’re still on the ground: chase it' },
    ] },
  'shooting-and-power-shooting/bounce-powershot': { title: 'The bounce power shot', D: 3, slow: 2,
    steps: [
      { label: 'Read the bounce', from: 0, to: 1.0 },
      { label: 'Drive to meet it', from: 1.0, to: 1.55 },
      { label: 'Jump as it comes up', from: 1.55, to: 1.7 },
      { label: 'Diagonal flip into it', from: 1.7, to: 3 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.66, {}], [1.7, { x: 0.7, y: -0.7 }], [1.95, {}], [2.0, { x: 0, y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 1.7]] }, { label: 'Boost', on: [[0.4, 1.5]] }, { label: 'Jump', on: [[1.55, 1.62], [1.72, 1.8]] }],
    notes: [
      { from: 0, to: 1.0, text: 'Watch where it will land' },
      { from: 1.0, to: 1.55, text: 'Get there as it bounces up' },
      { from: 1.55, to: 1.7, text: 'Quick jump right as you meet it' },
      { from: 1.7, to: 3, text: 'Stick diagonal + jump = flip into it' },
    ] },
  'shooting-and-power-shooting/aerial-powershot': { title: 'The aerial power shot', D: 3.2, slow: 1.5,
    steps: [
      { label: 'Line it up and jump', from: 0, to: 1.25 },
      { label: 'Boost to meet it', from: 1.25, to: 2.48 },
      { label: 'Flip toward goal on contact', from: 2.48, to: 3.2 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.05, {}], [1.1, { y: 1 }], [1.5, {}], [1.55, { y: 0.3 }], [2.45, {}], [2.48, { y: -1 }], [2.75, {}], [2.8, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 1.0]] }, { label: 'Jump', on: [[1.0, 1.25], [2.5, 2.58]] }, { label: 'Boost', on: [[1.25, 2.5]] }],
    notes: [
      { from: 0, to: 1.25, text: 'Face the goal, then take off' },
      { from: 1.25, to: 2.48, text: 'Boost and aim the nose at the ball' },
      { from: 2.48, to: 3.2, text: 'Stick forward + jump as you hit it' },
    ] },
  'shooting-with-free-air-roll/air-roll-shot': { title: 'The air roll shot', D: 3, slow: 2,
    steps: [
      { label: 'Jump toward the ball', from: 0.5, to: 0.8 },
      { label: 'Air roll a little', from: 0.8, to: 1.45 },
      { label: 'Diagonal dodge into it', from: 1.45, to: 1.8 },
      { label: 'Front corner sends it', from: 1.8, to: 3 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.82, {}], [0.88, { x: -0.6 }], [1.4, {}], [1.46, { x: 0.7, y: -0.7 }], [1.7, {}], [1.76, { x: 0, y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 0.5]] }, { label: 'Jump', on: [[0.5, 0.7], [1.5, 1.58]] }, { label: 'Air roll', on: [[0.8, 1.45]] }],
    notes: [
      { from: 0.5, to: 0.8, text: 'Jump at the ball' },
      { from: 0.8, to: 1.45, text: 'Air roll + stick: a small roll only' },
      { from: 1.45, to: 1.8, text: 'Diagonal + jump: dodge, don’t front flip' },
      { from: 1.8, to: 3, text: 'Land and follow the shot' },
    ] },
  'shooting-with-free-air-roll/aim-with-roll': { title: 'Aiming with roll', D: 4.5, slow: 1.5,
    steps: [
      { label: 'Aerial toward the ball', from: 0.3, to: 1.6 },
      { label: 'Roll right: a little or a lot', from: 1.6, to: 2.1 },
      { label: 'Hit it: the ball goes left', from: 2.1, to: 4.5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.35, { y: 1 }], [1.0, {}], [1.1, { y: 0.3 }], [1.6, { y: 0.3 }], [1.65, { x: 1, y: 0 }], [2.05, {}], [2.1, { x: 0 }]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55], [0.65, 0.75]] }, { label: 'Boost', on: [[0.3, 2.6]] }, { label: 'Air roll', on: [[1.6, 2.1]] }],
    notes: [
      { from: 0.3, to: 1.6, text: 'Aerial up to the ball' },
      { from: 1.6, to: 2.1, text: 'Air roll + right: more roll = more angle' },
      { from: 2.1, to: 4.5, text: 'The ball goes left of the defender' },
    ] },
  'shooting-with-free-air-roll/air-roll-redirects': { title: 'Air roll redirects', D: 4.5, slow: 1.5,
    steps: [
      { label: 'Read the pass, take off early', from: 0.3, to: 1.5 },
      { label: 'Air roll to angle your car', from: 1.5, to: 2.3 },
      { label: 'Meet it: your angle aims it', from: 2.3, to: 4.5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.35, { y: 1 }], [1.0, {}], [1.1, { y: 0.3 }], [1.5, {}], [1.55, { x: -0.7, y: 0 }], [2.25, {}], [2.3, { x: 0 }]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55], [0.65, 0.75]] }, { label: 'Boost', on: [[0.3, 2.7]] }, { label: 'Air roll', on: [[1.5, 2.3]] }],
    notes: [
      { from: 0.3, to: 1.5, text: 'Go early to meet the pass' },
      { from: 1.5, to: 2.3, text: 'Air roll to face your car at the goal' },
      { from: 2.3, to: 4.5, text: 'Hold the angle through the touch' },
    ] },
};

// ---------- directional air roll ----------
// Three panels: free air roll vs the Air Roll Left button vs roll + stick.
function directionalAirRollExplained() {
  const H = 280;
  const pw = W / 3;
  const panel = (i, title, sub, inner, st) => {
    const px = i * pw;
    return `<rect x="${px + 6}" y="6" width="${pw - 12}" height="${H - 12}" rx="12" fill="#151923" stroke="#2a2f3b"/>
      <text x="${px + pw / 2}" y="32" font-size="14" font-weight="700" text-anchor="middle" fill="${C.text}">${esc(title)}</text>
      <g transform="translate(${px + pw / 2} 120)">${inner}</g>
      ${miniStick(px + pw / 2, 192, st)}
      <text x="${px + pw / 2}" y="${H - 18}" font-size="13" font-weight="700" text-anchor="middle" fill="${C.accent}">${esc(sub)}</text>`;
  };
  const free = `<g opacity=".3"><use href="#rcar"/></g><g transform="rotate(35)"><use href="#rcar"/></g>${rollArrow('right', 48)}<text y="-62" font-size="11" text-anchor="middle" fill="${C.muted}">stick picks the way</text>`;
  const left = `<g opacity=".3"><use href="#rcar"/></g><g transform="rotate(-35)"><use href="#rcar"/></g>${rollArrow('left', 48)}<text y="-62" font-size="11" text-anchor="middle" fill="${C.muted}">always the same way</text>`;
  const both = `<g opacity=".3"><use href="#rcar"/></g><g transform="rotate(-35)"><use href="#rcar"/></g>${rollArrow('left', 48)}<path d="M0,-6 L0,-40" stroke="${C.good}" stroke-width="3" marker-end="url(#ahg)" transform="rotate(-35)"/><text y="-62" font-size="11" text-anchor="middle" fill="${C.muted}">roll + steer together</text>`;
  const body = [
    panel(0, 'Free air roll', 'button + stick left/right', free, { x: 1, ar: true }),
    panel(1, 'Air Roll Left button', 'stick stays free', left, { arl: true }),
    panel(2, 'Roll Left + stick', 'roll and aim at once', both, { y: 1, arl: true }),
  ].join('\n');
  return svgDoc(W, H, ALL_DEFS, body, 'Free air roll compared with the directional Air Roll Left button');
}

const DAR_STRIPS = {
  'directional-air-roll/steady-roll': { title: 'A steady roll', frames: [
    { roll: 0, ground: true, st: { jump: true }, label: 'Jump, then hold Roll Left' },
    { roll: -90, arrow: 'left', st: { arl: true }, label: 'It rolls left by itself' },
    { roll: -200, arrow: 'left', st: { arl: true }, label: 'Same speed all the way round' },
    { roll: -360, ground: true, st: {}, label: 'Let go as the wheels come down' },
  ] },
  'directional-air-roll/steer-while-rolling': { title: 'Steer while rolling', frames: [
    { roll: 0, arrow: 'left', ball: [-64, 14], st: { arl: true }, label: 'Ball to your left: keep rolling' },
    { roll: -90, roofArrow: true, ball: [-64, 14], st: { y: 1, arl: true }, label: 'Roof faces the ball: pull back' },
    { roll: -150, ball: [-66, 34], st: { arl: true }, label: 'Ease off and boost into it' },
  ] },
  'directional-air-roll/tornado-spin': { title: 'The tornado spin', frames: [
    { roll: 0, st: { arl: true }, label: 'In the air, hold Roll Left' },
    { roll: -60, arrow: 'left', st: { x: 1, arl: true }, label: 'Add stick right: the opposite way' },
    { roll: -200, arrow: 'left', st: { x: 1, arl: true }, label: 'It spins in place, like a drill' },
    { roll: -360, st: {}, label: 'Let go of both to stop' },
  ] },
};

const DAR_INPUTS = {
  'directional-air-roll/steady-roll': { title: 'A steady roll', D: 5, slow: 1.5,
    steps: [
      { label: 'Jump', from: 0.3, to: 0.6 },
      { label: 'Hold Roll Left, stick centered', from: 0.6, to: 3.0 },
      { label: 'Let go when wheels face down', from: 3.0, to: 3.6 },
      { label: 'Land and drive away', from: 3.6, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [5, {}]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55], [0.65, 0.75]] }, { label: 'Roll left', on: [[0.6, 3.0]] }, { label: 'Throttle', on: [[3.6, 5]] }],
    notes: [
      { from: 0.3, to: 0.6, text: 'Double jump for extra air time' },
      { from: 0.6, to: 3.0, text: 'One button: no stick needed to roll' },
      { from: 3.0, to: 3.6, text: 'Release Roll Left to stop the roll' },
      { from: 3.6, to: 5, text: 'Wheels down, drive away' },
    ] },
  'directional-air-roll/steer-while-rolling': { title: 'Steer while rolling', D: 5, slow: 1.5,
    steps: [
      { label: 'Take off, start rolling', from: 0.3, to: 1.4 },
      { label: 'Roof faces target: pull back', from: 1.4, to: 1.9 },
      { label: 'Keep rolling, pull back again', from: 2.5, to: 3.0 },
      { label: 'Boost into the ball', from: 3.0, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.35, { y: 1 }], [0.9, {}], [1.0, { y: 0 }], [1.4, {}], [1.45, { y: 1 }], [1.85, {}], [1.9, { y: 0 }], [2.5, {}], [2.55, { y: 1 }], [2.95, {}], [3.0, { y: 0 }]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55], [0.65, 0.75]] }, { label: 'Boost', on: [[0.3, 1.0], [3.0, 3.8]] }, { label: 'Roll left', on: [[1.0, 3.8]] }],
    notes: [
      { from: 0.3, to: 1.4, text: 'Aerial up, then hold Roll Left' },
      { from: 1.4, to: 1.9, text: 'Pull back while your roof faces the ball' },
      { from: 1.9, to: 2.5, text: 'Stick centered while you roll round' },
      { from: 2.5, to: 3.0, text: 'Roof faces it again: pull back again' },
      { from: 3.0, to: 5, text: 'Nose on target: boost' },
    ] },
  'directional-air-roll/tornado-spin': { title: 'The tornado spin', D: 5, slow: 1.5,
    steps: [
      { label: 'Jump and boost up', from: 0.3, to: 1.0 },
      { label: 'Hold Roll Left', from: 1.0, to: 1.3 },
      { label: 'Add stick right and hold both', from: 1.3, to: 3.6 },
      { label: 'Let go of both together', from: 3.6, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.35, { y: 1 }], [0.9, {}], [1.0, { y: 0 }], [1.3, {}], [1.4, { x: 1 }], [3.55, {}], [3.65, { x: 0 }]],
    buttons: [{ label: 'Jump', on: [[0.3, 0.55], [0.65, 0.75]] }, { label: 'Boost', on: [[0.3, 1.0]] }, { label: 'Roll left', on: [[1.0, 3.6]] }],
    notes: [
      { from: 0.3, to: 1.0, text: 'Get some height first' },
      { from: 1.0, to: 1.3, text: 'Start the roll' },
      { from: 1.3, to: 3.6, text: 'Stick right against a left roll = spin' },
      { from: 3.6, to: 5, text: 'Release together, then recover' },
    ] },
};

// ---------- small pad pathing (top-down pitch, real pad layout) ----------
// Field coordinates in Unreal units: X across (±4096), Y along (±5120).
// Drawn sideways: your goal on the left, theirs on the right.
const FS = 0.0527;
const FX0 = 50;
const FY0 = 24;
const px = (X, Y) => [r2(FX0 + (Y + 5120) * FS), r2(FY0 + (X + 4096) * FS)];
const PITCH_BOTTOM = FY0 + 8192 * FS;
const SMALL_PADS = [
  [0, -4240], [-1792, -4184], [1792, -4184], [-940, -3308], [940, -3308], [0, -2816], [-3584, -2484], [3584, -2484],
  [-1788, -2300], [1788, -2300], [-2048, -1036], [0, -1024], [2048, -1036], [-1024, 0], [1024, 0], [-2048, 1036],
  [0, 1024], [2048, 1036], [-1788, 2300], [1788, 2300], [-3584, 2484], [3584, 2484], [0, 2816], [-940, 3310],
  [940, 3308], [-1792, 4184], [1792, 4184], [0, 4240],
];
const BIG_PADS = [[-3072, -4096], [3072, -4096], [-3584, 0], [3584, 0], [-3072, 4096], [3072, 4096]];

function pitch(hot = []) {
  const isHot = (p) => hot.some((q) => q[0] === p[0] && q[1] === p[1]);
  const outline = [[-2944, -5120], [-4096, -3968], [-4096, 3968], [-2944, 5120], [2944, 5120], [4096, 3968], [4096, -3968], [2944, -5120]]
    .map(([X, Y]) => px(X, Y).join(',')).join(' ');
  const [mx] = px(0, 0);
  const [cx, cy] = px(0, 0);
  const goal = (Y, label, color) => {
    const [gx0, gy0] = px(-893, Y);
    const [, gy1] = px(893, Y);
    const depth = 880 * FS;
    const x = Y < 0 ? gx0 - depth : gx0;
    return `<rect x="${r2(x)}" y="${gy0}" width="${r2(depth)}" height="${r2(gy1 - gy0)}" fill="${color}" opacity=".35" stroke="${C.text}" stroke-width="1.5"/>
      <text transform="translate(${r2(x + depth / 2 + 4)} ${r2((gy0 + gy1) / 2)}) rotate(-90)" font-size="10" font-weight="700" text-anchor="middle" fill="${C.text}">${esc(label)}</text>`;
  };
  const pads = [
    ...SMALL_PADS.map((p) => { const [x, y] = px(...p); return isHot(p) ? `<circle cx="${x}" cy="${y}" r="6" fill="#ffd166" stroke="#14161c" stroke-width="1.5"/>` : `<circle cx="${x}" cy="${y}" r="4" fill="#ffd166" opacity=".55"/>`; }),
    ...BIG_PADS.map((p) => { const [x, y] = px(...p); return `<circle cx="${x}" cy="${y}" r="10" fill="${C.accent}" opacity="${isHot(p) ? 1 : 0.7}"/><circle cx="${x}" cy="${y}" r="4" fill="#ffd166"/>`; }),
  ];
  return `<polygon points="${outline}" fill="${C.turf}" stroke="${C.turfLine}" stroke-width="2"/>
    <line x1="${mx}" x2="${mx}" y1="${FY0}" y2="${r2(PITCH_BOTTOM)}" stroke="${C.turfLine}" stroke-width="1.5"/>
    <circle cx="${cx}" cy="${cy}" r="${r2(1000 * FS)}" fill="none" stroke="${C.turfLine}" stroke-width="1.5"/>
    ${goal(-5120, 'YOUR GOAL', C.car)}${goal(5120, 'THEIR GOAL', C.accent)}
    ${pads.join('')}`;
}

const pathLine = (pts, color = C.good, dash = '') => {
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${px(...p).join(',')}`).join(' ');
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" ${dash ? `stroke-dasharray="${dash}"` : ''} marker-end="url(#${color === C.good ? 'ahg' : 'ah2'})"/>`;
};
const topCar = (X, Y, dirDeg, op = 1) => { const [x, y] = px(X, Y); return `<g opacity="${op}" transform="translate(${x} ${y}) rotate(${dirDeg}) scale(.8)"><use href="#tcar"/></g>`; };
const topBall = (X, Y) => { const [x, y] = px(X, Y); return `<g transform="translate(${x} ${y}) scale(.8)"><use href="#tball"/></g>`; };
const fieldBadge = (X, Y, n, dx = 0, dy = 0) => { const [x, y] = px(X, Y); return badge(r2(x + dx), r2(y + dy), n); };

// Numbered notes under the pitch.
function pitchNotes(lines, y0 = PITCH_BOTTOM + 30) {
  return lines.map((t, i) => `${badge(28, r2(y0 + i * 24 - 4), i + 1)}${note(46, r2(y0 + i * 24), t, 'start', C.text, 13, 500)}`).join('');
}

function smallPadsMap() {
  const H = Math.ceil(PITCH_BOTTOM + 70);
  const y = PITCH_BOTTOM + 30;
  const parts = [pitch(),
    `<circle cx="30" cy="${r2(y - 4)}" r="5" fill="#ffd166"/>`, note(44, r2(y), 'Small pad: +12 boost (28 on the field)', 'start', C.text, 13, 500),
    `<circle cx="340" cy="${r2(y - 4)}" r="9" fill="${C.accent}"/><circle cx="340" cy="${r2(y - 4)}" r="3.5" fill="#ffd166"/>`, note(356, r2(y), 'Big pad: fills you to 100 (6)', 'start', C.text, 13, 500),
    note(W - 12, H - 8, 'View from above · real pad layout, simplified', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'Where the boost pads are on a standard field');
}

const CENTER_LANE = [[0, -4240], [0, -2816], [0, -1024], [0, 1024], [0, 2816], [0, 4240]];
const SIDE_LANE = [[-1792, -4184], [-1788, -2300], [-2048, -1036], [-2048, 1036], [-1788, 2300], [-1792, 4184]];
const mirror = (lane) => lane.map(([X, Y]) => [-X, Y]);

function padLanesDiagram() {
  const lanes = [CENTER_LANE, SIDE_LANE, mirror(SIDE_LANE)];
  const H = Math.ceil(PITCH_BOTTOM + 96);
  const parts = [pitch(lanes.flat()),
    ...lanes.map((l) => pathLine([[l[0][0], l[0][1] - 300], ...l.slice(1, -1), [l[5][0], l[5][1] + 200]])),
    fieldBadge(0, -4240, 1, -16, -16), fieldBadge(-1792, -4184, 2, -16, -16), fieldBadge(1792, -4184, 3, -16, 16),
    pitchNotes(['Center lane: 6 small pads in a straight line = 72 boost', 'Left lane: 6 pads, goal to goal', 'Right lane: the same on the other side']),
    note(W - 12, H - 8, 'View from above · simplified', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'The three pad lanes: step by step');
}

function rotateBackDiagram() {
  const route = [[1600, 3400], [1788, 2300], [1024, 0], [0, -1024], [-940, -3308], [-760, -4600]];
  const hot = [[1788, 2300], [1024, 0], [0, -1024], [-940, -3308]];
  const H = Math.ceil(PITCH_BOTTOM + 96);
  const parts = [pitch(hot),
    pathLine([[1600, 3400], [2600, 1200], [3200, -2400], [3072, -3900]], C.accent, '6 8'),
    pathLine(route),
    topBall(3000, 4400),
    topCar(1600, 3400, -90, 0.5), topCar(-760, -4600, -90),
    fieldBadge(1600, 3400, 1, 0, -22), fieldBadge(0, -1024, 2, 0, -18), fieldBadge(-760, -4600, 3, 0, -24),
    note(...px(2500, -1500), 'swinging wide for the corner', 'middle', C.accent, 11, 600),
    pitchNotes(['Your touch is done: turn back toward your own goal', 'Drive through the small pads on the way (4 pads = 48 boost)', 'Arrive at the back post, the post farther from the ball']),
    note(W - 12, H - 8, 'View from above · simplified', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'Rotating back through small pads: step by step');
}

function stayStockedDiagram() {
  const hot = [[-2048, 1036], [-2048, -1036], [-1788, -2300]];
  const H = Math.ceil(PITCH_BOTTOM + 120);
  const parts = [pitch(hot),
    pathLine([[-1500, 1500], [-2900, -3900]], C.accent, '6 8'),
    pathLine([[-1500, 1500], ...hot, [-1100, -3300]]),
    topBall(900, 2000),
    topCar(-1500, 1500, -90),
    fieldBadge(-1500, 1500, 1, 0, 26), fieldBadge(-2048, -1036, 2, 0, 20), fieldBadge(-1100, -3300, 3, 0, 22),
    pitchNotes(['Low on boost after a challenge: head back', 'Drive through the 3 small pads already on your way (+36)', 'Back in position with enough boost to make a play']),
    `<path d="M30,${r2(PITCH_BOTTOM + 98)} h22" stroke="${C.accent}" stroke-width="3" stroke-dasharray="6 8"/>`,
    note(60, r2(PITCH_BOTTOM + 102), 'The corner big pad: more boost, but you arrive late', 'start', C.muted, 12, 500),
    note(W - 12, H - 8, 'View from above · simplified', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, ALL_DEFS, parts.join('\n'), 'Staying stocked with small pads: step by step');
}

const PATHING_INPUTS = {
  'small-pad-pathing/pad-lanes': { title: 'Driving a pad lane', D: 5, slow: 1,
    steps: [
      { label: 'Line up with the first pad', from: 0, to: 1.0 },
      { label: 'Small steers: pad to pad', from: 1.0, to: 3.0 },
      { label: 'Flip forward for speed, no boost', from: 3.0, to: 3.8 },
      { label: 'Next pad, keep the line', from: 3.8, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.2, { x: 0.5 }], [0.8, {}], [1.0, { x: 0 }], [1.6, { x: -0.25 }], [2.0, { x: 0 }], [2.5, { x: 0.25 }], [2.9, { x: 0 }], [3.05, { y: -1 }], [3.4, {}], [3.5, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 5]] }, { label: 'Jump', on: [[3.0, 3.1], [3.2, 3.28]] }],
    notes: [
      { from: 0, to: 1.0, text: 'Point the car down the lane' },
      { from: 1.0, to: 3.0, text: 'Tiny corrections only' },
      { from: 3.0, to: 3.8, text: 'Jump, then stick forward + jump' },
      { from: 3.8, to: 5, text: 'Boost button untouched the whole way' },
    ] },
  'small-pad-pathing/rotate-back': { title: 'Rotating back through pads', D: 5, slow: 1,
    steps: [
      { label: 'Turn back after your touch', from: 0, to: 1.2 },
      { label: 'Steer onto the pad line', from: 1.2, to: 2.4 },
      { label: 'Drive through the pads', from: 2.4, to: 4.0 },
      { label: 'Stop at the back post', from: 4.0, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.2, { x: 1 }], [1.0, {}], [1.2, { x: 0 }], [1.6, { x: -0.4 }], [2.2, {}], [2.4, { x: 0 }], [3.0, { x: 0.2 }], [3.4, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 4.2]] }, { label: 'Powerslide', on: [[0.3, 0.6]] }, { label: 'Boost', on: [[1.2, 1.8]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Full steer + short powerslide to turn' },
      { from: 1.2, to: 2.4, text: 'A short boost to get up to speed' },
      { from: 2.4, to: 4.0, text: 'Steer through the pads, not around' },
      { from: 4.0, to: 5, text: 'Ease off at the back post' },
    ] },
  'small-pad-pathing/stay-stocked': { title: 'Staying stocked', D: 5, slow: 1,
    steps: [
      { label: 'Check your boost number', from: 0, to: 1.0 },
      { label: 'Steer through the nearest small pads', from: 1.0, to: 3.2 },
      { label: 'Back in position, boost saved', from: 3.2, to: 5 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.0, {}], [1.2, { x: 0.35 }], [1.8, {}], [2.0, { x: -0.3 }], [2.6, {}], [2.8, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 4.0]] }],
    notes: [
      { from: 0, to: 1.0, text: 'Under 30? Plan your next 2 pads' },
      { from: 1.0, to: 3.2, text: 'Small steers to clip each pad' },
      { from: 3.2, to: 5, text: 'No boost held when you can’t reach the ball' },
    ] },
};

// ---------- air dribbling ----------
function wallDecor() {
  return `<rect x="${WALL_X}" y="0" width="${W - WALL_X}" height="${GROUND}" fill="#1c2a22"/>
    <line x1="${WALL_X}" x2="${WALL_X}" y1="0" y2="${GROUND}" stroke="${C.turfLine}" stroke-width="3"/>
    <text transform="translate(${WALL_X + 22} ${GROUND / 2}) rotate(-90)" font-size="12" font-weight="700" text-anchor="middle" fill="${C.muted}" letter-spacing="2">WALL</text>`;
}

function airDribbleExplained() {
  const H = 300;
  const carX = 250;
  const carY = 175;
  const parts = [ground(H),
    `<path d="M120,${CAR_Y} C170,240 210,210 ${carX},${carY}" fill="none" stroke="${C.muted}" stroke-width="2" stroke-dasharray="3 7"/>`,
    `<g transform="translate(${carX} ${carY}) rotate(-50)"><use href="#flame"/><use href="#car"/></g>`,
    `<g transform="translate(${carX + 36} ${carY - 52})"><use href="#ball"/></g>`,
    `<path d="M${carX + 64},${carY - 92} C${carX + 110},${carY - 150} ${carX + 170},${carY - 160} ${carX + 230},${carY - 140}" fill="none" stroke="${C.ball}" stroke-width="2" stroke-dasharray="3 7" opacity=".6"/>`,
    badge(carX + 80, carY - 40, 1), note(carX + 96, carY - 36, 'The ball sits on your nose', 'start', C.text, 13),
    badge(60, 150, 2), note(76, 154, 'Short boost taps', 'start', C.text, 13), note(76, 172, 'keep you under it', 'start', C.text, 13),
    badge(410, 70, 3), note(426, 74, 'Small stick moves steer it', 'start', C.text, 13),
    note(426, 92, 'toward the goal', 'start', C.good, 13, 700),
    note(W - 12, H - 10, 'Side view · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, DEFS_SIDE + DEFS_REAR, parts.join('\n'), 'What an air dribble is');
}

// Side-view strips (sideSteps): ball rides just ahead of the car's nose.
const AIR_MOVES = {
  'air-dribbling/carry-the-ball': {
    title: 'Carrying the ball in the air',
    D: 4,
    camTop: 112,
    car: track([
      [0, { x: 80, y: CAR_Y, a: 0 }],
      [0.6, { x: 160 }],
      [1.0, { x: 200, y: 214, a: -40 }, 'out'],
      [2.0, { x: 270, y: 150, a: -50 }],
      [3.0, { x: 340, y: 92, a: -52 }],
      [4.0, { x: 410, y: 40, a: -50 }],
    ]),
    ball: track([
      [0, { x: 190, y: 90 }],
      [1.0, { x: 232, y: 162 }, 'in'],
      [2.0, { x: 302, y: 98 }],
      [3.0, { x: 372, y: 40 }],
      [4.0, { x: 442, y: -12 }],
    ]),
    boost: [[1.0, 1.25], [1.6, 1.85], [2.2, 2.45], [2.8, 3.05]],
    frames: [
      { t: 0.95, label: 'Jump to meet it, nose up' },
      { t: 1.7, label: 'Tap boost: a soft touch' },
      { t: 2.9, label: 'Stay under it, tap again' },
    ],
  },
  'air-dribbling/ground-to-air': {
    title: 'Ground to air dribble',
    D: 4,
    camTop: 112,
    car: track([
      [0, { x: 120, y: CAR_Y, a: 0 }],
      [1.0, { x: 240 }],
      [1.3, { x: 262, y: 228, a: -20 }, 'out'],
      [1.6, { x: 280, y: 200, a: -45 }, 'out'],
      [2.6, { x: 330, y: 130, a: -55 }],
      [3.6, { x: 380, y: 70, a: -55 }],
    ]),
    ball: track([
      [0, { x: 124, y: CAR_Y - 40 }],
      [1.0, { x: 244 }],
      [1.3, { x: 280, y: 160 }, 'out'],
      [1.6, { x: 300, y: 130 }, 'out'],
      [2.6, { x: 352, y: 82 }],
      [3.6, { x: 402, y: 22 }],
    ]),
    boost: [[1.5, 1.8], [2.3, 2.55], [3.2, 3.45]],
    frames: [
      { t: 0.6, label: 'Ball on your roof, slow' },
      { t: 1.3, label: 'Jump: it pops off' },
      { t: 1.6, label: 'Jump again, nose up' },
      { t: 2.5, label: 'Boost taps: touch it softly' },
    ],
  },
};

const AIR_SCENES = {
  'air-dribbling/wall-to-air': {
    title: 'Wall to air dribble',
    D: 4,
    decor: wallDecor(),
    car: track([
      [0, { x: 220, y: CAR_Y, a: 0 }],
      [1.2, { x: 540 }],
      [1.5, { x: ON_WALL_X, y: 226, a: -90 }],
      [2.2, { y: 150 }],
      [2.6, { x: 548, y: 130, a: -100 }, 'out'],
      [3.2, { x: 505, y: 95, a: -80 }],
    ]),
    ball: track([
      [0, { x: 330, y: BALL_Y }],
      [1.2, { x: 570, y: BALL_Y }],
      [1.4, { x: 582, y: 210 }],
      [2.2, { x: 582, y: 104 }, 'out'],
      [2.6, { x: 556, y: 72 }],
      [3.2, { x: 522, y: 40 }],
    ]),
    ballPath: [0, 3.2],
    boost: [[0.4, 1.2], [2.5, 2.7], [3.0, 3.2]],
    frames: [
      { t: 0.8, label: 'Roll the ball toward the wall, softly', badge: [0, -46] },
      { t: 1.9, label: 'Follow it up the wall, just under it', badge: [-46, 0] },
      { t: 2.6, label: 'Jump off the wall as it starts to fall away', badge: [-58, 30] },
      { t: 3.2, label: 'First touch with your nose, then boost taps', badge: [-50, 10] },
    ],
    steps: [
      { label: 'Roll the ball to the wall', from: 0, to: 1.4 },
      { label: 'Follow it up the wall', from: 1.4, to: 2.5 },
      { label: 'Jump off the wall', from: 2.5, to: 2.7 },
      { label: 'Nose touch, boost taps', from: 2.7, to: 4 },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [1.4, {}], [1.5, { y: 0.3 }], [2.1, {}], [2.2, { y: 0 }], [2.5, {}], [2.6, { y: 0.5 }], [3.0, {}], [3.1, { y: 0.2 }]],
      buttons: [{ label: 'Throttle', on: [[0, 2.5]] }, { label: 'Boost', on: [[0.4, 1.2], [2.5, 2.7], [3.0, 3.2]] }, { label: 'Jump', on: [[2.5, 2.65]] }],
      notes: [
        { from: 0, to: 1.4, text: 'Push the ball to the wall: not too hard' },
        { from: 1.4, to: 2.5, text: 'Drive up the wall under it' },
        { from: 2.5, to: 2.7, text: 'Jump off + a tap of boost' },
        { from: 2.7, to: 4, text: 'Nose to the ball, small boost taps' },
      ],
    },
  },
  'air-dribbling/finish-the-dribble': {
    title: 'Finishing the air dribble',
    D: 4,
    car: track([
      [0, { x: 230, y: 170, a: -50 }],
      [1.4, { x: 340, y: 120, a: -40 }],
      [2.4, { x: 450, y: 100, a: -25 }],
      [2.8, { x: 500, y: 100, a: -15 }],
    ]),
    ball: track([
      [0, { x: 264, y: 122 }],
      [1.4, { x: 380, y: 80 }],
      [2.4, { x: 494, y: 72 }],
      [2.8, { x: 540, y: 78 }],
      [3.4, { x: 626, y: 222 }, 'in'],
    ]),
    ballPath: [0, 3.4],
    extras: `<g opacity=".4" transform="translate(560 ${CAR_Y}) scale(-1 1)"><use href="#car"/></g><text x="560" y="${CAR_Y - 34}" font-size="11" text-anchor="middle" fill="${C.ghost}">defender</text>`,
    boost: [[0.3, 0.5], [0.9, 1.1], [2.2, 2.8]],
    frames: [
      { t: 0, label: 'Carry it toward the goal with soft touches', badge: [-40, 0] },
      { t: 1.4, label: 'Look at the defender: are they jumping?', badge: [-40, 10] },
      { t: 2.8, label: 'Last touch: hold boost through the ball', badge: [-10, 44] },
    ],
    steps: [
      { label: 'Carry it with soft touches', from: 0, to: 1.4 },
      { label: 'Aim the nose at the net', from: 1.4, to: 2.2 },
      { label: 'Hold boost through the ball', from: 2.2, to: 2.8 },
      { label: 'Land and follow up', from: 2.8, to: 4 },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [0.2, { y: 0.3 }], [1.2, {}], [1.4, { y: -0.2 }], [2.2, {}], [2.3, { y: -0.4 }], [2.8, {}], [3.0, { y: 0 }]],
      buttons: [{ label: 'Boost', on: [[0.3, 0.5], [0.9, 1.1], [2.2, 2.8]] }],
      notes: [
        { from: 0, to: 1.4, text: 'Taps of boost, nose under the ball' },
        { from: 1.4, to: 2.2, text: 'Ease the nose forward: aim at the net' },
        { from: 2.2, to: 2.8, text: 'Hold boost: push it past the defender' },
        { from: 2.8, to: 4, text: 'Let go and land' },
      ],
    },
  },
};

const AIR_INPUTS = {
  'air-dribbling/carry-the-ball': { title: 'Carrying the ball in the air', D: 4, slow: 1.5,
    steps: [
      { label: 'Jump, nose up', from: 0.6, to: 1.0 },
      { label: 'Tap boost: soft touch', from: 1.0, to: 1.85 },
      { label: 'Stay under it, tap again', from: 1.85, to: 4 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.6, {}], [0.7, { y: 1 }], [1.0, {}], [1.1, { y: 0.25 }], [2.0, { x: 0.15, y: 0.3 }], [3.0, { x: -0.1, y: 0.2 }], [4, { x: 0, y: 0.25 }]],
    buttons: [{ label: 'Throttle', on: [[0, 0.6]] }, { label: 'Jump', on: [[0.6, 0.85], [0.92, 1.0]] }, { label: 'Boost', on: [[1.0, 1.25], [1.6, 1.85], [2.2, 2.45], [2.8, 3.05]] }],
    notes: [
      { from: 0.6, to: 1.0, text: 'Double jump, pull back' },
      { from: 1.0, to: 1.85, text: 'Boost in short taps, not held' },
      { from: 1.85, to: 4, text: 'Tiny stick moves keep the ball centered' },
    ] },
  'air-dribbling/ground-to-air': { title: 'Ground to air dribble', D: 4, slow: 1.5,
    steps: [
      { label: 'Ball on your roof, slow', from: 0, to: 1.2 },
      { label: 'Jump: it pops up', from: 1.2, to: 1.5 },
      { label: 'Jump again, nose up', from: 1.5, to: 1.8 },
      { label: 'Boost taps: touch softly', from: 1.8, to: 4 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.5, {}], [1.55, { y: 1 }], [1.9, {}], [2.0, { y: 0.3 }]],
    buttons: [{ label: 'Throttle', on: [[0, 1.2]] }, { label: 'Jump', on: [[1.2, 1.4], [1.55, 1.63]] }, { label: 'Boost', on: [[1.5, 1.8], [2.3, 2.55], [3.2, 3.45]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Slow, steady speed, ball on top' },
      { from: 1.2, to: 1.5, text: 'Jump: the ball pops off your roof' },
      { from: 1.5, to: 1.8, text: 'Second jump with stick back' },
      { from: 1.8, to: 4, text: 'Taps of boost to meet it gently' },
    ] },
};

// ---------- five more courses: double taps, pinches, flip resets, wave dashes, demos ----------

// A red opponent car (view from above) and a demo burst.
const DEFS_TOP_RED = `<defs><g id="tcarRed">
  <rect x="-13" y="-22" width="26" height="44" rx="6" fill="#ef4444" stroke="#991b1b" stroke-width="1.5"/>
  <path d="M-10,-10 L10,-10 L8,-2 L-8,-2 Z" fill="${C.glass}"/>
  <rect x="-9" y="6" width="18" height="8" rx="2" fill="#991b1b"/>
</g></defs>`;
const NEW_DEFS = ALL_DEFS + DEFS_TOP_RED;
function burst(x, y, r = 30) {
  const pts = [];
  for (let i = 0; i < 16; i++) {
    const rr = i % 2 ? r * 0.45 : r;
    const a = (i * Math.PI) / 8;
    pts.push(`${r2(x + rr * Math.cos(a))},${r2(y + rr * Math.sin(a))}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="#ffd166" stroke="${C.accent}" stroke-width="2.5"/>`;
}
// Supersonic trail behind a top-down car at (x, y) turned by a degrees.
function trail(x, y, a, len = 70) {
  return `<g transform="translate(${x} ${y}) rotate(${a})"><path d="M-7,22 L-4,${22 + len} M7,22 L4,${22 + len}" stroke="${C.accent}" stroke-width="5" stroke-linecap="round" opacity=".75"/><path d="M0,22 L0,${22 + len * 0.7}" stroke="#ffd166" stroke-width="3" stroke-linecap="round" opacity=".8"/></g>`;
}
const tCar = (x, y, a = 0, op = 1, id = 'tcar') => `<g opacity="${op}" transform="translate(${x} ${y}) rotate(${a})"><use href="#${id}"/></g>`;
const sideCar = (x, y, a = 0, op = 1, flame = false) => `<g opacity="${op}" transform="translate(${x} ${y}) rotate(${a})">${flame ? '<use href="#flame"/>' : ''}<use href="#car"/></g>`;
const sideBall = (x, y, op = 1) => `<g opacity="${op}" transform="translate(${x} ${y})"><use href="#ball"/></g>`;
const dashed = (pts, color = C.ball, op = 0.6) => `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="3 7" opacity="${op}"/>`;

// Static top-down picture with numbered moments and a step list underneath.
function topSteps(m) {
  const sceneH = 320;
  const H = sceneH + 16 + m.labels.length * 22;
  const parts = [topField(sceneH)];
  if (m.goal) parts.push(topGoal());
  parts.push(m.body);
  m.badges.forEach(([x, y], i) => parts.push(badge(x, y, i + 1)));
  parts.push(`<rect x="0" y="${sceneH}" width="${W}" height="${H - sceneH}" fill="${C.bg}"/>`);
  m.labels.forEach((l, i) => {
    const y = sceneH + 22 + i * 22;
    parts.push(`<circle cx="26" cy="${y - 4}" r="9" fill="${C.accent}"/><text x="26" y="${y}" font-size="11" font-weight="800" text-anchor="middle" fill="#14161c">${i + 1}</text><text x="44" y="${y}" font-size="14" fill="${C.text}">${esc(l)}</text>`);
  });
  parts.push(note(W - 12, H - 8, 'View from above · simplified illustration', 'end', C.muted, 11, 400));
  return svgDoc(W, H, NEW_DEFS, parts.join('\n'), `${m.title}: step by step`);
}

// --- overview diagrams (read-first units) ---
function backboardReadsExplained() {
  const H = 300;
  const parts = [ground(H), backboardDecor(),
    dashed([[150, 214], [300, 150], [450, 104], [582, 70]], C.ball, 0.8),
    dashed([[582, 70], [520, 104], [470, 150], [440, 210]], C.accent, 0.9),
    sideBall(150, 214),
    `<g transform="translate(582 70)"><circle r="22" fill="none" stroke="${C.accent}" stroke-width="2.5" stroke-dasharray="4 4"/></g>`,
    `<path d="M560,52 L590,40 M560,88 L590,100" stroke="${C.muted}" stroke-width="1.5"/>`,
    sideCar(330, CAR_Y, 0, 0.9),
    `<ellipse cx="440" cy="206" rx="46" ry="24" fill="${C.good}" opacity=".14" stroke="${C.good}" stroke-dasharray="4 4"/>`,
    badge(548, 36, 1), badge(530, 132, 2), badge(388, 206, 3),
    badge(30, 82, 1), note(46, 86, 'Angle in = angle out: it comes back like a mirror', 'start', C.text, 13, 600),
    badge(30, 108, 2), note(46, 112, 'It comes off slower and lower than it went in', 'start', C.text, 13, 600),
    badge(30, 134, 3), note(46, 138, 'Be where it drops: that is your next touch', 'start', C.good, 13, 700),
    note(20, 26, 'Reading the backboard', 'start', C.text, 15, 800),
    note(20, 46, 'Watch the ball hit the wall, then go.', 'start', C.muted, 12, 400),
    note(W - 12, H - 10, 'Side view · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), 'How the ball comes off the backboard');
}

function pinchExplained() {
  const H = 300;
  const parts = [ground(H), wallDecor(),
    dashed([[582, 214], [540, 160], [480, 110], [420, 80]], C.good, 0.9),
    sideCar(533, CAR_Y, 0, 1, true),
    `<path d="M460,232 h-34 M462,244 h-46 M460,256 h-30" stroke="${C.text}" stroke-width="3" stroke-linecap="round" opacity=".6"/>`,
    sideBall(582, BALL_Y),
    `<path d="M566,226 l-10,-12 M574,222 l-4,-16 M592,222 l4,-16" stroke="#ffd166" stroke-width="3" stroke-linecap="round"/>`,
    badge(268, 178, 1), note(284, 182, 'Ball trapped between', 'start', C.text, 13, 700), note(284, 200, 'your car and the wall (or floor)', 'start', C.text, 13, 500),
    badge(210, 118, 2), note(226, 122, 'Squeezed: it fires off fast', 'start', C.good, 13, 700),
    badge(46, 236, 3), note(62, 240, 'Arrive at full speed, nose first', 'start', C.text, 13, 600),
    note(20, 26, 'What a pinch is', 'start', C.text, 15, 800),
    note(20, 46, 'Two surfaces squeeze the ball at once.', 'start', C.muted, 12, 400),
    note(W - 12, H - 10, 'Side view · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), 'What a pinch is');
}

function flipResetExplained() {
  const H = 300;
  const cx = 290;
  const cy = 176;
  const parts = [ground(H),
    dashed([[110, CAR_Y], [170, 220], [230, 196], [cx, cy]], C.muted, 0.8),
    sideCar(cx, cy, 180, 1, false),
    sideBall(cx + 2, cy - 34),
    `<circle cx="${cx - 23}" cy="${cy - 14}" r="5" fill="${C.good}"/><circle cx="${cx + 24}" cy="${cy - 14}" r="5" fill="${C.good}"/>`,
    `<path d="M${cx - 50},${cy - 34} l-14,-6 M${cx + 50},${cy - 34} l14,-6 M${cx - 46},${cy - 50} l-10,-12 M${cx + 46},${cy - 50} l10,-12" stroke="#ffd166" stroke-width="3" stroke-linecap="round"/>`,
    badge(370, 120, 1), note(386, 116, 'All four wheels touch the ball', 'start', C.text, 13, 700), note(386, 134, '(the car is upside down under it)', 'start', C.muted, 12, 400),
    badge(370, 170, 2), note(386, 174, 'You get your flip back', 'start', C.good, 13, 700),
    badge(370, 210, 3), note(386, 214, 'Later: flip into the ball for a shot', 'start', C.text, 13, 600),
    note(20, 26, 'What a flip reset is', 'start', C.text, 15, 800),
    note(20, 46, 'Touching the ball with your wheels counts like landing.', 'start', C.muted, 12, 400),
    note(W - 12, H - 10, 'Side view · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), 'What a flip reset is');
}

function waveDashExplained() {
  const H = 280;
  const pw = W / 3;
  const panel = (i, title, sub, inner) => {
    const px = i * pw;
    return `<rect x="${px + 6}" y="6" width="${pw - 12}" height="${H - 12}" rx="12" fill="#151923" stroke="#2a2f3b"/>
      <text x="${px + pw / 2}" y="32" font-size="14" font-weight="700" text-anchor="middle" fill="${C.text}">${esc(title)}</text>
      <rect x="${px + 7}" y="196" width="${pw - 14}" height="${H - 203 - 40}" fill="${C.turf}"/><line x1="${px + 7}" x2="${px + pw - 7}" y1="196" y2="196" stroke="${C.turfLine}" stroke-width="2"/>
      <g transform="translate(${px} 0)">${inner}</g>
      <text x="${px + pw / 2}" y="${H - 20}" font-size="12" font-weight="700" text-anchor="middle" fill="${C.accent}">${esc(sub)}</text>`;
  };
  const dust = (x, y) => `<g fill="#6b7280"><circle cx="${x - 10}" cy="${y - 4}" r="6" opacity=".6"/><circle cx="${x}" cy="${y - 8}" r="8" opacity=".5"/><circle cx="${x + 10}" cy="${y - 3}" r="5" opacity=".6"/></g>`;
  const lines = (x, y) => `<path d="M${x},${y - 18} h-26 M${x + 2},${y - 8} h-34 M${x},${y + 2} h-22" stroke="${C.text}" stroke-width="3" stroke-linecap="round" opacity=".6"/>`;
  const k = 0.75;
  const car = (x, y, a, op = 1) => `<g opacity="${op}" transform="translate(${x} ${y}) scale(${k}) rotate(${a})"><use href="#car"/></g>`;
  const body = [
    panel(0, 'Landing', 'keep your speed', `${dashed([[40, 70], [80, 120], [100, 170]], C.muted, 0.7)}${car(60, 92, 20, 0.4)}${dust(96, 196)}${car(128, 187, 0)}${lines(90, 187)}`),
    panel(1, 'Off the wall', 'come down fast', `<rect x="${pw - 34}" y="40" width="27" height="156" fill="#1c2a22"/><line x1="${pw - 34}" x2="${pw - 34}" y1="40" y2="196" stroke="${C.turfLine}" stroke-width="3"/>${car(pw - 46, 90, -90, 0.4)}${dashed([[pw - 50, 110], [pw - 80, 160], [pw - 100, 186]], C.muted, 0.7)}${dust(pw - 90, 196)}${car(pw - 130, 187, 0)}<g transform="translate(${pw - 130} 187) scale(-1 1)">${lines(-28, 0)}</g>`),
    panel(2, 'Into a shot', 'hit it harder', `${car(54, 187, 0)}${lines(26, 187)}${dust(36, 196)}<g transform="translate(150 178) scale(.8)"><use href="#ball"/></g>${arrowTo(90, 160, 136, 160, C.good)}`),
  ].join('\n');
  return svgDoc(W, H, ALL_DEFS, body, 'Where wave dashes help: landing, off the wall, into shots');
}

function demoExplained() {
  const H = 336;
  const parts = [topField(H), `<line x1="320" x2="320" y1="0" y2="${H}" stroke="${C.bg}" stroke-width="6"/>`,
    note(160, 28, 'Bump', 'middle', C.text, 15, 700), note(160, 46, 'not supersonic', 'middle', C.muted, 12, 400),
    note(480, 28, 'Demolition', 'middle', C.text, 15, 700), note(480, 46, 'supersonic + front of your car', 'middle', C.muted, 12, 400),
    tCar(160, 236, 0), `<path d="M160,212 L160,176" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 6" opacity=".5"/>`,
    tCar(170, 140, 90, 0.4, 'tcarRed'), tCar(240, 112, 120, 1, 'tcarRed'), arrowTo(192, 132, 222, 118),
    note(160, 318, 'They fly away but stay in the game', 'middle', C.text, 12, 600),
    trail(480, 236, 0, 36), tCar(480, 236, 0), `<path d="M480,212 L480,176" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 6" opacity=".5"/>`,
    burst(480, 140, 34), tCar(480, 140, 90, 0.35, 'tcarRed'),
    note(530, 128, 'out for', 'start', C.accent, 12, 700), note(530, 144, '3 seconds', 'start', C.accent, 12, 700),
    note(480, 318, 'They respawn back at their goal', 'middle', C.text, 12, 600),
    note(W - 12, H - 6, 'View from above · simplified', 'end', C.muted, 10, 400),
  ];
  return svgDoc(W, H, NEW_DEFS, parts.join('\n'), 'A bump and a demolition');
}

// --- step pictures: side-view scenes (sceneSteps) ---
const FIVE_SCENES = {
  'double-taps/follow-your-shot': {
    title: 'Follow your shot off the backboard',
    D: 3.4,
    car: track([
      [0, { x: 120, y: CAR_Y, a: 0 }],
      [1.0, { x: 220 }],
      [1.2, { x: 250, y: 228, a: -15 }, 'out'],
      [1.6, { x: 280, y: CAR_Y, a: 0 }, 'in'],
      [2.6, { x: 440 }],
      [2.9, { x: 462, y: 206, a: -22 }, 'out'],
    ]),
    ball: track([
      [0, { x: 292, y: 212 }],
      [1.2, {}],
      [2.0, { x: 582, y: 90 }, 'out'],
      [2.9, { x: 500, y: 176 }, 'in'],
      [3.4, { x: 600, y: 150 }, 'out'],
    ]),
    ballPath: [1.2, 2.9],
    boost: [[0.3, 1.0]],
    steps: [
      { label: 'Shoot it high at the backboard', from: 0, to: 1.3 },
      { label: 'Land and watch it hit', from: 1.3, to: 2.0 },
      { label: 'Drive to where it will drop', from: 2.0, to: 2.6 },
      { label: 'Jump and meet it', from: 2.6, to: 3.4 },
    ],
    frames: [
      { t: 1.2, label: 'Shoot it high at their backboard', badge: [-30, -44] },
      { t: 2.0, label: 'Watch it hit, then drive to where it will drop', badge: [-10, -44] },
      { t: 2.9, label: 'Jump and meet it before the defender does', badge: [-44, -10] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [1.1, {}], [1.15, { y: 0.4 }], [1.3, {}], [1.4, { y: 0 }], [2.7, {}], [2.75, { y: 0.5 }], [2.95, {}], [3.05, { y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 1.1], [1.6, 2.7]] }, { label: 'Boost', on: [[0.3, 1.0]] }, { label: 'Jump', on: [[1.1, 1.25], [2.7, 2.9]] }],
      notes: [
        { from: 0, to: 1.3, text: 'Boost in, jump, hit it high' },
        { from: 1.3, to: 2.0, text: 'Hands steady: watch it hit' },
        { from: 2.0, to: 2.7, text: 'Throttle to the drop spot' },
        { from: 2.7, to: 3.4, text: 'Jump, tilt back a little, hit it' },
      ],
    },
  },
  'double-taps/double-tap': {
    title: 'The double tap',
    D: 3.2,
    car: track([
      [0, { x: 300, y: CAR_Y, a: 0 }],
      [0.4, { x: 320, y: 210, a: -45 }, 'out'],
      [1.4, { x: 400, y: 130, a: -35 }],
      [1.9, { x: 455, y: 126, a: -20 }],
      [2.4, { x: 500, y: 135, a: -5 }],
      [2.8, { x: 530, y: 170, a: 10 }],
    ]),
    ball: track([
      [0, { x: 340, y: 60 }],
      [1.4, { x: 438, y: 104 }],
      [1.9, { x: 582, y: 70 }, 'out'],
      [2.4, { x: 540, y: 122 }],
      [2.9, { x: 618, y: 226 }, 'in'],
    ]),
    ballPath: [1.4, 2.9],
    boost: [[0.3, 1.4], [1.9, 2.3]],
    steps: [
      { label: 'Fast aerial up with the ball', from: 0, to: 1.3 },
      { label: 'First touch: into the backboard', from: 1.3, to: 1.6 },
      { label: 'Stay on its path, read the bounce', from: 1.6, to: 2.3 },
      { label: 'Second touch: down into the net', from: 2.3, to: 3.2 },
    ],
    frames: [
      { t: 0.4, label: 'Fast aerial up toward the ball', showBall: false, badge: [-10, -50] },
      { t: 1.4, label: 'First touch: push it into the backboard', badge: [-44, 10] },
      { t: 1.9, label: 'Stay on the ball’s path while it hits the wall', badge: [0, -46] },
      { t: 2.4, label: 'Second touch: hit it down under the crossbar', badge: [10, 46] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [0.05, { y: 1 }], [0.5, {}], [0.6, { y: 0.3 }], [1.4, {}], [1.5, { y: 0 }], [2.25, {}], [2.35, { y: -0.4 }], [2.5, {}], [2.6, { y: 0 }]],
      buttons: [{ label: 'Jump', on: [[0, 0.2], [0.3, 0.38]] }, { label: 'Boost', on: [[0.3, 1.4], [1.9, 2.3]] }],
      notes: [
        { from: 0, to: 0.6, text: 'Fast aerial: jump, stick back, jump' },
        { from: 0.6, to: 1.5, text: 'Aim your nose at the ball' },
        { from: 1.5, to: 2.3, text: 'Short boost: follow the ball’s path' },
        { from: 2.3, to: 3.2, text: 'Nose down: hit it toward the net' },
      ],
    },
  },
  'double-taps/wall-bounces': {
    title: 'Reading wall bounces',
    D: 3.4,
    decor: wallDecor(),
    car: track([
      [0, { x: 300, y: CAR_Y, a: 0 }],
      [1.5, {}],
      [2.3, { x: 430 }],
      [2.6, { x: 452, y: 206, a: -25 }, 'out'],
    ]),
    ball: track([
      [0, { x: 120, y: 180 }],
      [1.3, { x: 582, y: 70 }, 'out'],
      [2.6, { x: 492, y: 172 }, 'in'],
      [3.2, { x: 250, y: 80 }, 'out'],
    ]),
    ballPath: [0, 2.6],
    steps: [
      { label: 'Watch its speed and height', from: 0, to: 1.3 },
      { label: 'It bounces back like a mirror', from: 1.3, to: 1.6 },
      { label: 'Move under where it will drop', from: 1.6, to: 2.4 },
      { label: 'Jump and hit it back out', from: 2.4, to: 3.4 },
    ],
    frames: [
      { t: 0.8, label: 'Watch how fast and high it flies at the wall', badge: [100, -170] },
      { t: 1.3, label: 'It comes off at the mirror angle, a bit slower', showBall: true, badge: [256, -136] },
      { t: 2.2, label: 'Move under where it will drop, don’t chase it', showBall: false, badge: [0, -44] },
      { t: 2.6, label: 'Jump and hit it back out', badge: [-46, 0] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [2.4, {}], [2.45, { y: 0.5 }], [2.65, {}], [2.75, { y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[1.6, 2.4]] }, { label: 'Jump', on: [[2.4, 2.6]] }],
      notes: [
        { from: 0, to: 1.6, text: 'Don’t move yet: watch it hit' },
        { from: 1.6, to: 2.4, text: 'Throttle to the drop spot' },
        { from: 2.4, to: 3.4, text: 'Jump, tilt back, hit it away' },
      ],
    },
  },
  'pinches/wall-pinch': {
    title: 'The wall pinch',
    D: 3,
    decor: wallDecor(),
    car: track([
      [0, { x: 150, y: CAR_Y, a: 0 }],
      [1.6, { x: 528 }],
      [1.75, { x: 540 }],
    ]),
    ball: track([
      [0, { x: 330, y: BALL_Y }],
      [1.6, { x: 570 }],
      [1.75, { x: 582 }],
      [2.6, { x: 330, y: 30 }, 'out'],
    ]),
    ballPath: [0, 2.6],
    boost: [[0.2, 1.75]],
    steps: [
      { label: 'Ball rolling into the wall', from: 0, to: 1.0 },
      { label: 'Full speed behind it', from: 1.0, to: 1.6 },
      { label: 'Hit it as it touches the wall', from: 1.6, to: 1.8 },
      { label: 'Pinched: it fires off the wall', from: 1.8, to: 3 },
    ],
    frames: [
      { t: 0.5, label: 'Ball rolling into the wall, you right behind it', badge: [0, -44] },
      { t: 1.3, label: 'Full boost: you need lots of speed', badge: [0, -44] },
      { t: 1.75, label: 'Hit it with your nose right as it touches the wall', badge: [-30, -50] },
      { t: 2.3, label: 'Squeezed between you and the wall: it fires out', showBall: true, badge: [-180, -160] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [0.6, { x: 0.15 }], [1.2, { x: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 1.9]] }, { label: 'Boost', on: [[0.2, 1.75]] }],
      notes: [
        { from: 0, to: 1.0, text: 'Line up straight behind the ball' },
        { from: 1.0, to: 1.6, text: 'Full throttle + boost' },
        { from: 1.6, to: 1.8, text: 'No jump: drive your nose into it' },
        { from: 1.8, to: 3, text: 'Let go and watch it fly' },
      ],
    },
  },
  'pinches/ground-pinch': {
    title: 'The ground pinch',
    D: 3,
    decor: '',
    car: track([
      [0, { x: 100, y: CAR_Y, a: 0 }],
      [0.8, { x: 165, y: 175, a: -40 }, 'out'],
      [1.6, { x: 282, y: 196, a: 25 }],
      [1.8, { x: 312, y: 224, a: 70 }],
      [2.1, { x: 340, y: CAR_Y, a: 0 }],
    ]),
    ball: track([
      [0, { x: 205, y: 120 }],
      [0.8, { x: 215, y: 120 }],
      [1.6, { x: 330, y: 214 }, 'in'],
      [1.85, { x: 346, y: BALL_Y }],
      [2.6, { x: 640, y: 60 }, 'out'],
    ]),
    ballPath: [0.8, 2.6],
    boost: [[0.6, 1.0], [1.4, 1.6]],
    steps: [
      { label: 'Pop it up and follow it', from: 0, to: 0.9 },
      { label: 'Bring it down, car above it', from: 0.9, to: 1.6 },
      { label: 'Front flip as it meets the floor', from: 1.6, to: 1.9 },
      { label: 'Pinched: it fires away', from: 1.9, to: 3 },
    ],
    frames: [
      { t: 0.8, label: 'Pop the ball up and follow it into the air', badge: [-40, -20] },
      { t: 1.6, label: 'Bring it back down with your car above and behind it', badge: [-50, -10] },
      { t: 1.8, label: 'Front flip into it right as it meets the floor', badge: [40, -40] },
      { t: 2.4, label: 'Squeezed between your car and the floor: it fires away', showBall: true, badge: [70, 6] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [0.5, {}], [0.55, { y: 1 }], [0.9, {}], [1.0, { y: -0.5 }], [1.6, {}], [1.65, { y: -1 }], [1.9, {}], [2.0, { y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 0.5]] }, { label: 'Jump', on: [[0.5, 0.7], [1.65, 1.75]] }, { label: 'Boost', on: [[0.6, 1.0], [1.4, 1.6]] }],
      notes: [
        { from: 0, to: 0.9, text: 'Jump with the ball, nose up' },
        { from: 0.9, to: 1.6, text: 'Nose down: ride it back to the floor' },
        { from: 1.6, to: 1.9, text: 'Boost, then stick forward + jump' },
        { from: 1.9, to: 3, text: 'Land and follow it' },
      ],
    },
  },
  'pinches/kuxir-pinch': {
    title: 'The Kuxir pinch',
    D: 3.2,
    decor: wallDecor(),
    car: track([
      [0, { x: 400, y: CAR_Y, a: 0 }],
      [0.9, { x: 560 }],
      [1.1, { x: ON_WALL_X, y: 220, a: -90 }],
      [1.9, { y: 140 }],
      [2.1, { x: 562, y: 120, a: -60 }],
      [2.25, { x: 574, y: 104, a: -115 }],
    ]),
    ball: track([
      [0, { x: 500, y: BALL_Y }],
      [0.9, { x: 582, y: 214 }],
      [1.9, { x: 582, y: 100 }],
      [2.2, { x: 582, y: 82 }],
      [3.0, { x: 220, y: 40 }, 'out'],
    ]),
    ballPath: [0, 3.0],
    boost: [[0.2, 0.9], [1.95, 2.2]],
    steps: [
      { label: 'Follow the ball onto the wall', from: 0, to: 1.1 },
      { label: 'Drive up just under it', from: 1.1, to: 1.9 },
      { label: 'Jump off, turn back to the wall', from: 1.9, to: 2.15 },
      { label: 'Pinch it: it fires out', from: 2.15, to: 3.2 },
    ],
    frames: [
      { t: 0.6, label: 'Follow the ball onto the wall', badge: [0, -44] },
      { t: 1.6, label: 'Drive up the wall just under it', showBall: false, badge: [-50, 0] },
      { t: 2.1, label: 'Jump off, air roll and turn your nose back to the wall', badge: [-80, 40] },
      { t: 2.25, label: 'Pinch it into the wall: it fires out', badge: [-80, -10] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [1.9, {}], [1.95, { x: -0.8, y: 0.3 }], [2.25, {}], [2.35, { x: 0, y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 1.95]] }, { label: 'Boost', on: [[0.2, 0.9], [1.95, 2.2]] }, { label: 'Jump', on: [[1.9, 2.0]] }, { label: 'Air roll', on: [[1.95, 2.25]] }],
      notes: [
        { from: 0, to: 1.1, text: 'Boost after the ball onto the wall' },
        { from: 1.1, to: 1.9, text: 'Throttle: stay just under it' },
        { from: 1.9, to: 2.25, text: 'Jump, air roll back into the wall + boost' },
        { from: 2.25, to: 3.2, text: 'Let go: the pinch does the work' },
      ],
    },
  },
  'flip-resets/reset-shots': {
    title: 'Flip reset shots',
    D: 3.4,
    car: track([
      [0, { x: 160, y: 170, a: -50 }],
      [1.2, { x: 300, y: 110, a: -120 }],
      [1.6, { x: 340, y: 100, a: -180 }],
      [2.3, { x: 430, y: 130, a: -20 }],
      [2.6, { x: 460, y: 132, a: 30 }],
    ]),
    ball: track([
      [0, { x: 195, y: 125 }],
      [1.6, { x: 342, y: 64 }],
      [2.6, { x: 500, y: 122 }, 'in'],
      [3.2, { x: 620, y: 226 }, 'in'],
    ]),
    ballPath: [0, 3.2],
    boost: [[0.2, 0.5], [0.9, 1.2], [1.9, 2.2]],
    extras: `<g opacity=".4" transform="translate(560 ${CAR_Y}) scale(-1 1)"><use href="#car"/></g><text x="560" y="${CAR_Y + 34}" font-size="11" text-anchor="middle" fill="${C.ghost}">defender</text>`,
    steps: [
      { label: 'Air dribble it toward goal', from: 0, to: 1.0 },
      { label: 'Turn your wheels into it: reset', from: 1.0, to: 1.7 },
      { label: 'Look at the defender', from: 1.7, to: 2.4 },
      { label: 'Flip into the ball: shot', from: 2.4, to: 3.4 },
    ],
    frames: [
      { t: 0, label: 'Air dribble the ball toward their goal', badge: [-40, 10] },
      { t: 1.6, label: 'Roll so your wheels face it, touch it: reset', badge: [-10, 44] },
      { t: 2.3, label: 'Look at the defender and pick your moment', showBall: false, badge: [-40, 30] },
      { t: 2.6, label: 'Flip into the ball: a shot they can’t time', badge: [10, 44] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0.3 }], [1.0, {}], [1.1, { y: 1 }], [1.6, {}], [1.7, { y: -0.3 }], [2.4, {}], [2.45, { y: -1 }], [2.65, {}], [2.75, { y: 0 }]],
      buttons: [{ label: 'Boost', on: [[0.2, 0.5], [0.9, 1.2], [1.9, 2.2]] }, { label: 'Air roll', on: [[1.0, 1.6]] }, { label: 'Jump', on: [[2.45, 2.55]] }],
      notes: [
        { from: 0, to: 1.0, text: 'Boost taps: carry the ball' },
        { from: 1.0, to: 1.7, text: 'Stick back + air roll: wheels to the ball' },
        { from: 1.7, to: 2.45, text: 'Get your nose back toward the ball' },
        { from: 2.45, to: 3.4, text: 'Stick forward + jump: flip into it' },
      ],
    },
  },
  'wave-dashes/wall-dash': {
    title: 'The wall dash',
    D: 3,
    decor: wallDecor(),
    car: track([
      [0, { x: 480, y: CAR_Y, a: 0 }],
      [0.6, { x: 560 }],
      [0.8, { x: ON_WALL_X, y: 220, a: -90 }],
      [1.2, { x: 574, y: 168, a: -78 }, 'out'],
      [1.35, { x: ON_WALL_X, y: 140, a: -90 }],
      [1.9, { y: 70 }, 'out'],
      [2.0, { x: 576, y: 58, a: -78 }],
      [2.15, { x: ON_WALL_X, y: 40, a: -90 }],
    ]),
    steps: [
      { label: 'Drive onto the wall', from: 0, to: 0.9 },
      { label: 'Small hop off the wall', from: 0.9, to: 1.25 },
      { label: 'Dodge as your wheels touch', from: 1.25, to: 1.45 },
      { label: 'Repeat to climb faster', from: 1.45, to: 3 },
    ],
    frames: [
      { t: 0.8, label: 'Drive onto the wall', badge: [-50, 0] },
      { t: 1.2, label: 'Tiny hop: your wheels leave the wall', badge: [-56, 6] },
      { t: 1.35, label: 'Dodge forward as your wheels touch the wall', badge: [-50, 0] },
      { t: 2.15, label: 'Hop and dodge again: each dash adds speed', badge: [-50, 0] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [0.9, {}], [1.0, { y: 0.3 }], [1.25, {}], [1.3, { y: -1 }], [1.45, {}], [1.55, { y: 0 }], [1.9, {}], [1.95, { y: 0.3 }], [2.1, {}], [2.12, { y: -1 }], [2.25, {}], [2.3, { y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 3]] }, { label: 'Jump', on: [[0.9, 0.97], [1.3, 1.38], [1.9, 1.97], [2.12, 2.2]] }],
      notes: [
        { from: 0, to: 0.9, text: 'Throttle onto the wall' },
        { from: 0.9, to: 1.25, text: 'Tap jump: a tiny hop' },
        { from: 1.25, to: 1.5, text: 'Stick forward + jump as you land' },
        { from: 1.5, to: 3, text: 'Keep throttle, hop and dash again' },
      ],
    },
  },
};

// --- step pictures: side-view strips (sideSteps) ---
const FIVE_MOVES = {
  'flip-resets/get-the-reset': {
    title: 'Getting the reset',
    D: 3.2,
    camTop: 100,
    car: track([
      [0, { x: 120, y: CAR_Y, a: 0 }],
      [0.8, { x: 220 }],
      [1.1, { x: 245, y: 200, a: -60 }, 'out'],
      [2.0, { x: 330, y: 110, a: -100 }],
      [2.6, { x: 380, y: 82, a: -170 }],
      [2.8, { x: 390, y: 80, a: -180 }],
    ]),
    ball: track([[0, { x: 392, y: 46 }]]),
    boost: [[1.1, 2.6]],
    frames: [
      { t: 1.1, label: 'Jump and fly up at the ball' },
      { t: 2.1, label: 'Rotate as you get close' },
      { t: 2.8, label: 'Wheels touch it: reset!' },
    ],
  },
  'flip-resets/flip-into-the-ball': {
    title: 'Using the flip',
    D: 2.4,
    camTop: 100,
    car: track([
      [0, { x: 200, y: 100, a: -175 }],
      [0.6, { x: 240, y: 112, a: -60 }],
      [1.2, { x: 285, y: 120, a: -15 }],
      [1.4, { x: 318, y: 120, a: 25 }],
      [1.65, { x: 345, y: 124, a: 330 }],
    ]),
    ball: track([[0, { x: 205, y: 64 }], [1.45, { x: 360, y: 104 }], [2.2, { x: 640, y: 60 }, 'out']]),
    frames: [
      { t: 0, label: 'Reset: wheels on the ball' },
      { t: 0.9, label: 'Nose back to the ball, wait' },
      { t: 1.45, label: 'Flip into it' },
      { t: 1.9, label: 'It flies off hard' },
    ],
  },
  'wave-dashes/land-from-the-air': {
    title: 'Wave dash when you land',
    D: 2.4,
    car: track([
      [0, { x: 120, y: 80, a: 20 }],
      [0.8, { x: 200, y: 170, a: 0 }, 'in'],
      [1.1, { x: 230, y: 228, a: -10 }, 'in'],
      [1.2, { x: 245, y: CAR_Y, a: 0 }],
      [2.0, { x: 420 }, 'out'],
    ]),
    frames: [
      { t: 0.5, label: 'Coming down: wheels to the floor' },
      { t: 1.05, label: 'Nose up a little' },
      { t: 1.2, label: 'Dodge as the back wheels touch', fx: 'dust' },
      { t: 1.7, label: 'Skid away with speed', fx: 'speed' },
    ],
  },
  'wave-dashes/wave-dash-shots': {
    title: 'Wave dash into a shot',
    D: 2.6,
    car: track([
      [0, { x: 80, y: CAR_Y, a: 0 }],
      [0.6, { x: 160 }],
      [0.85, { x: 190, y: 226, a: -6 }, 'out'],
      [1.1, { x: 220, y: 244, a: -10 }, 'in'],
      [1.2, { x: 235, y: CAR_Y, a: 0 }],
      [1.75, { x: 370 }],
      [1.95, { x: 395, y: 236, a: 45 }],
    ]),
    ball: track([[0, { x: 434, y: BALL_Y }], [1.95, {}], [2.6, { x: 660, y: 150 }, 'out']]),
    frames: [
      { t: 0.85, label: 'Small hop toward the ball' },
      { t: 1.2, label: 'Wave dash: extra speed', fx: 'dust' },
      { t: 1.95, label: 'Flip into the ball with it' },
    ],
  },
};

// --- step pictures: top-down (demos) ---
function hitADemo() {
  return topSteps({
    title: 'Hitting a demo',
    body: [
      dashed([[140, 300], [220, 200], [292, 112]], C.text, 0.35),
      dashed([[200, 86], [300, 86], [420, 86]], '#ef4444', 0.5),
      tCar(140, 296, 38, 0.4),
      tCar(212, 206, 38, 0.7),
      trail(284, 118, 38, 60), tCar(284, 118, 38),
      tCar(200, 86, 90, 0.35, 'tcarRed'), burst(310, 86, 28), tCar(310, 86, 90, 0.5, 'tcarRed'),
      note(240, 300, 'just under supersonic', 'start', C.muted, 12, 400),
      note(260, 214, 'boost now', 'start', C.accent, 12, 700),
      note(350, 124, 'front of your car hits them', 'start', C.good, 12, 700),
      note(424, 80, 'their path', 'start', '#ef4444', 12, 400),
    ].join('\n'),
    badges: [[106, 286], [178, 196], [254, 140]],
    labels: [
      'Build speed but stay just under supersonic',
      'Line up where they are going, then boost',
      'Hit them with the front of your car while supersonic',
    ],
  });
}

function demoWithAPurpose() {
  return topSteps({
    title: 'A demo that helps your team',
    goal: true,
    body: [
      tCar(320, 64, 180, 0.35, 'tcarRed'), burst(320, 64, 26), note(372, 62, 'their keeper', 'start', '#ef4444', 12, 600),
      tCar(200, 240, 10), `<g transform="translate(206 204)"><use href="#tball"/></g>`, note(150, 280, 'teammate with the ball', 'middle', C.text, 12, 400),
      arrowTo(210, 188, 300, 52),
      dashed([[500, 300], [430, 190], [340, 90]], C.text, 0.35),
      tCar(500, 296, -35, 0.45), trail(420, 180, -35, 50), tCar(420, 180, -35),
      note(530, 300, 'you', 'start', C.text, 12, 700),
    ].join('\n'),
    badges: [[160, 210], [460, 170], [292, 96], [256, 120]],
    labels: [
      'Your teammate has the ball, the keeper is in net',
      'You go at the keeper: supersonic, front first',
      'Demo: the net is empty for 3 seconds',
      'Your teammate shoots into the empty net',
    ],
  });
}

function avoidDemos() {
  return topSteps({
    title: 'Avoiding a demo',
    body: [
      dashed([[320, 30], [320, 250], [320, 300]], '#ef4444', 0.5),
      trail(320, 100, 180, 50), tCar(320, 100, 180, 1, 'tcarRed'), note(344, 92, 'attacker at supersonic', 'start', '#ef4444', 12, 600),
      tCar(320, 250, 0, 0.35), note(290, 290, 'where you were', 'end', C.muted, 12, 400),
      `<path d="M320,236 C320,214 360,206 420,214" fill="none" stroke="${C.good}" stroke-width="3" stroke-dasharray="6 6"/>`,
      tCar(440, 216, 60), note(470, 190, 'step aside late', 'start', C.good, 12, 700),
      `<path d="M300,160 a30,30 0 1 0 40,0" fill="none" stroke="${C.text}" stroke-width="2" opacity=".5"/>`,
    ].join('\n'),
    badges: [[290, 70], [286, 250], [440, 250]],
    labels: [
      'Check your surroundings: who is coming at you?',
      'Don’t move early: they can still turn',
      'Last moment: jump, turn or dodge out of their path',
    ],
  });
}

// --- what to press (inputsClip specs) for the strips and top-down pictures ---
const FIVE_INPUTS = {
  'flip-resets/get-the-reset': { title: 'Getting the reset', D: 3.2, slow: 1.5,
    steps: [
      { label: 'Jump and fly up', from: 0.8, to: 1.6 },
      { label: 'Roll your wheels to the ball', from: 1.6, to: 2.6 },
      { label: 'Touch it with all four', from: 2.6, to: 3.2 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.8, {}], [0.85, { y: 1 }], [1.6, {}], [1.7, { x: 0.6, y: 1 }], [2.6, {}], [2.7, { x: 0, y: 0.2 }]],
    buttons: [{ label: 'Throttle', on: [[0, 0.8]] }, { label: 'Jump', on: [[0.8, 1.0], [1.08, 1.15]] }, { label: 'Boost', on: [[1.1, 2.6]] }, { label: 'Air roll', on: [[1.7, 2.6]] }],
    notes: [
      { from: 0.8, to: 1.6, text: 'Fast aerial up at the ball' },
      { from: 1.6, to: 2.6, text: 'Stick back + air roll: wheels toward it' },
      { from: 2.6, to: 3.2, text: 'Soft touch: no flip needed' },
    ] },
  'flip-resets/flip-into-the-ball': { title: 'Using the flip', D: 2.4, slow: 1.5,
    steps: [
      { label: 'Reset: wheels on the ball', from: 0, to: 0.4 },
      { label: 'Turn your nose back to it', from: 0.4, to: 1.3 },
      { label: 'Flip into it', from: 1.3, to: 2.4 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.4, {}], [0.5, { y: -0.8 }], [1.2, {}], [1.3, { y: 0 }], [1.35, { y: -1 }], [1.6, {}], [1.7, { y: 0 }]],
    buttons: [{ label: 'Boost', on: [[0.5, 0.8]] }, { label: 'Jump', on: [[1.35, 1.45]] }],
    notes: [
      { from: 0, to: 0.4, text: 'Got it: you have a flip saved' },
      { from: 0.4, to: 1.3, text: 'Stick forward: nose back to the ball' },
      { from: 1.3, to: 2.4, text: 'Stick forward + jump: front flip' },
    ] },
  'wave-dashes/land-from-the-air': { title: 'Wave dash when you land', D: 2.4, slow: 2,
    steps: [
      { label: 'Wheels to the floor', from: 0, to: 0.9 },
      { label: 'Nose up a little', from: 0.9, to: 1.15 },
      { label: 'Dodge as you touch', from: 1.15, to: 1.3 },
      { label: 'Skid away with speed', from: 1.3, to: 2.4 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.3, { y: -0.4 }], [0.8, {}], [0.9, { y: 0.4 }], [1.12, {}], [1.15, { y: -1 }], [1.3, {}], [1.4, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[1.2, 2.4]] }, { label: 'Jump', on: [[1.15, 1.23]] }],
    notes: [
      { from: 0, to: 0.9, text: 'Level the car on the way down' },
      { from: 0.9, to: 1.15, text: 'Pull back a touch: nose up' },
      { from: 1.15, to: 1.3, text: 'Stick forward + jump right at landing' },
      { from: 1.3, to: 2.4, text: 'Throttle: drive out of it' },
    ] },
  'wave-dashes/wave-dash-shots': { title: 'Wave dash into a shot', D: 2.6, slow: 2,
    steps: [
      { label: 'Small hop toward the ball', from: 0.6, to: 1.1 },
      { label: 'Wave dash', from: 1.1, to: 1.3 },
      { label: 'Drive in with the speed', from: 1.3, to: 1.85 },
      { label: 'Flip into the ball', from: 1.85, to: 2.6 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.85, {}], [0.9, { y: 0.4 }], [1.1, {}], [1.12, { y: -1 }], [1.25, {}], [1.35, { y: 0 }], [1.85, {}], [1.88, { y: -1 }], [2.1, {}], [2.2, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 2.0]] }, { label: 'Jump', on: [[0.6, 0.66], [1.12, 1.2], [1.8, 1.86], [1.9, 1.96]] }],
    notes: [
      { from: 0.6, to: 1.1, text: 'Tap jump, tilt back a touch' },
      { from: 1.1, to: 1.3, text: 'Stick forward + jump as you land' },
      { from: 1.3, to: 1.85, text: 'Throttle: keep that speed' },
      { from: 1.85, to: 2.6, text: 'Jump and flip into the ball' },
    ] },
  'demos/hit-a-demo': { title: 'Hitting a demo', D: 3, slow: 1.5,
    steps: [
      { label: 'Build speed, not supersonic', from: 0, to: 1.2 },
      { label: 'Line up where they are going', from: 1.2, to: 2.0 },
      { label: 'Boost: supersonic as you hit', from: 2.0, to: 3 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.2, {}], [1.3, { x: 0.35 }], [1.9, {}], [2.0, { x: 0.1 }], [2.6, {}], [2.7, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3]] }, { label: 'Boost', on: [[0.2, 0.8], [2.0, 2.7]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Boost a little, then stop: stay under' },
      { from: 1.2, to: 2.0, text: 'Steer to where they will be' },
      { from: 2.0, to: 3, text: 'Hold boost: hit them supersonic' },
    ] },
  'demos/demo-with-a-purpose': { title: 'A demo that helps your team', D: 3.2, slow: 1.5,
    steps: [
      { label: 'Teammate has the ball', from: 0, to: 0.8 },
      { label: 'Go at the keeper', from: 0.8, to: 2.2 },
      { label: 'Demo: empty net', from: 2.2, to: 3.2 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.8, {}], [0.9, { x: -0.5 }], [1.4, {}], [1.5, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3.2]] }, { label: 'Boost', on: [[0.9, 2.3]] }],
    notes: [
      { from: 0, to: 0.8, text: 'Check: is a teammate ready to shoot?' },
      { from: 0.8, to: 2.2, text: 'Turn to the keeper, boost to supersonic' },
      { from: 2.2, to: 3.2, text: 'Hit them front first, then rotate out' },
    ] },
  'demos/avoid-demos': { title: 'Avoiding a demo', D: 3, slow: 1.5,
    steps: [
      { label: 'Check who is coming', from: 0, to: 1.0 },
      { label: 'Don’t move early', from: 1.0, to: 2.0 },
      { label: 'Jump or turn at the last moment', from: 2.0, to: 3 },
    ],
    stick: [[0, { x: 0, y: 0 }], [2.0, {}], [2.05, { x: 1 }], [2.5, {}], [2.6, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3]] }, { label: 'Jump', on: [[2.0, 2.2]] }],
    notes: [
      { from: 0, to: 1.0, text: 'Look around: where are they?' },
      { from: 1.0, to: 2.0, text: 'Keep doing your job: no early swerve' },
      { from: 2.0, to: 3, text: 'Jump (or turn hard) as they arrive' },
    ] },
};

// ---------- write files ----------
function write(rel, svg) {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, svg);
  console.log(`  ${path.relative(path.join(__dirname, '..'), file)}  (${(svg.length / 1024).toFixed(1)} KB)`);
}

console.log('Building course media…');
for (const [key, m] of Object.entries(MOVES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sideSteps(m));
}
for (const [key, spec] of Object.entries(INPUTS)) {
  const [course, name] = key.split('/');
  const base = MOVES[key] || {};
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, { ...base, ...spec }));
}
write('aerial-foundations/media/aerial-shots-diagram.svg', aerialShots().diagram);
write('recovery-and-movement/media/powerslide-turns-diagram.svg', powerslideDiagram());
write('aerial-foundations/media/practice-loop.svg', practiceLoop());

for (const [key, m] of Object.entries(BACKBOARD)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sceneSteps(m));
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, { ...m, ...m.inputs }));
}
write('backboard-defense/media/catch-and-dump-steps.svg', catchAndDumpDiagram());
write('backboard-defense/media/catch-and-dump-inputs-clip.svg', inputsClip('backboard-defense/catch-and-dump', CATCH_AND_DUMP_INPUTS));
write('backboard-defense/media/backboard-overview.svg', backboardOverview());

for (const [key, m] of Object.entries(ROLL_STRIPS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, rollStrip(m));
}
for (const [key, m] of Object.entries(SHOT_MOVES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sideSteps(m));
}
for (const [key, spec] of Object.entries(INTERMEDIATE_INPUTS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, spec));
}
write('free-air-roll/media/free-air-roll-explained.svg', freeAirRollExplained());

// New courses: directional air roll, small pad pathing, air dribbling.
write('directional-air-roll/media/directional-air-roll-explained.svg', directionalAirRollExplained());
for (const [key, m] of Object.entries(DAR_STRIPS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, rollStrip(m));
}
write('small-pad-pathing/media/small-pads-map.svg', smallPadsMap());
write('small-pad-pathing/media/pad-lanes-steps.svg', padLanesDiagram());
write('small-pad-pathing/media/rotate-back-steps.svg', rotateBackDiagram());
write('small-pad-pathing/media/stay-stocked-steps.svg', stayStockedDiagram());
write('air-dribbling/media/air-dribble-explained.svg', airDribbleExplained());
for (const [key, m] of Object.entries(AIR_MOVES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sideSteps(m));
}
for (const [key, m] of Object.entries(AIR_SCENES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sceneSteps(m));
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, { ...m, ...m.inputs }));
}
for (const [key, spec] of Object.entries({ ...DAR_INPUTS, ...PATHING_INPUTS, ...AIR_INPUTS })) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, spec));
}
// Five more courses: double taps, pinches, flip resets, wave dashes, demos.
write('double-taps/media/double-taps-explained.svg', backboardReadsExplained());
write('pinches/media/pinch-explained.svg', pinchExplained());
write('flip-resets/media/flip-reset-explained.svg', flipResetExplained());
write('wave-dashes/media/wave-dash-explained.svg', waveDashExplained());
write('demos/media/demo-explained.svg', demoExplained());
for (const [key, m] of Object.entries(FIVE_SCENES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sceneSteps(m));
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, { ...m, ...m.inputs }));
}
for (const [key, m] of Object.entries(FIVE_MOVES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sideSteps(m));
}
write('demos/media/hit-a-demo-steps.svg', hitADemo());
write('demos/media/demo-with-a-purpose-steps.svg', demoWithAPurpose());
write('demos/media/avoid-demos-steps.svg', avoidDemos());
for (const [key, spec] of Object.entries(FIVE_INPUTS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, spec));
}
// ---------- backboard reads (defense): reading the ball off your own backboard ----------
function backboardDefReadsExplained() {
  const H = 300;
  const parts = [ground(H), backboardDecor(),
    dashed([[210, 250], [400, 160], [582, 54]], C.ball, 0.7),
    dashed([[582, 54], [470, 120], [380, 236]], C.accent, 0.95),
    dashed([[330, 232], [470, 190], [582, 150]], C.ball, 0.7),
    dashed([[582, 150], [556, 196], [544, 244]], C.good, 0.95),
    sideBall(582, 54), sideBall(582, 150),
    `<circle cx="582" cy="194" r="20" fill="none" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 4"/><text x="582" y="200" font-size="16" font-weight="800" text-anchor="middle" fill="${C.text}">?</text>`,
    badge(548, 30, 1), badge(530, 130, 2), badge(546, 222, 3),
    badge(30, 82, 1), note(46, 86, 'High and fast: it comes back far out', 'start', C.accent, 13, 700),
    badge(30, 108, 2), note(46, 112, 'Soft and low: it drops close to the wall', 'start', C.good, 13, 700),
    badge(30, 134, 3), note(46, 138, 'Near the crossbar: drop or kick out? Wait and see', 'start', C.text, 13, 600),
    note(20, 26, 'Reading your own backboard', 'start', C.text, 15, 800),
    note(20, 46, 'Same rules as anywhere: watch it hit, then go.', 'start', C.muted, 12, 400),
    note(W - 12, H - 10, 'Side view · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), 'How the ball comes off your own backboard');
}

const BB_READS_SCENES = {
  'backboard-reads/meet-it-at-the-backboard': {
    title: 'Meet it at the backboard',
    D: 3.2,
    car: track([
      [0, { x: 360, y: CAR_Y, a: 0 }],
      [0.9, { x: 500 }],
      [1.1, { x: 518, y: 226, a: -40 }, 'out'],
      [1.9, { x: 548, y: 124, a: -70 }],
      [2.5, { x: 500, y: 190, a: 10 }],
    ]),
    ball: track([
      [0, { x: 110, y: 210 }],
      [1.9, { x: 582, y: 98 }, 'out'],
      [2.7, { x: 380, y: 34 }, 'out'],
    ]),
    ballPath: [0, 2.7],
    boost: [[1.1, 1.9]],
    steps: [
      { label: 'Face your backboard', from: 0, to: 0.9 },
      { label: 'Go up early', from: 0.9, to: 1.85 },
      { label: 'Touch it at the wall', from: 1.85, to: 2.2 },
      { label: 'Clear to the side', from: 2.2, to: 3.2 },
    ],
    extras: `<g opacity=".35" transform="translate(210 130) rotate(-25)"><use href="#car"/></g>${note(210, 96, 'attacker waiting for the rebound', 'middle', C.ghost, 11, 400)}`,
    frames: [
      { t: 0.3, label: 'The ball is heading for your backboard: face it', badge: [0, -44] },
      { t: 1.1, label: 'Jump and boost up now. Don’t wait for the bounce', showBall: false, badge: [-50, 10] },
      { t: 1.9, label: 'Touch it right as it hits the wall', badge: [-50, -6] },
      { t: 2.5, label: 'Send it to the side, away from the attacker', showBall: false, badge: [-48, -24] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [0.9, {}], [0.95, { y: 0.8 }], [1.3, {}], [1.4, { y: 0.2 }], [1.85, {}], [1.9, { x: 0.6, y: 0 }], [2.2, {}], [2.3, { x: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 0.9]] }, { label: 'Jump', on: [[0.9, 1.05], [1.12, 1.18]] }, { label: 'Boost', on: [[1.1, 1.9]] }],
      notes: [
        { from: 0, to: 0.9, text: 'Drive at your backboard' },
        { from: 0.9, to: 1.9, text: 'Jump, stick back, boost: go up early' },
        { from: 1.9, to: 2.3, text: 'Stick to the side: touch it toward a corner' },
        { from: 2.3, to: 3.2, text: 'Land and get back to net' },
      ],
    },
  },
};

// Top-down: goal at the top. The end wall (the backboard, seen from above) is the line at y 38.
function endWall() {
  return `<path d="M0,150 Q0,38 90,38 L230,38 M410,38 L550,38 Q${W},38 ${W},150" fill="none" stroke="${C.text}" stroke-width="3"/>`;
}
function readFromThePost() {
  const body = [endWall(),
    dashed([[320, 300], [326, 120], [330, 42]], C.ball, 0.6),
    dashed([[312, 42], [306, 110], [300, 176]], C.accent, 0.9),
    `<g transform="translate(330 42)"><use href="#tball"/></g>`,
    tCar(320, 104, 0, 0.35),
    `<circle cx="320" cy="104" r="30" fill="none" stroke="#ef4444" stroke-width="2.5" stroke-dasharray="5 4"/>`,
    note(360, 96, 'Right under it: you can’t see the angle', 'start', C.muted, 12, 400),
    `<path d="M306,124 Q250,140 252,78" fill="none" stroke="${C.text}" stroke-width="2.5" stroke-dasharray="5 6" opacity=".7"/>`,
    tCar(252, 70, 90),
    `<path d="M276,70 L300,120" stroke="${C.good}" stroke-width="2" stroke-dasharray="2 5"/>`,
    note(200, 120, 'side-on view', 'middle', C.good, 12, 700),
    `<ellipse cx="300" cy="182" rx="34" ry="18" fill="${C.good}" opacity=".16" stroke="${C.good}" stroke-dasharray="4 4"/>`,
    tCar(300, 238, 0, 0.9), arrowTo(300, 214, 300, 204),
  ].join('\n');
  return topSteps({ title: 'Read it from the post', goal: true, body,
    badges: [[352, 132], [262, 140], [226, 50], [338, 238]],
    labels: [
      'The ball is boomed at your backboard and you’re right under it',
      'Swoop around to one of the posts',
      'Watch the bounce side-on, from about 90 degrees',
      'Wait for the bounce, then go to where it drops',
    ] });
}
function cornerReads() {
  const body = [endWall(),
    dashed([[300, 300], [140, 160], [26, 70]], C.ball, 0.6),
    dashed([[26, 70], [130, 100], [236, 120]], C.accent, 0.9),
    `<g transform="translate(26 70)"><use href="#tball"/></g>`,
    tCar(300, 66, 180, 0.35),
    `<path d="M292,84 Q270,110 262,118" fill="none" stroke="${C.text}" stroke-width="2.5" stroke-dasharray="5 6" opacity=".7"/>`,
    tCar(258, 128, 250),
    `<g transform="translate(236 120)"><use href="#tball"/></g>`,
    arrowTo(226, 134, 140, 250),
    note(130, 272, 'clear it outwards', 'middle', C.good, 12, 700),
    `<path d="M200,128 L470,128" stroke="#ef4444" stroke-width="2" stroke-dasharray="6 6" opacity=".6"/>`,
    note(480, 132, 'not across the goal', 'start', '#ef4444', 12, 700),
  ].join('\n');
  return topSteps({ title: 'Corner reads', goal: true, body,
    badges: [[70, 46], [336, 66], [292, 150], [110, 214]],
    labels: [
      'The ball is headed into your back corner',
      'Don’t chase it into the corner: wait near the post',
      'It bounces back inwards: meet it in front of the post',
      'Clear it outwards, to the side, never across the goal',
    ] });
}
const BB_READS_INPUTS = {
  'backboard-reads/read-from-the-post': { title: 'Reading from the post', D: 3.4, slow: 1.5,
    steps: [
      { label: 'Swoop to the post', from: 0, to: 1.2 },
      { label: 'Wait and watch the bounce', from: 1.2, to: 2.2 },
      { label: 'Go to the drop spot', from: 2.2, to: 3.4 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.1, { x: -0.8 }], [0.9, {}], [1.0, { x: 0 }], [2.2, {}], [2.3, { x: 0.5 }], [2.6, {}], [2.7, { x: 0 }], [3.0, {}], [3.05, { y: 0.4 }], [3.25, {}], [3.3, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 1.2], [2.2, 3.0]] }, { label: 'Jump', on: [[3.0, 3.2]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Steer out to a post, not under the ball' },
      { from: 1.2, to: 2.2, text: 'Hands still: watch it hit the wall' },
      { from: 2.2, to: 3.0, text: 'Throttle to where it will drop' },
      { from: 3.0, to: 3.4, text: 'Then jump and clear it' },
    ] },
  'backboard-reads/corner-and-crossbar-reads': { title: 'Corner and crossbar reads', D: 3.6, slow: 1.5,
    steps: [
      { label: 'Hold near the post', from: 0, to: 1.4 },
      { label: 'Wait until you know', from: 1.4, to: 2.4 },
      { label: 'Meet it, clear it outwards', from: 2.4, to: 3.6 },
    ],
    stick: [[0, { x: 0, y: 0 }], [2.4, {}], [2.5, { x: -0.6 }], [2.8, {}], [2.9, { x: 0, y: 0.4 }], [3.1, {}], [3.15, { x: -1, y: 0 }], [3.4, {}], [3.45, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 0.4], [2.4, 2.9]] }, { label: 'Jump', on: [[2.9, 3.05], [3.15, 3.25]] }],
    notes: [
      { from: 0, to: 1.4, text: 'Stay near the post, don’t chase it' },
      { from: 1.4, to: 2.4, text: 'Don’t jump yet: watch which way it goes' },
      { from: 2.4, to: 2.9, text: 'Throttle to meet it' },
      { from: 2.9, to: 3.6, text: 'Jump, then flip toward the side wall' },
    ] },
};
// Backboard reads (defense).
write('backboard-reads/media/backboard-reads-explained.svg', backboardDefReadsExplained());
write('backboard-reads/media/read-from-the-post-steps.svg', readFromThePost());
write('backboard-reads/media/corner-and-crossbar-reads-steps.svg', cornerReads());
for (const [key, m] of Object.entries(BB_READS_SCENES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sceneSteps(m));
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, { ...m, ...m.inputs }));
}
for (const [key, spec] of Object.entries(BB_READS_INPUTS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, spec));
}
// ---------- Flicks ----------
function flicksExplained() {
  const H = 300;
  const cx = 250;
  const parts = [ground(H),
    `<ellipse cx="${cx + 12}" cy="${CAR_Y - 44}" rx="34" ry="26" fill="${C.good}" opacity=".14" stroke="${C.good}" stroke-dasharray="4 4"/>`,
    sideCar(cx, CAR_Y), sideBall(cx + 12, CAR_Y - 45),
    `<path d="M${cx - 90},236 h-34 M${cx - 88},248 h-46" stroke="${C.text}" stroke-width="3" stroke-linecap="round" opacity=".5"/>`,
    sideCar(470, 214, 40, 0.45),
    dashed([[486, 176], [540, 130], [610, 96]], C.accent, 0.9),
    sideBall(610, 96),
    badge(cx + 58, 186, 1), badge(124, 222, 2), badge(424, 170, 3), badge(560, 74, 4),
    badge(30, 82, 1), note(46, 86, 'Sweet spot: just in front of your roof', 'start', C.good, 13, 700),
    badge(30, 108, 2), note(46, 112, 'Same speed as the ball, so it sits still', 'start', C.text, 13, 600),
    badge(30, 134, 3), note(46, 138, 'Tap jump and lean toward where it should go', 'start', C.text, 13, 600),
    badge(30, 160, 4), note(46, 164, 'Flip: the car throws it', 'start', C.accent, 13, 700),
    note(20, 26, 'How a flick works', 'start', C.text, 15, 800),
    note(20, 46, 'Ball on your car, then a dodge launches it.', 'start', C.muted, 12, 400),
    note(W - 12, H - 10, 'Side view · simplified illustration', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, DEFS_SIDE, parts.join('\n'), 'How a flick works');
}

const FLICK_SCENES = {
  'flicks/first-flicks': {
    title: 'The front flick',
    decor: '',
    D: 3.0,
    car: track([
      [0, { x: 100, y: CAR_Y, a: 0 }],
      [1.2, { x: 260 }],
      [1.4, { x: 300, y: 220, a: 0 }, 'out'],
      [1.7, { x: 390, y: 212, a: 70 }],
      [2.0, { x: 440, y: 226, a: 220 }],
      [2.4, { x: 480, y: CAR_Y, a: 360 }, 'in'],
      [3.0, { x: 540 }],
    ]),
    ball: track([
      [0, { x: 112, y: CAR_Y - 45 }],
      [1.2, { x: 272 }],
      [1.4, { x: 312, y: 175 }, 'out'],
      [1.7, { x: 431, y: 197 }],
      [2.6, { x: 616, y: 110 }, 'out'],
    ]),
    ballPath: [1.4, 2.6],
    steps: [
      { label: 'Dribble at the ball’s speed', from: 0, to: 1.25 },
      { label: 'Tap jump', from: 1.25, to: 1.45 },
      { label: 'Front flip into it', from: 1.45, to: 1.9 },
      { label: 'It flies forward', from: 1.9, to: 3.0 },
    ],
    frames: [
      { t: 0.4, label: 'Ball just in front of your roof, same speed as you', badge: [-58, -16] },
      { t: 1.4, label: 'Tap jump: the ball lifts with you', badge: [-56, 6] },
      { t: 1.7, label: 'Front flip: your car throws the ball forward', showBall: false, badge: [-4, -50] },
      { t: 3.0, label: 'It goes low and fast. Land and follow it' },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [1.43, {}], [1.46, { y: -1 }], [1.75, {}], [1.8, { y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 1.3], [2.4, 3.0]] }, { label: 'Jump', on: [[1.25, 1.31], [1.46, 1.53]] }],
      notes: [
        { from: 0, to: 1.25, text: 'Throttle only: match the ball’s speed' },
        { from: 1.25, to: 1.45, text: 'Tap jump: short, don’t hold it' },
        { from: 1.45, to: 1.9, text: 'Stick forward + jump: front flip' },
        { from: 1.9, to: 3.0, text: 'Land and follow your shot' },
      ],
    },
  },
  'flicks/musty-flick': {
    title: 'The musty flick',
    decor: '',
    D: 3.4,
    car: track([
      [0, { x: 90, y: CAR_Y, a: 0 }],
      [1.1, { x: 230 }],
      [1.4, { x: 260, y: 196, a: -10 }, 'out'],
      [1.9, { x: 360, y: 160, a: -125 }],
      [2.3, { x: 470, y: 168, a: -290 }],
      [2.8, { x: 530, y: 220, a: -360 }, 'in'],
      [3.1, { x: 560, y: CAR_Y }, 'in'],
    ]),
    ball: track([
      [0, { x: 110, y: CAR_Y - 42 }],
      [1.1, { x: 250 }],
      [1.4, { x: 306, y: 170 }, 'out'],
      [1.9, { x: 396, y: 210 }],
      [2.3, { x: 488, y: 214 }],
      [3.2, { x: 618, y: 70 }, 'out'],
    ]),
    ballPath: [1.4, 3.2],
    steps: [
      { label: 'Ball on the front of the car', from: 0, to: 1.1 },
      { label: 'Hold jump', from: 1.1, to: 1.4 },
      { label: 'Tilt back, tail at the ball', from: 1.4, to: 2.0 },
      { label: 'Backflip: nose flicks it', from: 2.0, to: 3.4 },
    ],
    frames: [
      { t: 0.5, label: 'Dribble with the ball on the front of the car', badge: [-58, -14] },
      { t: 1.4, label: 'Hold jump: rise to about the ball’s height', badge: [-50, -10] },
      { t: 1.9, label: 'Tilt back past straight up: tail points at the ball', badge: [-10, -56] },
      { t: 2.3, label: 'Backflip: the ball rolls up your roof and your nose flicks it', showBall: false, badge: [10, -52] },
    ],
    inputs: {
      stick: [[0, { x: 0, y: 0 }], [1.4, {}], [1.45, { y: 1 }], [1.9, {}], [1.95, { y: 0 }], [2.0, {}], [2.03, { y: 1 }], [2.3, {}], [2.35, { y: 0 }]],
      buttons: [{ label: 'Throttle', on: [[0, 1.1]] }, { label: 'Jump', on: [[1.1, 1.4], [2.03, 2.1]] }],
      notes: [
        { from: 0, to: 1.1, text: 'Ball on the front, same speed as you' },
        { from: 1.1, to: 1.4, text: 'Hold jump, so you rise with it' },
        { from: 1.4, to: 2.0, text: 'Stick back: tilt past straight up' },
        { from: 2.0, to: 3.4, text: 'Stick back + jump: backflip' },
      ],
    },
  },
};

function fortyFiveFlick() {
  const body = [topGoal(),
    dashed([[320, 314], [320, 250]], C.text, 0.4),
    tCar(320, 282), `<g transform="translate(312 268)"><use href="#tball"/></g>`,
    `<path d="M320,236 L320,214" stroke="${C.text}" stroke-width="2" stroke-dasharray="4 5" opacity=".6"/>`,
    tCar(320, 186, -45),
    `<g transform="translate(306 168)"><use href="#tball"/></g>`,
    `<path d="M346,160 A36,36 0 0 0 318,148" fill="none" stroke="${C.text}" stroke-width="2.5" marker-end="url(#ah2)"/>`,
    note(352, 156, 'turn 45°', 'start', C.text, 12, 700),
    `<path d="M282,196 Q262,180 274,160" fill="none" stroke="${C.accent}" stroke-width="2.5" marker-end="url(#ah2)"/>`,
    note(268, 214, 'back-diagonal flip', 'end', C.accent, 12, 700),
    arrowTo(306, 148, 318, 52),
    note(334, 100, 'fast, with a bit of an angle', 'start', C.good, 12, 700),
  ].join('\n');
  return topSteps({ title: 'The 45-degree flick', body,
    badges: [[352, 282], [386, 186], [246, 176], [300, 96]],
    labels: [
      'Dribble with the ball forward on the hood, a little to one side',
      'Jump, then turn your nose 45° toward the ball’s side',
      'Lean (air roll) into the ball, then flip back-diagonally into it',
      'The flip throws the ball with lots of power',
    ] });
}

const FLICK_INPUTS = {
  'flicks/45-degree-flick': { title: 'The 45-degree flick', D: 2.6, slow: 2,
    steps: [
      { label: 'Dribble, ball on the hood', from: 0, to: 1.0 },
      { label: 'Jump, then turn 45°', from: 1.0, to: 1.35 },
      { label: 'Lean in', from: 1.35, to: 1.5 },
      { label: 'Back-diagonal flip', from: 1.5, to: 2.6 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.08, {}], [1.12, { x: -0.7 }], [1.35, {}], [1.38, { x: 0 }], [1.5, {}], [1.53, { x: -0.7, y: 0.7 }], [1.8, {}], [1.85, { x: 0, y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 1.0]] }, { label: 'Jump', on: [[1.0, 1.06], [1.53, 1.6]] }, { label: 'Air roll left', on: [[1.3, 1.5]] }],
    notes: [
      { from: 0, to: 1.0, text: 'Ball forward on the hood, a bit to the left' },
      { from: 1.0, to: 1.35, text: 'Tap jump, then stick left: turn 45°' },
      { from: 1.35, to: 1.5, text: 'A touch of air roll left: lean into it' },
      { from: 1.5, to: 2.6, text: 'Stick back-left + jump: flip into it' },
    ] },
};

// The flick list as a ladder: easiest at the bottom.
function flickLadder() {
  const tiers = [
    ['Expert', '#ff9a9a', '#3a1d22', ['Breezi', 'Seba', '180 dash', 'Hurricane', 'Tornado', 'Double dash', 'Dragon']],
    ['Advanced', '#ffb77a', '#3a2614', ['Musty', 'Mawkzy', 'No flick', 'JZR', 'Classy']],
    ['Intermediate', '#8fd0ff', '#14283a', ['45-degree', '90-degree', '180 backflip']],
    ['Beginner', '#9be29b', '#16301b', ['Front', 'Diagonal', 'Back', 'Side']],
  ];
  const top = 58;
  const right = W - 30;
  // Lay out the chips first, wrapping onto a new line when a row is full.
  const rows = tiers.map(([, , , flicks]) => {
    const chips = [];
    let x = 136;
    let line = 0;
    for (const f of flicks) {
      const w = Math.max(44, f.length * 7.4 + 22);
      if (x + w > right) { x = 136; line++; }
      chips.push({ f, x, w, line });
      x += w + 8;
    }
    return { chips, h: 52 + line * 34 };
  });
  const H = top + rows.reduce((n, r) => n + r.h + 10, 0) + 20;
  const parts = [`<rect width="${W}" height="${H}" fill="${C.bg}"/>`,
    note(20, 28, 'Every flick, easiest to hardest', 'start', C.text, 15, 800),
    note(20, 46, 'Start at the bottom. Each tier builds on the one below.', 'start', C.muted, 12, 400)];
  let y = top;
  tiers.forEach(([name, color, fill], i) => {
    const { chips, h } = rows[i];
    parts.push(`<rect x="16" y="${y}" width="${W - 32}" height="${h}" rx="12" fill="${fill}" stroke="${color}" stroke-opacity=".5"/>`);
    parts.push(note(30, y + 31, name, 'start', color, 14, 800));
    for (const { f, x, w, line } of chips) {
      const cy = y + 13 + line * 34;
      parts.push(`<rect x="${r2(x)}" y="${cy}" width="${r2(w)}" height="26" rx="13" fill="none" stroke="${color}" stroke-opacity=".75"/>`);
      parts.push(note(r2(x + w / 2), cy + 18, f, 'middle', C.text, 12, 600));
    }
    y += h + 10;
  });
  parts.push(note(W - 12, H - 10, 'Order from the tutorials linked in each flick', 'end', C.muted, 11, 400));
  return svgDoc(W, H, NEW_DEFS, parts.join('\n'), 'Every flick, easiest to hardest');
}
write('flicks/media/flick-ladder.svg', flickLadder());
write('flicks/media/flicks-explained.svg', flicksExplained());
write('flicks/media/45-degree-flick-steps.svg', fortyFiveFlick());
for (const [key, m] of Object.entries(FLICK_SCENES)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-steps.svg`, sceneSteps(m));
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, { ...m, ...m.inputs }));
}
for (const [key, spec] of Object.entries(FLICK_INPUTS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, spec));
}

write('shooting-and-power-shooting/media/power-basics.svg', powerBasics());
write('shooting-and-power-shooting/media/ground-shots-steps.svg', contactPoints());
write('shooting-and-power-shooting/media/turn-powershot-steps.svg', turnShot());
write('shooting-with-free-air-roll/media/aim-with-roll-steps.svg', aimWithRoll());
write('shooting-with-free-air-roll/media/air-roll-redirects-steps.svg', redirectDiagram());
// ---------- passing: infield passes, backboard passes, receiving ----------
const tBall = (x, y) => `<g transform="translate(${x} ${y})"><use href="#tball"/></g>`;
const mate = (x, y, a = 0, op = 1) => `<g opacity="${op}" transform="translate(${x} ${y}) rotate(${a})"><use href="#tcar"/><circle r="17" fill="none" stroke="${C.good}" stroke-width="2"/></g>`;

function passingExplained() {
  return topSteps({
    title: 'Three kinds of pass',
    goal: true,
    body: [
      tCar(320, 66, 180, 0.4, 'tcarRed'), note(364, 66, 'their keeper', 'start', '#ef4444', 12, 400),
      tCar(576, 262, -20), tBall(570, 226), note(600, 300, 'you', 'middle', C.text, 12, 700),
      arrowTo(556, 214, 352, 168),
      arrowTo(572, 206, 432, 44, C.accent, '6 5'),
      dashed([[432, 44], [400, 90], [376, 128]], C.accent, 0.8),
      `<path d="M560,250 Q450,300 330,290" fill="none" stroke="${C.muted}" stroke-width="3" stroke-dasharray="2 6" marker-end="url(#ah2)" opacity=".7"/>`,
      mate(320, 226, 0), note(268, 234, 'teammate', 'end', C.good, 12, 700),
      note(352, 190, 'infield pass', 'start', C.good, 12, 700),
      note(452, 38, 'backboard pass', 'start', C.accent, 12, 700),
      note(330, 312, 'back pass (keep it)', 'start', C.muted, 12, 400),
    ].join('\n'),
    badges: [[456, 180], [514, 104], [450, 286], [358, 250]],
    labels: [
      'Infield: into the middle, in front of the net, for a teammate',
      'Backboard: high off their wall, it comes back for an aerial',
      'Back pass: to the teammate behind you, to keep the ball',
      'The receiver is half the pass: be there, facing the net',
    ],
  });
}

function infieldPass() {
  return topSteps({
    title: 'The infield pass',
    goal: true,
    body: [
      tCar(320, 64, 180, 0.4, 'tcarRed'),
      dashed([[586, 300], [580, 240]], C.text, 0.35), tCar(580, 236, -8, 0.6), tBall(576, 200),
      tCar(556, 150, -40), arrowTo(540, 142, 356, 132),
      tBall(340, 132),
      mate(310, 280, 0, 0.45), dashed([[310, 262], [324, 170]], C.good, 0.7), mate(326, 168, 0),
      note(286, 292, 'teammate', 'end', C.good, 12, 400),
      note(420, 112, 'into the middle', 'middle', C.good, 12, 700),
      note(540, 204, 'look up', 'end', C.accent, 12, 700),
    ].join('\n'),
    badges: [[548, 268], [612, 220], [470, 156], [282, 170]],
    labels: [
      'Carry the ball wide, down the side',
      'Look up: where is your teammate?',
      'Hit it across, into the middle, not at the goal',
      'Your teammate meets it facing the net',
    ],
  });
}

function backboardPass() {
  return topSteps({
    title: 'The backboard pass',
    goal: true,
    body: [
      tCar(320, 64, 180, 0.4, 'tcarRed'),
      tCar(548, 190, -35), tBall(526, 160),
      arrowTo(516, 148, 452, 22, C.accent),
      `<rect x="420" y="0" width="64" height="16" fill="${C.accent}" opacity=".25"/>`,
      dashed([[452, 20], [420, 80], [380, 140]], C.accent, 0.85),
      tBall(380, 146),
      mate(330, 290, 0, 0.45), dashed([[330, 272], [366, 172]], C.good, 0.7), mate(368, 176, 20),
      note(490, 12, 'high, by the goal', 'start', C.accent, 11, 700),
      note(300, 296, 'teammate', 'end', C.good, 12, 400),
      note(404, 200, 'aerial', 'start', C.good, 12, 700),
    ].join('\n'),
    badges: [[584, 166], [482, 46], [436, 116], [330, 196]],
    labels: [
      'From the side, get under the ball',
      'Hit it high at their wall, beside the goal',
      'It comes back down off the wall, into the middle',
      'Your teammate aerials it before the keeper',
    ],
  });
}

function receivePass() {
  return topSteps({
    title: 'Receiving a pass',
    goal: true,
    body: [
      tCar(320, 64, 180, 0.4, 'tcarRed'),
      mate(574, 160, -60), tBall(552, 148),
      dashed([[540, 144], [440, 136], [356, 132]], C.ball, 0.8),
      tCar(330, 290, 0, 0.4), dashed([[330, 272], [338, 170]], C.text, 0.4),
      tCar(340, 164, -8), tBall(352, 132),
      arrowTo(350, 118, 284, 30),
      note(600, 196, 'teammate', 'middle', C.good, 12, 700),
      note(300, 300, 'you', 'end', C.text, 12, 700),
      note(246, 100, 'far corner', 'middle', C.good, 12, 700),
    ].join('\n'),
    badges: [[612, 128], [366, 270], [372, 176], [260, 60]],
    labels: [
      'Watch your teammate: be ready before they pass',
      'Stay in front of the ball, facing the net',
      'Meet it early, before the keeper can step up',
      'Angle your car: send it to the far corner',
    ],
  });
}

const PASS_INPUTS = {
  'passing/infield-pass': { title: 'The infield pass', D: 3.0, slow: 1.5,
    steps: [
      { label: 'Carry it wide', from: 0, to: 1.2 },
      { label: 'Look up, steer inward', from: 1.2, to: 2.0 },
      { label: 'Hit it across', from: 2.0, to: 3.0 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.2, {}], [1.3, { x: -0.5 }], [2.0, {}], [2.08, { x: -1, y: 0 }], [2.4, {}], [2.5, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 2.0]] }, { label: 'Boost', on: [[0.2, 0.9]] }, { label: 'Jump', on: [[2.0, 2.08], [2.12, 2.2]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Drive with it down the side' },
      { from: 1.2, to: 2.0, text: 'Look up, then steer toward the middle' },
      { from: 2.0, to: 3.0, text: 'Side flip into it: across, not at the net' },
    ] },
  'passing/backboard-pass': { title: 'The backboard pass', D: 3.0, slow: 1.5,
    steps: [
      { label: 'Boost to the ball', from: 0, to: 1.0 },
      { label: 'Jump, nose up', from: 1.0, to: 1.8 },
      { label: 'Hit it high', from: 1.8, to: 3.0 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.0, {}], [1.05, { y: 0.6 }], [1.6, {}], [1.7, { y: -0.3 }], [1.9, {}], [2.0, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 1.0]] }, { label: 'Boost', on: [[0.2, 0.9], [1.25, 1.8]] }, { label: 'Jump', on: [[1.0, 1.12], [1.18, 1.26]] }],
    notes: [
      { from: 0, to: 1.0, text: 'Come at the ball from the side' },
      { from: 1.0, to: 1.8, text: 'Double jump, tilt back: aim high' },
      { from: 1.8, to: 3.0, text: 'Hit under it: up onto their wall' },
    ] },
  'passing/receive-the-pass': { title: 'Receiving a pass', D: 3.0, slow: 1.5,
    steps: [
      { label: 'Wait, facing the net', from: 0, to: 1.2 },
      { label: 'Take off early', from: 1.2, to: 2.2 },
      { label: 'Angle it to the corner', from: 2.2, to: 3.0 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.2, {}], [1.25, { y: 0.7 }], [1.6, {}], [1.7, { y: 0 }], [2.2, {}], [2.3, { x: 0.4 }], [2.9, {}], [3.0, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0.4, 1.2]] }, { label: 'Jump', on: [[1.2, 1.32], [1.4, 1.48]] }, { label: 'Boost', on: [[1.4, 2.4]] }, { label: 'Air roll', on: [[2.2, 2.9]] }],
    notes: [
      { from: 0, to: 1.2, text: 'Hold your spot: ready, not chasing' },
      { from: 1.2, to: 2.2, text: 'Jump early, boost to where it will be' },
      { from: 2.2, to: 3.0, text: 'Small air roll: angle it to the corner' },
    ] },
};
write('passing/media/passing-explained.svg', passingExplained());
write('passing/media/infield-pass-steps.svg', infieldPass());
write('passing/media/backboard-pass-steps.svg', backboardPass());
write('passing/media/receive-the-pass-steps.svg', receivePass());
for (const [key, spec] of Object.entries(PASS_INPUTS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, spec));
}
// ---------- kickoffs: spawns, fast kickoff, speed flip, 50/50 ----------
// Real kickoff spawns (one team); the other team is mirrored through the ball.
const KICKOFF_SPAWNS = { diagL: [-2048, -2560], diagR: [2048, -2560], offL: [-256, -3840], offR: [256, -3840], back: [0, -4608] };
const headTo = (X1, Y1, X2, Y2) => { const [a, b] = px(X1, Y1); const [c, d] = px(X2, Y2); return r2((Math.atan2(c - a, -(d - b)) * 180) / Math.PI); };
const pitchCar = (X, Y, deg, op = 1, id = 'tcar') => { const [x, y] = px(X, Y); return `<g opacity="${op}" transform="translate(${x} ${y}) rotate(${deg}) scale(.7)"><use href="#${id}"/></g>`; };
const pitchSpawn = ([X, Y], op = 1, id = 'tcar') => pitchCar(X, Y, headTo(X, Y, 0, 0), op, id);
const theirSpawn = ([X, Y]) => pitchSpawn([-X, -Y], 0.35, 'tcarRed');

function kickoffsExplained() {
  const spawns = Object.values(KICKOFF_SPAWNS);
  const H = Math.ceil(PITCH_BOTTOM + 30 + 4 * 24 + 22);
  const [lx, ly] = px(...KICKOFF_SPAWNS.diagL);
  const [rx, ry] = px(...KICKOFF_SPAWNS.diagR);
  const parts = [pitch(),
    ...spawns.map(theirSpawn),
    pathLine([[-1800, -2250], [-330, -410]]),
    ...spawns.map((p) => pitchSpawn(p)),
    topBall(0, 0),
    note(lx, ly - 22, 'left', 'middle', C.text, 11, 700), note(rx, ry + 30, 'right', 'middle', C.text, 11, 700),
    badge(r2(lx - 30), ly, 1), badge(r2(rx - 30), ry, 1),
    fieldBadge(-256, -3840, 2, -2, -24), fieldBadge(0, -4608, 3, 0, 26),
    fieldBadge(-1100, -1380, 4, 14, -16),
    pitchNotes([
      'Diagonal: the closest spots, one each side',
      'Off-center: a bit further back',
      'Back center: the furthest, in front of your goal',
      'Closest goes. Two tied? Left goes (the other team is mirrored)',
    ]),
    note(W - 12, H - 8, 'View from above · real kickoff spots', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, NEW_DEFS, parts.join('\n'), 'Kickoff spots from above: where you start and who goes');
}

// A kickoff from the left diagonal, on the real field, zoomed in on the path.
const KZ = 1.5;
const KOX = 116;
const KOY = 78;
const KSH = Math.round((392 - KOY) * KZ);
const kz = (X, Y) => { const [x, y] = px(X, Y); return [r2((x - KOX) * KZ), r2((y - KOY) * KZ)]; };
function kickoffRun(m) {
  const H = Math.ceil(KSH + 30 + m.notes.length * 24 + 4);
  const field = [pitch(m.hot || []),
    theirSpawn(KICKOFF_SPAWNS.diagL), pathLine([[1800, 2250], [700, 870]], C.muted, '4 8'),
    pathLine([[-1820, -2275], [-330, -410]]),
    ...m.cars.map(([X, Y, d, op]) => pitchCar(X, Y, d, op)),
    topBall(0, 0),
  ].join('\n');
  const parts = [
    `<defs><clipPath id="kzclip"><rect width="${W}" height="${KSH}"/></clipPath></defs>`,
    `<rect width="${W}" height="${KSH}" fill="${C.bg}"/>`,
    `<g clip-path="url(#kzclip)"><g transform="scale(${KZ}) translate(${-KOX} ${-KOY})">${field}</g></g>`,
    ...m.badges.map(([X, Y, dx, dy], i) => { const [x, y] = kz(X, Y); return badge(r2(x + dx), r2(y + dy), i + 1); }),
    ...(m.labels || []).map(([X, Y, dx, dy, t, color, anchor]) => { const [x, y] = kz(X, Y); return note(r2(x + dx), r2(y + dy), t, anchor || 'middle', color, 12, 700); }),
    note(...kz(0, 0).map((v, i) => r2(v + (i ? 40 : 0))), 'ball', 'middle', C.muted, 11, 600),
    note(...kz(2048, 2560).map((v, i) => r2(v + (i ? 40 : 0))), 'them', 'middle', '#ef4444', 12, 700),
    pitchNotes(m.notes, KSH + 30),
    note(W - 12, H - 8, 'View from above · real kickoff spot, simplified', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, NEW_DEFS, parts.join('\n'), `${m.title}: step by step`);
}

const KICK_DIR = headTo(-2048, -2560, 0, 0);
function fastKickoffSteps() {
  return kickoffRun({
    title: 'The fast kickoff',
    hot: [[-1788, -2300]],
    cars: [[-2048, -2560, KICK_DIR, 1], [-1350, -1690, KICK_DIR, 0.45], [-800, -1000, KICK_DIR, 0.45], [-380, -475, KICK_DIR, 1]],
    badges: [[-2048, -2560, -40, -16], [-1788, -2300, 26, -30], [-1350, -1690, 26, -34], [-800, -1000, 26, -34], [-380, -475, 26, -34]],
    labels: [[-1788, -2300, -14, 40, 'small pad', '#ffd166', 'end'], [-1350, -1690, -22, 40, 'flip', C.accent, 'end'], [-800, -1000, -22, 40, 'land', C.text, 'end'], [-380, -475, -22, 44, 'flip', C.accent, 'end']],
    notes: [
      'Boost and throttle from the start: hold boost all the way',
      'Drive over the small pad in front of you',
      'About a third of the way: jump and front flip for speed',
      'Land on your wheels, still boosting, aimed at the middle',
      'One car length away: flip into the ball',
    ],
  });
}

function speedFlipSteps() {
  return kickoffRun({
    title: 'The speed flip',
    cars: [[-2048, -2560, KICK_DIR + 18, 1], [-1500, -1875, KICK_DIR - 40, 0.45], [-720, -900, KICK_DIR, 0.45], [-380, -475, KICK_DIR, 1]],
    badges: [[-2048, -2560, -40, -16], [-1500, -1875, 26, -36], [-1110, -1390, 26, -34], [-720, -900, 26, -34], [-380, -475, 26, -34]],
    labels: [[-2048, -2560, -84, 42, 'nose a little away', C.muted, 'start'], [-1500, -1875, -24, 42, 'diagonal flip', C.accent, 'end'], [-1110, -1390, -22, 34, 'cancel', C.accent, 'end'], [-720, -900, -22, 40, 'land flat', C.text, 'end'], [-380, -475, -22, 44, 'flip', C.accent, 'end']],
    notes: [
      'Boost from the start, nose turned a little away',
      'Jump, then flip diagonally forward toward the ball',
      'Straight away, pull the stick back: the flip cancels',
      'Hold air roll, land flat on your wheels, keep boosting',
      'Flip into the ball, as in the fast kickoff',
    ],
  });
}

function winTheFiftySteps() {
  return topSteps({
    title: 'Win the 50/50',
    body: [
      tCar(320, 96, 180, 0.8, 'tcarRed'), note(346, 92, 'them', 'start', '#ef4444', 12, 700),
      tCar(320, 296, 0, 0.4), dashed([[320, 274], [320, 256]], C.text, 0.4),
      tCar(320, 232, 0),
      tBall(320, 160),
      `<path d="M290,176 L290,208 M284,176 h12 M284,208 h12" stroke="${C.muted}" stroke-width="2"/>`,
      note(278, 196, 'about a car length', 'end', C.muted, 12, 600),
      arrowTo(306, 146, 214, 40),
      note(204, 30, 'their side', 'end', C.good, 12, 700),
      note(296, 300, 'you', 'end', C.text, 12, 700),
    ].join('\n'),
    badges: [[358, 286], [312, 192], [358, 232], [246, 96]],
    labels: [
      'Line up with the middle of the ball, head-on',
      'Wait until you are about one car length away',
      'Flip straight in: the whole car hits the ball',
      'Through the middle, it goes to their side: follow it',
    ],
  });
}

function kickoffRoles() {
  const H = Math.ceil(PITCH_BOTTOM + 30 + 3 * 24 + 22);
  const { diagL, diagR, back } = KICKOFF_SPAWNS;
  const parts = [pitch([[3072, -4096], [0, -2816]]),
    ...[diagL, diagR, back].map(theirSpawn),
    pathLine([[-1800, -2250], [-330, -410]]),
    pathLine([[0, -4300], [0, -2500]], C.accent, '6 6'),
    pathLine([[2200, -2800], [2900, -3800]], C.accent, '6 6'),
    pitchSpawn(diagL), pitchSpawn(diagR), pitchSpawn(back),
    pitchCar(0, -2300, 90, 0.45), pitchCar(3000, -3950, 150, 0.45),
    topBall(0, 0),
    fieldBadge(-1100, -1380, 1, 14, -16), fieldBadge(0, -3300, 2, 0, -22), fieldBadge(2600, -3300, 3, 18, 6),
    pitchNotes([
      'Go: the closest player takes the kickoff',
      'Cheat up: a little toward the middle, ready for the ball',
      'Get boost: the big pad in the back corner, then back to the net',
    ]),
    note(W - 12, H - 8, 'View from above · a 3v3 kickoff, simplified', 'end', C.muted, 11, 400),
  ];
  return svgDoc(W, H, NEW_DEFS, parts.join('\n'), 'Kickoff roles: go, cheat up, get boost');
}

const KICKOFF_INPUTS = {
  'kickoffs/fast-kickoff': { title: 'The fast kickoff', D: 4.0, slow: 1.5,
    steps: [
      { label: 'Boost and throttle', from: 0, to: 1.0 },
      { label: 'Jump, front flip for speed', from: 1.0, to: 1.6 },
      { label: 'Land, keep boosting', from: 1.6, to: 3.0 },
      { label: 'Flip into the ball', from: 3.0, to: 4.0 },
    ],
    stick: [[0, { x: 0, y: 0 }], [1.12, {}], [1.15, { y: -1 }], [1.35, {}], [1.4, { y: 0 }], [3.12, {}], [3.15, { y: -1 }], [3.35, {}], [3.4, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 4.0]] }, { label: 'Boost', on: [[0, 3.4]] }, { label: 'Jump', on: [[1.0, 1.08], [1.15, 1.22], [3.0, 3.08], [3.15, 3.22]] }],
    notes: [
      { from: 0, to: 1.0, text: 'Hold boost from the very start' },
      { from: 1.0, to: 1.6, text: 'Jump, then stick forward + jump: front flip' },
      { from: 1.6, to: 3.0, text: 'Wheels down, boost still held' },
      { from: 3.0, to: 4.0, text: 'Close to the ball: flip into its middle' },
    ] },
  'kickoffs/speed-flip': { title: 'The speed flip', D: 3.2, slow: 2,
    steps: [
      { label: 'Boost, nose a little away', from: 0, to: 0.6 },
      { label: 'Jump, flip diagonally', from: 0.6, to: 0.85 },
      { label: 'Pull back: cancel', from: 0.85, to: 1.3 },
      { label: 'Air roll, land flat', from: 1.3, to: 2.2 },
      { label: 'Keep boosting', from: 2.2, to: 3.2 },
    ],
    stick: [[0, { x: 0, y: 0 }], [0.1, { x: 0.35 }], [0.5, {}], [0.6, { x: 0 }], [0.7, {}], [0.74, { x: -0.7, y: -0.7 }], [0.82, {}], [0.86, { x: 0, y: 1 }], [1.25, {}], [1.3, { y: 0 }], [1.35, {}], [1.4, { x: -0.5 }], [2.1, {}], [2.2, { x: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3.2]] }, { label: 'Boost', on: [[0, 3.2]] }, { label: 'Jump', on: [[0.6, 0.68], [0.74, 0.82]] }, { label: 'Air roll', on: [[1.3, 2.2]] }],
    notes: [
      { from: 0, to: 0.6, text: 'Boost on, turn the nose a little right' },
      { from: 0.6, to: 0.85, text: 'Jump, then stick forward-left + jump' },
      { from: 0.85, to: 1.3, text: 'At once: stick straight back' },
      { from: 1.3, to: 2.2, text: 'Air roll to keep the car level' },
      { from: 2.2, to: 3.2, text: 'Wheels down, still boosting' },
    ] },
  'kickoffs/win-the-fifty': { title: 'Win the 50/50', D: 3.0, slow: 1.5,
    steps: [
      { label: 'Boost, aim at the middle', from: 0, to: 1.6 },
      { label: 'Wait: one car length', from: 1.6, to: 2.0 },
      { label: 'Flip straight in', from: 2.0, to: 2.4 },
      { label: 'Follow it up', from: 2.4, to: 3.0 },
    ],
    stick: [[0, { x: 0, y: 0 }], [2.1, {}], [2.12, { y: -1 }], [2.35, {}], [2.4, { y: 0 }]],
    buttons: [{ label: 'Throttle', on: [[0, 3.0]] }, { label: 'Boost', on: [[0, 1.6], [2.4, 3.0]] }, { label: 'Jump', on: [[2.0, 2.08], [2.12, 2.2]] }],
    notes: [
      { from: 0, to: 1.6, text: 'Head-on, lined up with the middle' },
      { from: 1.6, to: 2.0, text: 'Not yet: let them commit first' },
      { from: 2.0, to: 2.4, text: 'Jump, stick forward + jump: front flip' },
      { from: 2.4, to: 3.0, text: 'Watch where it goes, chase it' },
    ] },
};
write('kickoffs/media/kickoffs-explained.svg', kickoffsExplained());
write('kickoffs/media/fast-kickoff-steps.svg', fastKickoffSteps());
write('kickoffs/media/speed-flip-steps.svg', speedFlipSteps());
write('kickoffs/media/win-the-fifty-steps.svg', winTheFiftySteps());
write('kickoffs/media/kickoff-roles.svg', kickoffRoles());
for (const [key, spec] of Object.entries(KICKOFF_INPUTS)) {
  const [course, name] = key.split('/');
  write(`${course}/media/${name}-inputs-clip.svg`, inputsClip(key, spec));
}
console.log('Done.');
