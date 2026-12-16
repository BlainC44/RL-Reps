// RL Reps front end — a tiny hash-routed single-page app, no framework.
// Routes:  /  ·  /login  ·  /register  ·  /course/:id  ·  /course/:id/:unitId
//          /account  ·  /forgot-password  ·  /reset-password?token=…  ·  /advertise  ·  /founder
//          /create (make a course: your courses + the guide)  ·  /create/:id (editor)
//          /made/:id  ·  /made/:id/:n   (member-made courses, shared by link)
//          /packs?q=&category=&tier=&featured=1&page=   (the training pack finder)
//          /replays  ·  /replays/new  ·  /replays/:id   (Replay lab, public/replay-lab.js)
//          /messages  ·  /messages/new[?pack=CODE&to=name]  ·  /messages/:name  ·  /messages/g/:id  ·  /friends  ·  /u/:name
// Real addresses (history API), so every page can be found by search engines. The
// server sends each page ready-made (lib/pages.js); this script then takes over.
// Old #/ links (bookmarks, emails) are turned into the new addresses on load.

const app = document.getElementById('app');
const nav = document.getElementById('nav');
let me = { user: null }; // from GET /api/v1/users/me

// ---------- utilities ----------
// Calls the REST API (/api/v1). Errors come back as { error: { code, message } }.
async function api(path, options = {}) {
  const res = await fetch(`/api/v1${path}`, {
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    credentials: 'same-origin',
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error?.message || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const progressPath = (courseId, unitId) => `/users/me/progress/${encodeURIComponent(courseId)}/${encodeURIComponent(unitId)}`;

// h('div', {class: 'x', onclick: fn}, child, 'text', ...) — builds DOM safely.
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only for server-rendered course Markdown and the fixed icons above
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

// Puts nodes into el, skipping empty ones. (replaceChildren on its own would show
// a null, e.g. a pager with only one page, as the word "null".)
function fill(el, ...nodes) {
  el.replaceChildren(...nodes.flat().filter((n) => n != null && n !== false));
}

function render(...nodes) {
  fill(app, ...nodes);
  window.scrollTo(0, 0);
}

// Where we are: the address without the site, e.g. "/course/flip-resets?x=1".
const here = () => location.pathname + location.search;

// Goes to a page of the site without reloading. (Also takes an old "#/…" address.)
function navigate(to) {
  to = String(to).replace(/^#/, '') || '/';
  if (to !== here()) history.pushState(null, '', to);
  route();
}

// The tab title and description for this page (the server sends the same ones
// for the first page, see lib/pages.js).
const SITE_DESCRIPTION = 'Free, short Rocket League training courses: aerials, recoveries, shooting, defense and more. Run the drills, track your reps, and pick up where you left off tomorrow.';
// Same titles as the ready-made pages (courseTitle/lessonTitle in lib/pages.js).
const courseTitle = (c) => `Rocket League ${c.title}: Free Training Course`;
const lessonTitle = (c, u) => `${u.title} · Rocket League ${c.title}`;
function setPage(title, description) {
  document.title = title ? `${title} | RL Reps` : 'RL Reps: Free Rocket League Training Courses';
  document.querySelector('meta[name="description"]')?.setAttribute('content', description || SITE_DESCRIPTION);
  document.querySelector('link[rel="canonical"]')?.setAttribute('href', location.origin + location.pathname);
}

function progressBar(done, total) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 },
    h('div', { class: 'progress-fill', style: `width:${pct}%` }));
}

const TYPE_LABEL = { text: 'Lesson', video: 'Video', drill: 'Drill' };

// One icon per course category (course.json "category"; labels in lib/courses.js).
// Original line drawings on a 24×24 grid, drawn in the current text color.
const CATEGORY_ICONS = {
  // goalie glove with a wrist strap
  defense: '<rect x="7.5" y="18.5" width="9" height="3" rx="1"/><path d="M8 18.5V14L5.3 11.3a1.3 1.3 0 0 1 1.84-1.84L8.5 10.8V5.5a1.25 1.25 0 0 1 2.5 0V4.5a1.25 1.25 0 0 1 2.5 0V5a1.25 1.25 0 0 1 2.5 0v1.5a1.25 1.25 0 0 1 2.5 0V14c0 2-1 3.6-2.5 4.5Z"/><path d="M11 5.5V10M13.5 4.5V10M16 5V10M8.5 15.6h9.3"/>',
  // brain: reading the play, boost and recovery decisions
  'boost-recovery': '<path d="M12 5a3 3 0 0 0-5.2 1.3 3 3 0 0 0-2.3 4.2 3 3 0 0 0 .6 5 3 3 0 0 0 3.4 3.6A2.5 2.5 0 0 0 12 18.5Z"/><path d="M12 5a3 3 0 0 1 5.2 1.3 3 3 0 0 1 2.3 4.2 3 3 0 0 1-.6 5 3 3 0 0 1-3.4 3.6A2.5 2.5 0 0 1 12 18.5"/><path d="M8.3 9.3c1.4.2 2 1 2.1 2.2M15.7 9.3c-1.4.2-2 1-2.1 2.2M7.4 14.2c1.6-.4 2.8.1 3.3 1.2M16.6 14.2c-1.6-.4-2.8.1-3.3 1.2"/>',
  // ball flying with speed lines: a shot
  offense: '<circle cx="15" cy="12" r="5.5"/><path d="M15 10l1.9 1.38-.72 2.24h-2.36l-.72-2.24Z"/><path d="M15 10V6.5M16.9 11.38l3.3-1.08M16.18 13.62l2 2.88M13.82 13.62l-2 2.88M13.1 11.38l-3.3-1.08"/><path d="M2.5 9H7M1.5 12H8.5M2.5 15H7"/>',
  // wing: in the air
  aerial: '<path d="M21 5C14.5 5.5 8 8.5 3.5 14H9l-1.8 2.6H12l-1.2 2.4c5.5-.6 9.8-5.6 10.2-14Z"/><path d="M9 14c3-2.8 6.6-5 10.2-6.4M12 16.6c2.4-2 4.8-4.4 6.6-7.2"/>',
};
const CATEGORY_LABEL = { defense: 'Defense', offense: 'Offense', 'boost-recovery': 'Boost & recovery', aerial: 'Aerials & car control' };

// The round category badge shown in the top right corner of course and lesson cards.
function categoryIcon(category, extraClass = '') {
  if (!CATEGORY_ICONS[category]) return null;
  return h('span', { class: `cat-icon cat-${category} ${extraClass}`.trim(), role: 'img', 'aria-label': CATEGORY_LABEL[category], title: CATEGORY_LABEL[category],
    html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CATEGORY_ICONS[category]}</svg>` });
}

function errorView(err) {
  render(h('div', { class: 'empty' }, h('h1', {}, 'Something went wrong'), h('p', {}, err.message), h('a', { href: '/', class: 'btn' }, 'Back to courses')));
}

// ---------- nav ----------
async function refreshMe() {
  try {
    const { username, email, streak, resume, unreadMessages, friendRequests, discord, discordAvailable } = await api('/users/me');
    me = { user: { username, email, discord, discordAvailable }, streak, resume, unreadMessages, friendRequests };
  } catch (err) {
    if (err.status !== 401) throw err;
    me = { user: null }; // signed out
  }
  nav.replaceChildren(
    // filter(Boolean): replaceChildren() would render a null entry as the text "null"
    h('a', { class: 'nav-link', href: '/packs' }, 'Pack finder'),
    h('a', { class: 'nav-link', href: '/create' }, 'Make a course'),
    h('a', { class: 'nav-link replays-link', href: '/replays' }, 'Replay lab'),
    ...(me.user
      ? [
          me.streak && me.streak.days > 0
            ? h('span', { class: 'streak', title: 'Days in a row with at least one completed unit' }, `🔥 ${me.streak.days}-day streak`)
            : null,
          h('a', { class: 'nav-link friends-link', href: '/friends', title: me.friendRequests ? `Friends: ${me.friendRequests} requests` : 'Friends' }, 'Friends',
            me.friendRequests ? h('span', { class: 'nav-badge' }, String(me.friendRequests)) : null),
          h('a', { class: 'nav-link messages-link', href: '/messages', title: me.unreadMessages ? `Messages: ${me.unreadMessages} new` : 'Messages' }, 'Messages',
            me.unreadMessages ? h('span', { class: 'nav-badge' }, me.unreadMessages > 99 ? '99+' : String(me.unreadMessages)) : null),
          h('a', { class: 'who', href: '/account', title: 'Account settings' }, me.user.username),
          h('button', { class: 'btn ghost small', onclick: logout }, 'Log out'),
        ]
      : [h('a', { href: '/login', class: 'btn ghost small' }, 'Log in'), h('a', { href: '/register', class: 'btn small' }, 'Sign up')]
    ).filter(Boolean),
  );
}

async function logout() {
  await api('/sessions/current', { method: 'DELETE' });
  await refreshMe();
  navigate('/');
}

// ---------- views ----------
// Homepage hero picture (a Rocket League screenshot in public/img/, used under license from Epic Games).
// Empty = no picture.
const HERO_IMAGE = '/img/hero.jpg';

async function catalogView() {
  const page = Math.max(1, Number.parseInt(pageParams().get('page'), 10) || 1);
  const { courses, pagination } = await api(`/courses?page=${page}&perPage=${COURSES_PER_PAGE}`);
  const nodes = [];

  if (me.user && me.resume && !me.resume.finished) {
    nodes.push(
      h('section', { class: 'resume' },
        h('div', {},
          h('p', { class: 'eyebrow' }, me.streak.practicedToday ? 'Nice work today — keep going' : 'Today’s reps'),
          h('h2', {}, me.resume.courseTitle),
          h('p', { class: 'muted' }, `Next up: ${me.resume.nextUnitTitle}`)),
        h('a', { class: 'btn big', href: `/course/${me.resume.courseId}/${me.resume.nextUnitId}` }, 'Continue')),
    );
  } else if (!me.user) {
    nodes.push(
      h('section', { class: `hero${HERO_IMAGE ? ' has-picture' : ''}`, style: HERO_IMAGE ? `--hero-image: url("${HERO_IMAGE}")` : null },
        h('h1', {}, 'Get your reps in.'),
        h('p', { class: 'lead' }, 'Short, structured Rocket League courses for deliberate practice. Pick a course, run the drills, and pick up where you left off tomorrow.'),
        h('a', { class: 'btn big', href: '/register' }, 'Create a free account')),
    );
  }

  // Search: results replace the course list as you type; an empty box shows every course.
  const input = h('input', {
    type: 'search', class: 'search-input', name: 'q', autocomplete: 'off', spellcheck: 'false',
    placeholder: 'Search courses, lessons and training packs', 'aria-label': 'Search courses, lessons and training packs',
    value: searchQueryFromHash() || null,
  });
  const body = h('div', { class: 'catalog-body' });
  let timer;
  let seq = 0;
  async function update() {
    const q = input.value.trim();
    history.replaceState(null, '', q ? `/?q=${encodeURIComponent(q)}` : page > 1 ? `/?page=${page}` : '/');
    const mine = ++seq;
    if (!q) return fill(body, ...catalogGroups(courses, pagination));
    try {
      const r = await api(`/search?q=${encodeURIComponent(q)}&perPage=${RESULTS_PER_PAGE}`);
      if (mine === seq) fill(body, ...searchResults(r, clear));
    } catch (err) {
      if (mine === seq) fill(body, h('p', { class: 'error' }, err.message));
    }
  }
  function clear() {
    input.value = '';
    update();
    input.focus();
  }
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(update, 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      clear();
    }
  });
  nodes.push(
    h('form', { class: 'search', role: 'search', onsubmit: (e) => {
      // Enter opens the top result.
      e.preventDefault();
      const first = body.querySelector('a.card, a.result');
      if (first) navigate(first.getAttribute('href'));
    } }, input, h('kbd', { class: 'search-kbd', 'aria-hidden': 'true', title: 'Press / to search' }, '/')),
    body,
    h('section', { class: 'maker-promo' },
      h('div', {},
        h('p', { class: 'eyebrow' }, 'New · Replay lab'),
        h('h2', {}, 'Break down your own replays'),
        h('p', { class: 'muted' }, 'Drop in a replay from your Demos folder. Pause on the moment it went wrong, slow it down, and draw what you should have done.')),
      h('a', { class: 'btn big', href: '/replays' }, 'Open the Replay lab')),
    h('section', { class: 'maker-promo' },
      h('div', {},
        h('p', { class: 'eyebrow' }, 'Make a course'),
        h('h2', {}, 'Got a skill to teach?'),
        h('p', { class: 'muted' }, 'Pick what you want to make and a step-by-step guide builds the outline for you. Share it with your team by link.')),
      h('a', { class: 'btn big', href: '/create' }, 'Make your own course')),
  );
  render(...nodes);
  await update();
  // Arriving on a later page: start at the course list, not the top of the site.
  if (page > 1 && !input.value) document.querySelector('.section-title')?.scrollIntoView();
}

// Every course, grouped under its "section" label (e.g. "For beginners"), keeping course order.
function catalogGroups(courses, pagination) {
  const nodes = [h('h2', { class: 'section-title' }, 'Courses',
    pagination && pagination.totalPages > 1 ? h('span', { class: 'section-page muted' }, `Page ${pagination.page} of ${pagination.totalPages}`) : null)];
  if (!courses.length) {
    nodes.push(h('p', { class: 'muted' }, 'No courses yet. Add one under courses/ — see the README.'));
  }
  const groups = [];
  for (const c of courses) {
    const label = c.section || '';
    let g = groups.find((x) => x.label === label);
    if (!g) groups.push((g = { label, courses: [] }));
    g.courses.push(c);
  }
  for (const g of groups) {
    if (g.label) nodes.push(h('h3', { class: 'group-title' }, g.label));
    nodes.push(courseGrid(g.courses));
  }
  if (pagination && pagination.page > pagination.totalPages) {
    nodes.push(h('p', { class: 'muted' }, 'That page is past the end. ', h('a', { href: '/' }, 'Back to page 1')));
  }
  // Page changes go through the URL, so Back returns to the previous page.
  nodes.push(pager(pagination, (n) => { navigate(n > 1 ? `/?page=${n}` : '/'); }, 'Course pages'));
  return nodes;
}

// ---------- search ----------
function pageParams() {
  return new URLSearchParams(location.search);

}

function searchQueryFromHash() {
  return pageParams().get('q') || '';
}

// ---------- paging ----------
const COURSES_PER_PAGE = 12;
const RESULTS_PER_PAGE = 8;

// Page numbers to show: always the first and last, the current one and its neighbours,
// with gaps ("…") in between. 1 … 4 5 6 … 12
function pageList(page, total) {
  const keep = new Set([1, total, page - 1, page, page + 1].filter((n) => n >= 1 && n <= total));
  const out = [];
  let prev = 0;
  for (const n of [...keep].sort((a, b) => a - b)) {
    if (n - prev === 2) out.push(prev + 1); // a gap of one page: show it instead of "…"
    else if (n - prev > 2) out.push('…');
    out.push(n);
    prev = n;
  }
  return out;
}

// A pager for an API "pagination" object. go(n) shows page n. Nothing when it all fits on one page.
function pager(p, go, label) {
  if (!p || p.totalPages <= 1) return null;
  const from = (p.page - 1) * p.perPage + 1;
  const to = Math.min(p.page * p.perPage, p.total);
  const btn = (text, n, attrs = {}) =>
    h('button', { type: 'button', class: 'page-btn', onclick: () => go(n), ...attrs }, text);
  return h('nav', { class: 'pager', 'aria-label': label },
    h('span', { class: 'pager-count muted' }, `${from}–${to} of ${p.total}`),
    h('div', { class: 'pager-pages' },
      btn('‹ Prev', p.page - 1, { disabled: p.page <= 1, 'aria-label': 'Previous page' }),
      pageList(p.page, p.totalPages).map((n) => (n === '…'
        ? h('span', { class: 'page-gap', 'aria-hidden': 'true' }, '…')
        : btn(String(n), n, n === p.page ? { 'aria-current': 'page', class: 'page-btn current' } : { 'aria-label': `Page ${n}` }))),
      btn('Next ›', p.page + 1, { disabled: p.page >= p.totalPages, 'aria-label': 'Next page' })));
}

// Wraps the words that match the search in <mark>. Returns text and elements, never HTML.
function hl(text, terms) {
  text = String(text ?? '');
  const words = (terms || []).filter((t) => /^[a-z0-9]+$/i.test(t)).sort((a, b) => b.length - a.length);
  if (!words.length) return text;
  const out = [];
  let last = 0;
  for (const m of text.matchAll(new RegExp(`\\b(?:${words.join('|')})[a-z0-9]*`, 'gi'))) {
    out.push(text.slice(last, m.index), h('mark', {}, m[0]));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const GROUPS = {
  courses: { title: 'Courses', noun: 'course' },
  lessons: { title: 'Lessons', noun: 'lesson' },
  packs: { title: 'Training packs', noun: 'training pack' },
};

function searchResults(r, clear) {
  const terms = r.terms;
  if (!r.total) {
    return [h('div', { class: 'search-empty' },
      h('p', {}, `No matches for “${r.query}”.`),
      h('p', { class: 'muted' }, 'Try fewer or shorter words, like “aerial”, “boost” or “half flip”.'),
      h('button', { type: 'button', class: 'btn ghost small', onclick: clear }, 'Show all courses'))];
  }
  const counts = Object.keys(GROUPS)
    .filter((t) => r[t].total)
    .map((t) => plural(r[t].total, GROUPS[t].noun))
    .join(' · ');
  const nodes = [h('p', { class: 'search-summary muted' }, `${counts} for “${r.query}”`)];
  for (const type of Object.keys(GROUPS)) {
    if (r[type].total) nodes.push(resultGroup(type, r[type], r.query, terms));
  }
  return nodes;
}

// One group of results (courses, lessons or packs) with its own pager. Changing page
// swaps only this group and keeps its heading in view.
function resultGroup(type, group, query, terms) {
  const section = h('section', { class: 'result-group' });
  function show(g) {
    const list = type === 'courses' ? courseGrid(g.items, terms)
      : type === 'lessons' ? h('div', { class: 'results' }, g.items.map((l) => lessonResult(l, terms)))
        : h('div', { class: 'results' }, g.items.map((p) => packResult(p, terms)));
    fill(section,
      h('h3', { class: 'group-title' }, GROUPS[type].title,
        type === 'packs' ? h('a', { class: 'group-link', href: `/packs?q=${encodeURIComponent(query)}` }, 'Open in the pack finder →') : null),
      list,
      pager(g.pagination, go, `${GROUPS[type].title} pages`));
  }
  async function go(n) {
    section.classList.add('loading');
    try {
      const r = await api(`/search?q=${encodeURIComponent(query)}&type=${type}&page=${n}&perPage=${RESULTS_PER_PAGE}`);
      show(r[type]);
      if (section.getBoundingClientRect().top < 0) section.scrollIntoView();
    } finally {
      section.classList.remove('loading');
    }
  }
  show(group);
  return section;
}

function lessonResult(l, terms) {
  return h('a', { class: 'result', href: `/course/${encodeURIComponent(l.courseId)}/${encodeURIComponent(l.unitId)}` },
    categoryIcon(l.courseCategory, 'corner'),
    h('div', { class: 'result-meta' }, h('span', { class: 'tag subtle' }, TYPE_LABEL[l.type] || 'Lesson'), h('span', {}, l.courseTitle)),
    h('strong', { class: 'result-title' }, hl(l.title, terms)),
    l.snippet ? h('p', { class: 'muted' }, hl(l.snippet, terms)) : null);
}

function packResult(p, terms) {
  return h('div', { class: 'result' },
    h('div', { class: 'result-meta' },
      p.difficulty ? h('span', { class: 'tag subtle' }, p.difficulty) : null,
      p.featured ? h('span', { class: 'tag featured' }, 'Featured by Psyonix') : null),
    h('strong', { class: 'result-title' }, hl(p.name, terms), p.creator ? h('span', { class: 'pack-by' }, ' by ', hl(p.creator, terms)) : null),
    h('div', { class: 'pack-code' }, h('code', {}, p.code), h('button', { type: 'button', class: 'btn small copy-code', 'data-code': p.code, 'aria-label': `Copy code ${p.code}` }, 'Copy'),
      me.user ? h('button', { type: 'button', class: 'btn ghost small send-pack', 'data-code': p.code, 'data-name': p.name, 'aria-label': `Send ${p.name} to a player` }, 'Send to a player') : null),
    p.usedIn.find((u) => u.why) ? h('p', { class: 'result-why' }, hl(p.usedIn.find((u) => u.why).why, terms)) : null,
    h('p', { class: 'result-used muted' }, 'Used in ', p.usedIn.flatMap((u, i) => [
      i ? ', ' : null,
      h('a', { href: `/course/${encodeURIComponent(u.courseId)}/${encodeURIComponent(u.unitId)}` }, `${u.courseTitle}: ${u.unitTitle}`),
    ])));
}

// Press "/" anywhere on the course list to jump to the search box.
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  const box = document.querySelector('.search-input');
  if (box) {
    e.preventDefault();
    box.focus();
    box.select();
  }
});

// A card's cover: the picture, or (when the course has a "coverClip") a short muted
// loop that plays like a GIF while the card is on screen. Visitors who ask for
// less motion keep the still picture.
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const clipWatcher = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting && !reduceMotion.matches) target.play().catch(() => {});
        else target.pause();
      }
    }, { rootMargin: '100px' })
  : null;

function coverMedia(cover, cls) {
  if (!cover.clip || !clipWatcher || reduceMotion.matches) {
    return h('img', { class: cls, src: cover.src, alt: '', loading: 'lazy' });
  }
  const v = h('video', { class: cls, src: cover.clip, poster: cover.src, muted: true, loop: true, playsinline: true, preload: 'none', 'aria-hidden': 'true', disablepictureinpicture: true });
  v.muted = true; // the attribute alone doesn't always count for autoplay
  clipWatcher.observe(v);
  return v;
}

function courseGrid(courses, terms = []) {
  return (
    h('div', { class: 'grid' },
      courses.map((c) =>
        h('a', { class: `card${c.cover ? ' has-cover' : ''}`, href: `/course/${c.id}` },
          c.cover ? coverMedia(c.cover, 'card-cover') : null,
          categoryIcon(c.category, 'corner'),
          h('div', { class: 'card-meta' },
            c.game ? h('span', { class: 'tag' }, c.game) : null,
            c.level ? h('span', { class: 'tag subtle' }, c.level) : null),
          h('h3', {}, hl(c.title, terms)),
          h('p', { class: 'muted' }, hl(c.summary, terms)),
          h('div', { class: 'card-foot' },
            h('span', {}, `${c.unitCount} units${c.estimatedMinutes ? ` · ~${c.estimatedMinutes} min` : ''}`),
            me.user ? h('span', {}, c.completedCount === c.unitCount ? '✓ Done' : `${c.completedCount}/${c.unitCount}`) : null),
          me.user ? progressBar(c.completedCount, c.unitCount) : null),
      ))
  );
}

function authView(mode) {
  const isLogin = mode === 'login';
  const error = h('p', { class: 'error', role: 'alert' });
  const form = h('form', { class: 'auth', onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    error.textContent = '';
    try {
      const body = { username: fd.get('username'), password: fd.get('password') };
      if (!isLogin) body.email = fd.get('email');
      await api(isLogin ? '/sessions' : '/users', { method: 'POST', body });
      await refreshMe();
      const back = sessionStorage.getItem('rlreps_after_login');
      sessionStorage.removeItem('rlreps_after_login');
      navigate(back || '/');
    } catch (err) {
      error.textContent = err.message;
    }
  } },
    h('h1', {}, isLogin ? 'Log in' : 'Create your account'),
    h('label', {}, 'Username', h('input', { name: 'username', autocomplete: 'username', required: true, minlength: 3, maxlength: 24, pattern: '[A-Za-z0-9_\\-]+' })),
    isLogin ? null : h('label', {}, 'Email',
      h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254 }),
      h('span', { class: 'hint' }, 'Only used to reset your password if you forget it.')),
    h('label', {}, 'Password', h('input', { name: 'password', type: 'password', autocomplete: isLogin ? 'current-password' : 'new-password', required: true, minlength: isLogin ? null : 8 })),
    isLogin ? h('a', { class: 'forgot-link', href: '/forgot-password' }, 'Forgot password?') : null,
    error,
    h('button', { class: 'btn big', type: 'submit' }, isLogin ? 'Log in' : 'Sign up'),
    h('p', { class: 'muted' }, isLogin ? 'New here? ' : 'Already have an account? ',
      h('a', { href: isLogin ? '/register' : '/login' }, isLogin ? 'Create an account' : 'Log in')),
  );
  render(form);
  form.querySelector('input').focus();
}

// ---------- account ----------

// A form that shows a message under its fields and disables its button while saving.
// onSubmit(formData) returns a success message (or nothing).
function accountForm(attrs, onSubmit, ...fields) {
  const status = h('p', { class: 'form-status', role: 'status' });
  const form = h('form', { ...attrs, onsubmit: async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type=submit]');
    status.textContent = '';
    status.className = 'form-status';
    button.disabled = true;
    try {
      const ok = await onSubmit(new FormData(form), form);
      if (ok) {
        status.textContent = ok;
        status.classList.add('ok');
      }
    } catch (err) {
      status.textContent = err.message;
      status.classList.add('error');
    } finally {
      button.disabled = false;
    }
  } }, ...fields, status);
  return form;
}

const passwordInput = (name, autocomplete, extra = {}) =>
  h('input', { name, type: 'password', autocomplete, required: true, ...extra });

function sameNewPasswords(fd) {
  if (fd.get('newPassword') !== fd.get('confirmPassword')) throw new Error('The two new passwords don’t match.');
}

function forgotView() {
  const prefill = me.user ? me.user.email || me.user.username : '';
  const done = h('div', { class: 'form-done', hidden: true });
  const form = accountForm({ class: 'auth' }, async (fd, f) => {
    const r = await api('/password-resets', { method: 'POST', body: { account: fd.get('account') } });
    f.hidden = true;
    done.hidden = false;
    fill(done,
      h('h1', {}, 'Check your email'),
      h('p', {}, r.message),
      h('p', { class: 'muted' }, 'Nothing there? Check your spam folder, or make sure you used the email on your account.'),
      h('a', { class: 'btn ghost', href: '/login' }, 'Back to log in'));
  },
  h('h1', {}, 'Forgot your password?'),
  h('p', { class: 'muted' }, 'Enter your email or username and we’ll email you a link to choose a new password.'),
  h('label', {}, 'Email or username', h('input', { name: 'account', required: true, autocomplete: 'username', value: prefill || null })),
  h('button', { class: 'btn big', type: 'submit' }, 'Email me a reset link'),
  h('p', { class: 'muted' }, 'Remembered it? ', h('a', { href: '/login' }, 'Log in')));
  done.classList.add('auth');
  render(form, done);
  form.querySelector('input').focus();
}

function resetView() {
  const token = pageParams().get('token');
  // Keep the one-time token out of the address bar and browser history.
  history.replaceState(null, '', '/reset-password');
  if (!token) {
    return render(h('div', { class: 'auth' },
      h('h1', {}, 'This link is incomplete'),
      h('p', { class: 'muted' }, 'Open the link from your email again, or ask for a new one.'),
      h('a', { class: 'btn', href: '/forgot-password' }, 'Get a new link')));
  }
  const form = accountForm({ class: 'auth' }, async (fd) => {
    sameNewPasswords(fd);
    await api('/password-resets/confirm', { method: 'POST', body: { token, password: fd.get('newPassword') } });
    await refreshMe();
    sessionStorage.setItem('rlreps_flash', 'Password changed. You’re logged in, and logged out everywhere else.');
    navigate('/account');
  },
  h('h1', {}, 'Choose a new password'),
  h('label', {}, 'New password', passwordInput('newPassword', 'new-password', { minlength: 8 })),
  h('label', {}, 'New password again', passwordInput('confirmPassword', 'new-password', { minlength: 8 })),
  h('button', { class: 'btn big', type: 'submit' }, 'Save new password'));
  render(form);
  form.querySelector('input').focus();
}

function addEmailView() {
  const back = here();
  const form = accountForm({ class: 'auth' }, async (fd) => {
    const r = await api('/users/me', { method: 'PATCH', body: { email: fd.get('email'), currentPassword: fd.get('currentPassword') } });
    me.user.email = r.email;
    // Go where they were headed (or home); force a re-route even if the hash is unchanged.
    if (here() === back) route();
    else navigate(back);
  },
  h('h1', {}, 'Add your email to continue'),
  h('p', {}, `Hi ${me.user.username}! Every RL Reps account now needs an email, so you can reset your password if you ever forget it.`),
  h('p', { class: 'muted' }, 'We only use it for password resets.'),
  h('label', {}, 'Email', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254 })),
  h('label', {}, 'Your password', passwordInput('currentPassword', 'current-password'),
    h('span', { class: 'hint' }, 'To confirm it’s really you.')),
  h('button', { class: 'btn big', type: 'submit' }, 'Save and continue'),
  h('p', { class: 'muted' }, 'Not you? ', h('a', { href: '/', onclick: (e) => { e.preventDefault(); logout(); } }, 'Log out')));
  render(form);
  form.querySelector('input').focus();
}

async function accountView() {
  if (!me.user) {
    sessionStorage.setItem('rlreps_after_login', '/account');
    navigate('/login');
    return;
  }
  const flash = sessionStorage.getItem('rlreps_flash');
  sessionStorage.removeItem('rlreps_flash');
  const emailNow = h('strong', {}, me.user.email || 'none yet');

  const emailForm = accountForm({ class: 'settings-card' }, async (fd, f) => {
    const r = await api('/users/me', { method: 'PATCH', body: { email: fd.get('email'), currentPassword: fd.get('currentPassword') } });
    me.user.email = r.email;
    emailNow.textContent = r.email;
    f.querySelector('[name=currentPassword]').value = '';
    return 'Email saved.';
  },
  h('h2', {}, 'Email'),
  h('p', { class: 'muted' }, 'Used only to send you a password reset link. Right now: ', emailNow),
  h('label', {}, me.user.email ? 'New email' : 'Email', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254, value: me.user.email || null })),
  h('label', {}, 'Current password', passwordInput('currentPassword', 'current-password')),
  h('button', { class: 'btn', type: 'submit' }, 'Save email'));

  const passwordForm = accountForm({ class: 'settings-card' }, async (fd, f) => {
    sameNewPasswords(fd);
    await api('/users/me/password', { method: 'PUT', body: { currentPassword: fd.get('currentPassword'), newPassword: fd.get('newPassword') } });
    f.reset();
    return 'Password changed. You’ve been logged out on your other devices.';
  },
  h('h2', {}, 'Change password'),
  h('label', {}, 'Current password', passwordInput('currentPassword', 'current-password')),
  h('label', {}, 'New password', passwordInput('newPassword', 'new-password', { minlength: 8 })),
  h('label', {}, 'New password again', passwordInput('confirmPassword', 'new-password', { minlength: 8 })),
  h('button', { class: 'btn', type: 'submit' }, 'Change password'));

  const forgotCard = h('section', { class: 'settings-card' },
    h('h2', {}, 'Forgot your password?'),
    h('p', { class: 'muted' }, me.user.email
      ? 'We can email a reset link to your account email.'
      : 'Add an email above first, so we have somewhere to send the reset link.'),
    h('a', { class: 'btn ghost', href: '/forgot-password' }, 'Email me a reset link'));

  render(
    h('div', { class: 'settings' },
      h('h1', {}, 'Account settings'),
      h('p', { class: 'muted' }, 'Logged in as ', h('strong', {}, me.user.username)),
      flash ? h('p', { class: 'form-status ok' }, flash) : null,
      h('p', { class: 'row' }, h('a', { class: 'btn small', href: '/profile' }, 'Edit your profile'), h('a', { href: `/u/${encodeURIComponent(me.user.username)}` }, 'See your public profile →')),
      discordCard(), emailForm, passwordForm, forgotCard));
  if (location.hash === '#discord' || new URLSearchParams(location.search).has('discord')) document.getElementById('discord')?.scrollIntoView();
}

async function courseView(id) {
  const c = await api(`/courses/${encodeURIComponent(id)}`);
  const next = c.units.find((u) => !u.completedAt) || c.units[0];
  setPage(courseTitle(c), c.summary);
  const started = c.completedCount > 0;
  const finished = c.completedCount === c.unitCount;

  render(
    h('a', { href: '/', class: 'back' }, '← All courses'),
    c.cover ? h('img', { class: 'course-banner', src: c.cover.src, alt: c.cover.alt }) : null,
    h('section', { class: 'course-head' },
      h('div', { class: 'card-meta' },
        categoryIcon(c.category, 'small'),
        c.categoryLabel ? h('span', { class: 'tag subtle' }, c.categoryLabel) : null,
        c.game ? h('span', { class: 'tag' }, c.game) : null,
        c.level ? h('span', { class: 'tag subtle' }, c.level) : null),
      h('h1', {}, c.title),
      h('p', { class: 'lead' }, c.summary),
      c.description ? h('div', { class: 'prose', html: c.description }) : null,
      me.user ? h('div', { class: 'course-progress' }, progressBar(c.completedCount, c.unitCount), h('span', { class: 'muted' }, `${c.completedCount} of ${c.unitCount} complete`)) : null,
      h('a', { class: 'btn big', href: `/course/${c.id}/${next.id}` }, finished ? 'Run it again' : started ? 'Continue' : 'Start course'),
      !me.user ? h('p', { class: 'muted small' }, h('a', { href: '/login', onclick: () => sessionStorage.setItem('rlreps_after_login', here()) }, 'Log in'), ' to save your progress.') : null,
    ),
    h('h2', { class: 'section-title' }, 'Lessons'),
    h('ol', { class: 'unit-grid' },
      c.units.map((u, i) => {
        const isNext = !finished && u === next;
        const facts = [u.minutes ? `~${u.minutes} min` : null, u.reps ? `${u.reps} reps` : null].filter(Boolean).join(' · ');
        return h('li', { class: [u.completedAt ? 'done' : '', isNext ? 'next' : ''].join(' ').trim() },
          h('a', { class: `unit-card${u.cover ? ' has-cover' : ''}`, href: `/course/${c.id}/${u.id}` },
            u.cover ? coverMedia(u.cover, 'unit-cover') : null,
            h('div', { class: 'unit-card-top' },
              h('span', { class: 'unit-num' }, `Lesson ${i + 1}`),
              h('span', { class: 'unit-card-badges' },
                h('span', { class: 'tag subtle' }, TYPE_LABEL[u.type]),
                categoryIcon(c.category))),
            h('h3', {}, u.title),
            h('p', {}, unitBlurb(u.html)),
            h('div', { class: 'unit-card-foot' },
              h('span', {}, facts),
              h('span', { class: 'unit-status' },
                h('span', { class: 'check', 'aria-hidden': 'true' }, u.completedAt ? '✓' : ''),
                u.completedAt ? 'Done' : isNext ? (started ? 'Up next' : 'Start here') : 'Open'))));
      })),
  );
}

// First paragraph of a lesson, as plain text, for its card on the course page.
function unitBlurb(html) {
  const p = new DOMParser().parseFromString(html || '', 'text/html').querySelector('p');
  return p ? p.textContent.trim() : '';
}

async function unitView(courseId, unitId) {
  const c = await api(`/courses/${encodeURIComponent(courseId)}`);
  const index = c.units.findIndex((u) => u.id === unitId);
  if (index === -1) throw new Error('That unit doesn’t exist.');
  const u = c.units[index];
  const prev = c.units[index - 1];
  setPage(lessonTitle(c, u), unitBlurb(u.html) || c.summary);
  const next = c.units[index + 1];
  const status = h('p', { class: 'muted small', role: 'status' });

  const repBox = u.type === 'drill' ? repCounter(u.reps, status, 'Target hit — mark it complete when you’re ready.') : null;

  async function complete(goNext) {
    if (!me.user) {
      sessionStorage.setItem('rlreps_after_login', here());
      navigate('/login');
      return;
    }
    try {
      await api(progressPath(courseId, unitId), { method: 'PUT' });
      await refreshMe();
      navigate(goNext && next ? `/course/${courseId}/${next.id}` : `/course/${courseId}`);
    } catch (err) {
      status.textContent = err.message;
    }
  }

  async function undo() {
    await api(progressPath(courseId, unitId), { method: 'DELETE' });
    await refreshMe();
    route();
  }

  let video = null;
  if (u.video) {
    video = u.video.kind === 'iframe'
      ? h('div', { class: 'video' }, h('iframe', { src: u.video.src, title: u.title, allow: 'encrypted-media; picture-in-picture', allowfullscreen: true, loading: 'lazy' }))
      : h('video', { class: 'video-file', src: u.video.src, controls: true, preload: 'metadata' });
  }

  render(
    h('div', { class: 'player' },
      h('aside', { class: 'player-side' },
        h('a', { href: `/course/${c.id}`, class: 'back' }, `← ${c.title}`),
        me.user ? progressBar(c.completedCount, c.unitCount) : null,
        h('ol', { class: 'mini-units' },
          c.units.map((x) => h('li', { class: [x.id === u.id ? 'current' : '', x.completedAt ? 'done' : ''].join(' ') },
            h('a', { href: `/course/${c.id}/${x.id}` }, h('span', { class: 'check' }, x.completedAt ? '✓' : ''), x.title))))),
      h('article', { class: 'player-main' },
        h('p', { class: 'eyebrow' }, `Unit ${index + 1} of ${c.units.length} · ${TYPE_LABEL[u.type]}${u.minutes ? ` · ~${u.minutes} min` : ''}`),
        h('h1', {}, u.title),
        video,
        h('div', { class: 'prose', html: u.html }),
        repBox,
        h('div', { class: 'player-actions' },
          prev ? h('a', { class: 'btn ghost', href: `/course/${c.id}/${prev.id}` }, '← Previous') : h('span'),
          u.completedAt
            ? h('div', { class: 'done-row' },
                h('span', { class: 'done-label' }, '✓ Completed'),
                h('button', { class: 'linkish', onclick: undo }, 'Mark incomplete'),
                next ? h('a', { class: 'btn', href: `/course/${c.id}/${next.id}` }, 'Next →') : h('a', { class: 'btn', href: '/' }, 'Back to courses'))
            : h('button', { class: 'btn big', onclick: () => complete(true) },
                me.user ? (next ? 'Complete & next →' : 'Complete course ✓') : 'Log in to save progress')),
        status)),
  );
}

// Drill rep counter (in-page only; for course lessons, completion is what gets saved).
function repCounter(target, status, hitMessage) {
  let reps = 0;
  const repCount = h('span', { class: 'rep-count' }, '0');
  return h('div', { class: 'reps' },
    h('div', {},
      h('p', { class: 'eyebrow' }, 'Rep counter'),
      h('p', {}, repCount, target ? h('span', { class: 'muted' }, ` / ${target}`) : null)),
    h('div', { class: 'rep-buttons' },
      h('button', { class: 'btn ghost', onclick: () => { reps = Math.max(0, reps - 1); repCount.textContent = reps; } }, '−1'),
      h('button', { class: 'btn', onclick: () => {
        reps++;
        repCount.textContent = reps;
        if (target && reps === target) status.textContent = hitMessage;
      } }, '+1 rep')));
}

// ---------- training pack finder ----------
// /packs: search every training pack on the site by what you want to train, with
// filters for category, difficulty tier and Psyonix-featured packs. The address keeps
// the search (/packs?q=saves&tier=beginner), so it can be shared and Back works.
const PACKS_TITLE = 'Rocket League Training Pack Codes by Skill';
const PACKS_PER_PAGE = 12;
const PACK_QUICK_PICKS = ['Aerials', 'Fast aerials', 'Air dribbles', 'Flip resets', 'Shooting', 'Power shots', 'Saves', 'Backboard', 'Dribbles', 'Flicks', 'Double taps', 'Redirects', 'Half flips', 'Wall clears'];
const TIER_OPTIONS = [{ value: '', label: 'Any' }, ...['beginner', 'intermediate', 'advanced', 'expert'].map((t) => ({ value: t, label: t[0].toUpperCase() + t.slice(1) }))];

async function packsView() {
  setPage(PACKS_TITLE, 'Find free Rocket League custom training pack codes for the skill you want to practice: aerials, air dribbles, flip resets, shooting, saves and more. Copy the code and go.');
  const params = new URLSearchParams(location.search);
  const state = {
    q: params.get('q') || '',
    category: params.get('category') || '',
    tier: params.get('tier') || '',
    featured: params.get('featured') === '1',
    page: Math.max(1, Number.parseInt(params.get('page'), 10) || 1),
  };
  const input = h('input', { type: 'search', class: 'search-input', autocomplete: 'off', spellcheck: 'false', value: state.q || null,
    placeholder: 'What do you want to train? e.g. saves, air dribbles, flip resets', 'aria-label': 'What do you want to train?' });
  const results = h('div', { class: 'pack-results', 'aria-live': 'polite' });
  let timer;
  let seq = 0;

  async function update({ resetPage = true } = {}) {
    if (resetPage) state.page = 1;
    state.q = input.value.trim();
    const qs = new URLSearchParams();
    if (state.q) qs.set('q', state.q);
    if (state.category) qs.set('category', state.category);
    if (state.tier) qs.set('tier', state.tier);
    if (state.featured) qs.set('featured', '1');
    if (state.page > 1) qs.set('page', state.page);
    history.replaceState(null, '', `/packs${qs.size ? `?${qs}` : ''}`);
    const api_qs = new URLSearchParams({ perPage: PACKS_PER_PAGE, page: state.page });
    if (state.q) api_qs.set('q', state.q);
    if (state.category) api_qs.set('category', state.category);
    if (state.tier) api_qs.set('tier', state.tier);
    if (state.featured) api_qs.set('featured', 'true');
    const mine = ++seq;
    results.classList.add('loading');
    try {
      const r = await api(`/packs?${api_qs}`);
      if (mine !== seq) return;
      const terms = state.q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      const filtered = state.category || state.tier || state.featured;
      if (!r.pagination.total) {
        fill(results, h('div', { class: 'search-empty' },
          h('p', {}, state.q ? `No packs for “${state.q}”${filtered ? ' with these filters' : ''} yet.` : 'No packs match these filters.'),
          h('p', { class: 'muted' }, 'Try a shorter word (“aerial”, “save”, “dribble”) or one of the quick picks above.'),
          filtered ? h('button', { class: 'btn ghost small', type: 'button', onclick: clearFilters }, 'Clear filters') : null));
        return;
      }
      fill(results,
        h('p', { class: 'search-summary muted' }, `${plural(r.pagination.total, 'pack')}${state.q ? ` for “${state.q}”` : ''}${state.q ? ', best match first' : ', in course order'}`),
        h('div', { class: 'results pack-grid' }, r.packs.map((p) => packResult(p, terms))),
        pager(r.pagination, (n) => { state.page = n; update({ resetPage: false }).then(() => results.scrollIntoView({ block: 'start' })); }, 'Pack pages'));
    } catch (err) {
      if (mine === seq) fill(results, h('p', { class: 'error' }, err.message));
    } finally {
      if (mine === seq) results.classList.remove('loading');
    }
  }

  const filtersBox = h('div', { class: 'pack-filters' });
  function drawFilters() {
    fill(filtersBox,
      h('div', { class: 'question' },
        h('p', { class: 'question-label', id: 'pf-cat' }, 'What it trains'),
        chipGroup([{ value: '', label: 'Any' }, ...CATEGORY_OPTIONS], state.category, (v) => { state.category = v; update(); }, 'pf-cat')),
      h('div', { class: 'question' },
        h('p', { class: 'question-label', id: 'pf-tier' }, 'Difficulty'),
        chipGroup(TIER_OPTIONS, state.tier, (v) => { state.tier = v; update(); }, 'pf-tier')),
      h('label', { class: 'check-row' },
        h('input', { type: 'checkbox', checked: state.featured, onchange: (e) => { state.featured = e.target.checked; update(); } }),
        'Only packs featured by Psyonix'));
  }
  function clearFilters() {
    Object.assign(state, { category: '', tier: '', featured: false });
    drawFilters();
    update();
  }
  drawFilters();

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 150); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && input.value) { e.preventDefault(); input.value = ''; update(); } });

  render(h('div', { class: 'pack-finder' },
    h('section', { class: 'maker-head' },
      h('h1', {}, 'Training pack finder'),
      h('p', { class: 'lead' }, 'Type what you want to get better at and get the training pack codes that train it. Every pack here is used in an RL Reps lesson.'),
      h('p', { class: 'muted small' }, 'In Rocket League: ', h('strong', {}, 'Training → Custom Training → Enter code'), ', then paste. Codes work on every platform.')),
    h('form', { class: 'search', role: 'search', onsubmit: (e) => { e.preventDefault(); clearTimeout(timer); update(); } },
      input, h('kbd', { class: 'search-kbd', 'aria-hidden': 'true', title: 'Press / to search' }, '/')),
    h('div', { class: 'quick-picks', 'aria-label': 'Quick picks' },
      PACK_QUICK_PICKS.map((label) => h('button', { type: 'button', class: 'chip-btn', onclick: () => { input.value = label.toLowerCase(); update(); } }, label))),
    filtersBox,
    results));
  await update({ resetPage: false });
}

// ---------- make a course ----------
// Members make their own courses: /create lists theirs and runs the clickable guide
// (pick what to make → answer a few questions → the server builds an outline);
// /create/:id edits one; /made/:id shows it to anyone with the link.
const TEMPLATE_ICONS = { mechanic: '🎯', playlist: '📋', routine: '⏱️' };
const shareUrl = (id) => `${location.origin}/made/${id}`;
let editorDirty = false; // unsaved changes in the course editor
window.addEventListener('beforeunload', (e) => { if (editorDirty) e.preventDefault(); });

function shareButton(id, cls = 'btn ghost') {
  const btn = h('button', { class: cls, type: 'button', onclick: async () => {
    const ok = await copyText(shareUrl(id));
    btn.textContent = ok ? 'Link copied ✓' : shareUrl(id);
    setTimeout(() => { btn.textContent = 'Copy share link'; }, 2000);
  } }, 'Copy share link');
  return btn;
}

async function createView() {
  const { templates } = await api('/course-templates');
  const guideBox = h('section', { class: 'guide', id: 'guide' });
  courseGuide(guideBox, templates);

  if (!me.user) {
    const goLogin = () => sessionStorage.setItem('rlreps_after_login', '/create');
    render(h('div', { class: 'maker' },
      h('section', { class: 'maker-head' },
        h('h1', {}, 'Make your own course'),
        h('p', { class: 'lead' }, 'Teach a mechanic, line up a training pack playlist, or set a daily routine. Pick what you want to make and the guide builds the outline; you fill in the details.'),
        h('div', { class: 'maker-actions' },
          h('a', { class: 'btn big', href: '/register', onclick: goLogin }, 'Sign up free to start'),
          h('a', { class: 'btn ghost', href: '/login', onclick: goLogin }, 'Log in'))),
      h('h2', { class: 'section-title' }, 'What you can make'),
      h('div', { class: 'choice-grid' }, templates.map((t) => h('div', { class: 'choice-card static' },
        h('span', { class: 'choice-icon', 'aria-hidden': 'true' }, TEMPLATE_ICONS[t.id] || '✏️'),
        h('h3', {}, t.title), h('p', {}, t.blurb), h('p', { class: 'hint' }, t.example))))));
    return;
  }

  const { courses } = await api('/users/me/courses?perPage=100');
  const flash = sessionStorage.getItem('rlreps_flash');
  sessionStorage.removeItem('rlreps_flash');
  render(h('div', { class: 'maker' },
    h('section', { class: 'maker-head' },
      h('h1', {}, 'Make your own course'),
      h('p', { class: 'lead' }, 'Your courses are private. Share one by sending its link; only you can change it.')),
    flash ? h('p', { class: 'form-status ok' }, flash) : null,
    courses.length ? [
      h('h2', { class: 'section-title' }, 'Your courses'),
      h('div', { class: 'grid' }, courses.map(myCourseCard)),
      h('h2', { class: 'section-title' }, 'Make another one'),
    ] : null,
    guideBox));
}

function myCourseCard(c) {
  const updated = new Date(c.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const card = h('div', { class: 'card my-course' },
    categoryIcon(c.category, 'corner'),
    h('div', { class: 'card-meta' },
      c.level ? h('span', { class: 'tag subtle' }, c.level) : null,
      h('span', { class: 'tag subtle' }, plural(c.unitCount, 'lesson'))),
    h('h3', {}, c.title),
    h('p', {}, c.summary),
    h('p', { class: 'hint' }, `Edited ${updated}`),
    h('div', { class: 'my-course-actions' },
      h('a', { class: 'btn small', href: `/create/${c.id}` }, 'Edit'),
      h('a', { class: 'btn ghost small', href: `/made/${c.id}` }, 'View'),
      shareButton(c.id, 'btn ghost small')));
  return card;
}

// The clickable guide. Step 1: pick what to make. Step 2: answer its questions.
// Then the server builds the outline and the editor opens.
function courseGuide(box, templates) {
  const steps = (n) => h('ol', { class: 'guide-steps' },
    ['What to make', 'A few questions', 'Fill it in'].map((label, i) =>
      h('li', { class: i + 1 === n ? 'current' : i + 1 < n ? 'done' : '' }, h('span', {}, i + 1), label)));

  function pickStep() {
    fill(box,
      steps(1),
      h('h2', {}, 'What do you want to make?'),
      h('div', { class: 'choice-grid' }, templates.map((t) =>
        h('button', { class: 'choice-card', type: 'button', onclick: () => questionStep(t) },
          h('span', { class: 'choice-icon', 'aria-hidden': 'true' }, TEMPLATE_ICONS[t.id] || '✏️'),
          h('h3', {}, t.title), h('p', {}, t.blurb), h('p', { class: 'hint' }, t.example)))));
  }

  function questionStep(t) {
    if (!me.user) {
      sessionStorage.setItem('rlreps_after_login', '/create');
      return navigate('/register');
    }
    const answers = Object.fromEntries(t.questions.filter((q) => q.default).map((q) => [q.name, q.default]));
    const error = h('p', { class: 'form-status error', role: 'alert' });
    const button = h('button', { class: 'btn big', type: 'submit' }, 'Build my outline →');
    const form = h('form', { class: 'guide-form', onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      button.disabled = true;
      try {
        const c = await api('/users/me/courses', { method: 'POST', body: { template: t.id, answers } });
        sessionStorage.setItem('rlreps_flash', 'Your outline is ready. Open each lesson, replace the example text, then press Save.');
        navigate(`/create/${c.id}`);
      } catch (err) {
        error.textContent = err.message;
        button.disabled = false;
      }
    } },
      t.questions.map((q) => h('div', { class: 'question' },
        h('p', { class: 'question-label', id: `q-${q.name}` }, q.label),
        q.hint ? h('p', { class: 'hint' }, q.hint) : null,
        q.type === 'text'
          ? h('input', { 'aria-labelledby': `q-${q.name}`, placeholder: q.placeholder || '', required: q.required, maxlength: 60,
              oninput: (e) => { answers[q.name] = e.target.value; } })
          : chipGroup(q.options, answers[q.name], (v) => { answers[q.name] = v; }, `q-${q.name}`))),
      error,
      h('div', { class: 'guide-nav' },
        h('button', { class: 'btn ghost', type: 'button', onclick: pickStep }, '← Back'),
        button));
    fill(box, steps(2), h('h2', {}, `${TEMPLATE_ICONS[t.id] || ''} ${t.title}`), h('p', { class: 'muted' }, t.blurb), form);
    box.scrollIntoView({ block: 'start' });
    form.querySelector('input')?.focus();
  }

  pickStep();
}

// A row of clickable options; one is picked at a time.
function chipGroup(options, value, onPick, labelledBy) {
  const group = h('div', { class: 'chips', role: 'radiogroup', 'aria-labelledby': labelledBy });
  for (const o of options) {
    group.append(h('button', { type: 'button', class: 'chip-btn', role: 'radio', 'aria-checked': String(o.value === value), 'data-value': o.value, onclick: (e) => {
      for (const b of group.children) b.setAttribute('aria-checked', String(b === e.currentTarget));
      onPick(o.value);
    } }, o.label));
  }
  return group;
}

const CATEGORY_OPTIONS = Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label }));
const LEVEL_OPTIONS = ['Beginner', 'Intermediate', 'Advanced'].map((l) => ({ value: l, label: l }));
const YOUTUBE = /(youtube\.com\/(watch\?|shorts\/|embed\/)|youtu\.be\/|vimeo\.com\/\d)/;
const PACK_CODE = /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/;

async function courseEditorView(id) {
  if (!me.user) {
    sessionStorage.setItem('rlreps_after_login', here());
    return navigate('/login');
  }
  const c = await api(`/member-courses/${encodeURIComponent(id)}`);
  if (!c.mine) throw new Error('Only the person who made this course can edit it.');
  setPage(`Edit: ${c.title}`);
  const course = {
    title: c.title, summary: c.summary, category: c.category, level: c.level || '',
    units: c.units.map((u) => ({ title: u.title, type: u.type, minutes: u.minutes, reps: u.reps, body: u.body })),
  };
  const flash = sessionStorage.getItem('rlreps_flash');
  sessionStorage.removeItem('rlreps_flash');
  const status = h('p', { class: `form-status${flash ? ' ok' : ''}`, role: 'status' }, flash || '');
  const changed = () => { editorDirty = true; status.className = 'form-status'; status.textContent = 'Unsaved changes'; };
  const saveBtn = h('button', { class: 'btn', type: 'button', onclick: save }, 'Save');

  async function save() {
    saveBtn.disabled = true;
    try {
      await api(`/member-courses/${encodeURIComponent(id)}`, { method: 'PUT', body: course });
      editorDirty = false;
      status.className = 'form-status ok';
      status.textContent = 'Saved ✓';
      return true;
    } catch (err) {
      status.className = 'form-status error';
      status.textContent = err.message;
      return false;
    } finally {
      saveBtn.disabled = false;
    }
  }

  const field = (label, input, hint) => h('label', {}, label, input, hint ? h('span', { class: 'hint' }, hint) : null);
  const details = h('section', { class: 'settings-card' },
    h('h2', {}, 'Course details'),
    field('Title', h('input', { value: course.title, maxlength: 80, oninput: (e) => { course.title = e.target.value; changed(); } })),
    field('One-line summary', h('textarea', { rows: 2, maxlength: 240, class: 'short', oninput: (e) => { course.summary = e.target.value; changed(); } }, course.summary),
      'Shown under the title and on your course card.'),
    h('div', { class: 'question' }, h('p', { class: 'question-label', id: 'ed-cat' }, 'What it trains'),
      chipGroup(CATEGORY_OPTIONS, course.category, (v) => { course.category = v; changed(); }, 'ed-cat')),
    h('div', { class: 'question' }, h('p', { class: 'question-label', id: 'ed-level' }, 'Who it’s for'),
      chipGroup(LEVEL_OPTIONS, course.level, (v) => { course.level = v; changed(); }, 'ed-level')));

  const lessonsBox = h('div', { class: 'lessons-edit' });
  function drawLessons() {
    fill(lessonsBox, course.units.map((u, i) => lessonEditor(u, i)),
      course.units.length < 15
        ? h('div', { class: 'add-lesson' },
            h('button', { class: 'btn tonal', type: 'button', onclick: () => addLesson('text') }, '+ Add a reading lesson'),
            h('button', { class: 'btn tonal', type: 'button', onclick: () => addLesson('drill') }, '+ Add a drill'))
        : h('p', { class: 'hint' }, 'That’s the most lessons a course can have (15).'));
  }
  function addLesson(type) {
    course.units.push(type === 'drill'
      ? { title: 'New drill', type, minutes: 10, reps: 20, body: '# Goal\nWhat a good rep looks like.\n\n# Cues\n1. …\n\n# A rep counts when…\n- You …' }
      : { title: 'New lesson', type, minutes: 3, reps: null, body: '# Heading\nYour text here.' });
    changed();
    drawLessons();
    lessonsBox.querySelectorAll('.lesson-edit')[course.units.length - 1].scrollIntoView({ block: 'center' });
  }
  function move(i, by) {
    const [u] = course.units.splice(i, 1);
    course.units.splice(i + by, 0, u);
    changed();
    drawLessons();
  }

  function lessonEditor(u, i) {
    const n = course.units.length;
    const area = h('textarea', { class: 'lesson-body', rows: 14, maxlength: 6000, spellcheck: 'true', 'aria-label': `Lesson ${i + 1} text`,
      oninput: (e) => { u.body = e.target.value; changed(); } }, u.body);
    // Puts text at the cursor (on its own lines) and keeps the lesson in step.
    const insert = (text) => {
      const at = area.selectionStart ?? area.value.length;
      const before = area.value.slice(0, at);
      const block = `${before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : ''}${text}\n`;
      area.setRangeText(block, at, area.selectionEnd ?? at, 'end');
      u.body = area.value;
      changed();
      area.focus();
    };
    const panel = h('div', { class: 'insert-panel', hidden: true });
    const openPanel = (...nodes) => { fill(panel, ...nodes); panel.hidden = false; panel.querySelector('input')?.focus(); };
    const closePanel = () => { panel.hidden = true; };
    const panelError = () => h('p', { class: 'form-status error' });

    function youtubePanel() {
      const url = h('input', { placeholder: 'https://www.youtube.com/watch?v=…', inputmode: 'url' });
      const caption = h('input', { placeholder: 'What to watch for (e.g. “Jump, tilt back, boost”)', maxlength: 120 });
      const err = panelError();
      openPanel(h('p', { class: 'question-label' }, 'Add a YouTube or Vimeo clip'),
        h('p', { class: 'hint' }, 'Tip: add “&t=75” to the link to start at 1:15. It shows as a player in the lesson.'),
        url, caption, err,
        h('div', { class: 'panel-actions' },
          h('button', { class: 'btn small', type: 'button', onclick: () => {
            const link = url.value.trim();
            if (!/^https:\/\//.test(link) || !YOUTUBE.test(link)) { err.textContent = 'Paste a full YouTube or Vimeo link (starting with https://).'; return; }
            insert(`![${caption.value.trim().replace(/[[\]]/g, '') || 'Watch it in a real match'}](${link})`);
            closePanel();
          } }, 'Insert clip'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: closePanel }, 'Cancel')));
    }

    function packPanel() {
      const code = h('input', { placeholder: 'Code, e.g. 0A40-E21D-61C1-49C6', maxlength: 19, autocapitalize: 'characters' });
      const name = h('input', { placeholder: 'Pack name', maxlength: 60 });
      const creator = h('input', { placeholder: 'Who made it (optional)', maxlength: 40 });
      const why = h('input', { placeholder: 'Why this pack (optional)', maxlength: 160 });
      const err = panelError();
      openPanel(h('p', { class: 'question-label' }, 'Add a training pack'),
        h('p', { class: 'hint' }, 'Players get a Copy button for the code. Only add codes you’ve loaded in game yourself.'),
        code, name, creator, why, err,
        h('div', { class: 'panel-actions' },
          h('button', { class: 'btn small', type: 'button', onclick: () => {
            const k = code.value.trim().toUpperCase();
            if (!PACK_CODE.test(k)) { err.textContent = 'A pack code looks like 0A40-E21D-61C1-49C6 (four groups of 4 letters/numbers).'; return; }
            if (!name.value.trim()) { err.textContent = 'Give the pack a name.'; return; }
            const clean = (x) => x.value.trim().replace(/\|/g, '/');
            insert(`:::packs\n${k} | ${clean(name)} | ${clean(creator)} |  | ${clean(why)}\n:::`);
            closePanel();
          } }, 'Insert pack'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: closePanel }, 'Cancel')));
    }

    const tool = (label, onclick, title) => h('button', { class: 'tool-btn', type: 'button', onclick, title }, label);
    return h('section', { class: 'lesson-edit' },
      h('div', { class: 'lesson-edit-head' },
        h('span', { class: 'unit-num' }, `Lesson ${i + 1}`),
        h('div', { class: 'lesson-edit-moves' },
          h('button', { class: 'tool-btn', type: 'button', disabled: i === 0, 'aria-label': 'Move up', onclick: () => move(i, -1) }, '↑'),
          h('button', { class: 'tool-btn', type: 'button', disabled: i === n - 1, 'aria-label': 'Move down', onclick: () => move(i, 1) }, '↓'),
          h('button', { class: 'tool-btn danger', type: 'button', disabled: n === 1, 'aria-label': 'Delete lesson', onclick: () => {
            if (!confirm(`Delete “${u.title}”?`)) return;
            course.units.splice(i, 1);
            changed();
            drawLessons();
          } }, '✕'))),
      h('div', { class: 'lesson-edit-fields' },
        field('Title', h('input', { value: u.title, maxlength: 80, oninput: (e) => { u.title = e.target.value; changed(); } })),
        field('Kind', h('select', { onchange: (e) => { u.type = e.target.value; changed(); drawLessons(); } },
          h('option', { value: 'text', selected: u.type === 'text' }, 'Reading'),
          h('option', { value: 'drill', selected: u.type === 'drill' }, 'Drill (with rep counter)'))),
        field('Minutes', h('input', { type: 'number', min: 0, max: 120, value: u.minutes ?? '', oninput: (e) => { u.minutes = e.target.value === '' ? null : Number(e.target.value); changed(); } })),
        u.type === 'drill'
          ? field('Target reps', h('input', { type: 'number', min: 0, max: 200, value: u.reps ?? '', oninput: (e) => { u.reps = e.target.value === '' ? null : Number(e.target.value); changed(); } }))
          : null),
      h('div', { class: 'editor-toolbar', role: 'toolbar', 'aria-label': 'Add to this lesson' },
        tool('▶ YouTube clip', youtubePanel, 'Add a gameplay clip'),
        tool('🎮 Training pack', packPanel, 'Add a pack code with a Copy button'),
        tool('▾ Dropdown', () => insert('+++ Title | Intermediate\nText that shows when it’s opened.\n+++'), 'A section that opens when clicked'),
        tool('# Heading', () => insert('# Heading'), 'A new section'),
        tool('• List', () => insert('- First point\n- Second point'), 'A bullet list'),
        tool('B', () => insert('**bold text**'), 'Bold')),
      panel,
      area,
      h('p', { class: 'hint' }, 'Lines starting with // are tips only you see. **bold**, *italic*, [link](https://…) work too.'));
  }

  drawLessons();
  render(h('div', { class: 'maker editor' },
    h('a', { href: '/create', class: 'back' }, '← Your courses'),
    h('div', { class: 'editor-bar' },
      h('h1', {}, 'Edit your course'),
      h('div', { class: 'editor-bar-actions' },
        status,
        saveBtn,
        h('button', { class: 'btn ghost', type: 'button', onclick: async () => { if (!editorDirty || await save()) navigate(`/made/${id}`); } }, 'Save & view'),
        shareButton(id))),
    details,
    h('h2', { class: 'section-title' }, 'Lessons'),
    lessonsBox,
    h('section', { class: 'settings-card danger-zone' },
      h('h2', {}, 'Delete this course'),
      h('p', { class: 'muted' }, 'Its share link stops working. This can’t be undone.'),
      h('button', { class: 'btn ghost danger', type: 'button', onclick: async () => {
        if (!confirm(`Delete “${c.title}” for good?`)) return;
        await api(`/member-courses/${encodeURIComponent(id)}`, { method: 'DELETE' });
        editorDirty = false;
        sessionStorage.setItem('rlreps_flash', `Deleted “${c.title}”.`);
        navigate('/create');
      } }, 'Delete course'))));
}

async function madeCourseView(id) {
  const c = await api(`/member-courses/${encodeURIComponent(id)}`);
  setPage(`${c.title} (member course)`, c.summary);
  render(
    h('a', { href: me.user ? '/create' : '/', class: 'back' }, me.user ? '← Your courses' : '← All courses'),
    h('section', { class: 'course-head' },
      h('div', { class: 'card-meta' },
        categoryIcon(c.category, 'small'),
        h('span', { class: 'tag subtle' }, c.categoryLabel),
        c.level ? h('span', { class: 'tag subtle' }, c.level) : null,
        h('span', { class: 'tag member' }, 'Member-made')),
      h('h1', {}, c.title),
      c.summary ? h('p', { class: 'lead' }, c.summary) : null,
      h('p', { class: 'muted small' }, `Made by ${c.owner}${c.estimatedMinutes ? ` · about ${c.estimatedMinutes} min` : ''}. Member courses aren’t checked by RL Reps.`),
      h('div', { class: 'maker-actions' },
        h('a', { class: 'btn big', href: `/made/${c.id}/1` }, 'Start course'),
        c.mine ? h('a', { class: 'btn ghost', href: `/create/${c.id}` }, 'Edit') : null,
        c.mine ? shareButton(c.id) : null)),
    h('h2', { class: 'section-title' }, 'Lessons'),
    h('ol', { class: 'unit-grid' },
      c.units.map((u) => {
        const facts = [u.minutes ? `~${u.minutes} min` : null, u.reps ? `${u.reps} reps` : null].filter(Boolean).join(' · ');
        return h('li', {},
          h('a', { class: 'unit-card', href: `/made/${c.id}/${u.number}` },
            h('div', { class: 'unit-card-top' },
              h('span', { class: 'unit-num' }, `Lesson ${u.number}`),
              h('span', { class: 'unit-card-badges' }, h('span', { class: 'tag subtle' }, TYPE_LABEL[u.type]), categoryIcon(c.category))),
            h('h3', {}, u.title),
            h('p', {}, unitBlurb(u.html)),
            h('div', { class: 'unit-card-foot' }, h('span', {}, facts), h('span', { class: 'unit-status' }, 'Open'))));
      })),
  );
}

async function madeUnitView(id, number) {
  const c = await api(`/member-courses/${encodeURIComponent(id)}`);
  const index = Number(number) - 1;
  const u = c.units[index];
  if (!u) throw new Error('That lesson doesn’t exist.');
  setPage(`${u.title} · ${c.title}`, unitBlurb(u.html) || c.summary);
  const prev = c.units[index - 1];
  const next = c.units[index + 1];
  const status = h('p', { class: 'muted small', role: 'status' });
  render(
    h('div', { class: 'player' },
      h('aside', { class: 'player-side' },
        h('a', { href: `/made/${c.id}`, class: 'back' }, `← ${c.title}`),
        h('ol', { class: 'mini-units' },
          c.units.map((x) => h('li', { class: x === u ? 'current' : '' },
            h('a', { href: `/made/${c.id}/${x.number}` }, h('span', { class: 'check' }, ''), x.title))))),
      h('article', { class: 'player-main' },
        h('p', { class: 'eyebrow' }, `Lesson ${u.number} of ${c.units.length} · ${TYPE_LABEL[u.type]}${u.minutes ? ` · ~${u.minutes} min` : ''} · by ${c.owner}`),
        h('h1', {}, u.title),
        h('div', { class: 'prose', html: u.html }), // rendered and escaped on the server (lib/markdown.js)
        u.type === 'drill' ? repCounter(u.reps, status, 'Target hit — nice! On to the next one when you’re ready.') : null,
        h('div', { class: 'player-actions' },
          prev ? h('a', { class: 'btn ghost', href: `/made/${c.id}/${prev.number}` }, '← Previous') : h('span'),
          next ? h('a', { class: 'btn big', href: `/made/${c.id}/${next.number}` }, 'Next →') : h('a', { class: 'btn big', href: `/made/${c.id}` }, 'Finish ✓')),
        status)),
  );
}

// ---------- advertise ----------
// "Advertise on RL Reps": what's on offer, and a form that emails the site owner.
function advertiseView() {
  const done = h('div', { class: 'form-done ad-form', hidden: true });
  const field = (label, input, hint) => h('label', {}, label, input, hint ? h('span', { class: 'hint' }, hint) : null);
  const form = accountForm({ class: 'ad-form' }, async (fd, f) => {
    const body = Object.fromEntries(['name', 'email', 'company', 'message', 'website'].map((k) => [k, fd.get(k) || '']));
    const r = await api('/ad-inquiries', { method: 'POST', body });
    f.hidden = true;
    done.hidden = false;
    fill(done,
      h('h2', {}, 'Message sent'),
      h('p', {}, r.message),
      h('a', { class: 'btn ghost', href: '/' }, 'Back to the courses'));
  },
  h('h2', {}, 'Get in touch'),
  field('Your name', h('input', { name: 'name', required: true, maxlength: 100, autocomplete: 'name' })),
  field('Email', h('input', { name: 'email', type: 'email', required: true, maxlength: 254, autocomplete: 'email' }), 'We reply to this address.'),
  field('Company or channel (optional)', h('input', { name: 'company', maxlength: 100, autocomplete: 'organization' })),
  field('What would you like to advertise?', h('textarea', { name: 'message', required: true, minlength: 10, maxlength: 2000, rows: 5 })),
  // Honeypot: hidden from people, filled in by spam bots.
  h('label', { class: 'hp', 'aria-hidden': 'true' }, 'Website', h('input', { name: 'website', tabindex: '-1', autocomplete: 'off' })),
  h('button', { class: 'btn big', type: 'submit' }, 'Send message'));
  render(h('div', { class: 'advertise' },
    h('div', { class: 'ad-info' },
      h('span', { class: 'ad-label' }, 'Advertise'),
      h('h1', {}, 'Put your brand in front of players who practice'),
      h('p', { class: 'lead' }, 'RL Reps is a free site of short Rocket League training courses. Visitors come here to put in reps: aerials, recoveries, shooting, defense and more.'),
      h('h2', {}, 'Ad spots'),
      h('ul', { class: 'ad-spots' },
        h('li', {}, h('strong', {}, 'Slide-in card'), ' — slides into the corner of the page after 20 seconds. Once a visitor closes it, it stays hidden for a day, so it never gets in the way.'),
        h('li', {}, h('strong', {}, 'More spots coming'), ' — ask about sponsoring a course or a homepage banner.')),
      h('h2', {}, 'A good fit'),
      h('p', {}, 'Controllers and gear, Rocket League creators and coaches, tournaments, and anything else Rocket League players would like to see. Every ad is checked by hand before it goes up.'),
      h('p', { class: 'muted' }, 'Tell us what you have in mind and we’ll reply by email with availability and prices.')),
    form, done));
}

// ---------- founder ----------
// The founder page. Its text lives in public/partials/founder.html, which the
// ready-made page (lib/pages.js) also uses; on a first load it's already here.
async function founderView() {
  if (app.querySelector('.founder')) return;
  const res = await fetch('/partials/founder.html');
  if (!res.ok) throw Object.assign(new Error('Could not load this page.'), { status: res.status });
  const box = document.createElement('div');
  box.innerHTML = await res.text(); // our own file, not user input
  render(...box.children);
}

// ---------- messages, group chats and friends ----------
// /messages            your chats, like a phone's messages app (requests on top)
// /messages/new        new chat: pick one friend (or type a name) or several for a group
// /messages/:name      a chat with one player
// /messages/g/:id      a group chat (friends only, up to 10 players)
// /friends             find players, friend requests, your friends
// /u/:name             a player's profile
// The first message to someone who isn't your friend is a request they accept or decline.
// Messages are plain text (shown with textContent), optionally with a training pack.
let chatTimer = null; // checks for new messages while a chat is open
const stopChatTimer = () => { clearInterval(chatTimer); chatTimer = null; };
const REPORT_REASONS = { spam: 'Spam', harassment: 'Harassment or bullying', inappropriate: 'Inappropriate content', scam: 'Scam or phishing', other: 'Something else' };
const PACK_CODE_RE = /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/;
const enc = encodeURIComponent;
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const isMe = (name) => me.user && sameName(name, me.user.username);

function needLogin(back) {
  sessionStorage.setItem('rlreps_after_login', back);
  navigate('/login');
}

// "9:41 AM" today, "Yesterday", the weekday within a week, else "Dec 3".
function whenText(iso) {
  const d = new Date(iso);
  const now = new Date();
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
// Divider text inside a chat: "Today 9:41 AM", "Yesterday 8:02 PM", "Mon, Dec 8 at 7:15 PM".
function dividerText(iso) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.floor((new Date(new Date().toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
}

function discordBadge(d) {
  if (!d) return null;
  return h('span', { class: 'discord-badge', title: 'Connected by signing in with Discord' },
    h('span', { class: 'discord-dot', 'aria-hidden': 'true' }), d.username, ' ✓');
}

// Round initials. Groups get two small overlapping circles.
const AVATAR_HUES = [24, 200, 140, 280, 340, 50, 180, 0];
function avatar(name, size = '') {
  let n = 0;
  for (const ch of String(name).toLowerCase()) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  // Initials from the parts of the name: player_two → PT, BlainC44 → BC, ann → AN.
  const parts = String(name).replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_\-.]+|(?<=\D)(?=\d)/).filter(Boolean);
  const initials = parts.length > 1 ? parts[0][0] + parts[1][0] : String(name).slice(0, 2);
  return h('span', { class: `avatar ${size}`.trim(), style: `--hue:${AVATAR_HUES[n % AVATAR_HUES.length]}`, 'aria-hidden': 'true' }, initials.toUpperCase());
}
function groupAvatar(names, size = '') {
  const others = names.filter((n) => !isMe(n));
  return h('span', { class: `avatar-group ${size}`.trim(), 'aria-hidden': 'true' }, avatar(others[0] || '?', 'mini'), avatar(others[1] || others[0] || '?', 'mini'));
}

const ICONS = {
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  compose: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14c2.4 0 4 1.5 4.5 4"/>',
};
const svgIcon = (name) => h('span', { class: 'ico', 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>` });

// A training pack inside a bubble: name, code and a Copy button.
function packCard(p) {
  return h('div', { class: 'msg-pack' },
    h('span', { class: 'msg-pack-label' }, '📦 Training pack', p.difficulty ? ` · ${p.difficulty}` : ''),
    h('strong', {}, p.name, p.creator ? h('span', { class: 'pack-by' }, ' by ', p.creator) : null),
    h('div', { class: 'pack-code' }, h('code', {}, p.code), h('button', { type: 'button', class: 'btn small copy-code', 'data-code': p.code, 'aria-label': `Copy code ${p.code}` }, 'Copy')),
    p.onSite ? h('a', { class: 'small', href: `/packs?q=${enc(p.code)}` }, 'See it in the pack finder') : h('span', { class: 'small muted-on-bubble' }, 'Not a pack from RL Reps lessons'));
}

// Draws messages like a phone: runs from the same person stick together, the last
// bubble of a run gets the tail, a time divider appears after a 15-minute gap,
// and in groups the sender's name sits above their run.
function messageList(isGroup) {
  const list = h('ol', { class: `bubbles${isGroup ? ' is-group' : ''}`, 'aria-live': 'polite' });
  let prev = null;
  const add = (msgs) => {
    for (const m of msgs) {
      const gap = !prev || new Date(m.createdAt) - new Date(prev.createdAt) > 15 * 60000;
      if (gap) list.append(h('li', { class: 'divider' }, dividerText(m.createdAt)));
      if (m.system) {
        list.append(h('li', { class: 'system-note' }, m.text));
        prev = m;
        continue;
      }
      const mine = isMe(m.from);
      const startsRun = gap || !prev || prev.system || !sameName(prev.from, m.from);
      // The bubble before this one ends its run if the sender changed.
      if (startsRun) list.querySelector('li.bubble:last-of-type')?.classList.add('tail');
      else list.querySelector('li.bubble:last-of-type')?.classList.remove('tail');
      const li = h('li', { class: `bubble ${mine ? 'mine' : 'theirs'} tail${startsRun ? ' run-start' : ''}`, title: new Date(m.createdAt).toLocaleString() },
        isGroup && !mine && startsRun ? h('a', { class: 'sender', href: `/u/${enc(m.from)}` }, m.from) : null,
        isGroup && !mine ? avatar(m.from, 'mini side') : null,
        m.hidden ? h('p', { class: 'msg-text hidden-msg' }, 'Message from a player you blocked') : null,
        m.text ? h('p', { class: 'msg-text' }, m.text) : null,
        m.pack ? packCard(m.pack) : null);
      list.append(li);
      prev = m;
    }
  };
  return { list, add, last: () => prev?.createdAt || '' };
}

// The bar at the bottom: [+] attaches a pack, a rounded text box, a round send button.
function composeBar(onSend, { placeholder = 'Message', pack: startPack = null } = {}) {
  let pack = startPack;
  const text = h('textarea', { class: 'compose-input', rows: 1, maxlength: 1000, placeholder, 'aria-label': 'Message' });
  const status = h('p', { class: 'compose-status', role: 'status' });
  const chip = h('div', { class: 'compose-pack' });
  const code = h('input', { placeholder: 'Pack code: XXXX-XXXX-XXXX-XXXX', maxlength: 19, autocomplete: 'off', 'aria-label': 'Training pack code' });
  const packName = h('input', { placeholder: 'Name (optional)', maxlength: 60, 'aria-label': 'Pack name' });
  const tray = h('div', { class: 'compose-tray', hidden: true },
    h('div', { class: 'compose-tray-row' }, code, packName,
      h('button', { type: 'button', class: 'btn small', onclick: () => {
        const c = code.value.trim().toUpperCase();
        if (!PACK_CODE_RE.test(c)) { status.textContent = 'A pack code looks like 0A40-E21D-61C1-49C6.'; return; }
        pack = { code: c, name: packName.value.trim() };
        code.value = ''; packName.value = ''; tray.hidden = true; status.textContent = '';
        showChip(); text.focus();
      } }, 'Attach')),
    h('p', { class: 'small muted' }, 'Or use “Send to a player” on any pack in the ', h('a', { href: '/packs' }, 'pack finder'), '.'));
  const showChip = () => fill(chip, pack ? [h('span', {}, '📦 ', pack.name || 'Training pack', ' · ', h('code', {}, pack.code)), h('button', { type: 'button', class: 'chip-x', 'aria-label': 'Remove pack', onclick: () => { pack = null; showChip(); } }, '×')] : []);
  showChip();
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 140)}px`; };
  text.addEventListener('input', grow);
  const sendBtn = h('button', { type: 'submit', class: 'send-btn', 'aria-label': 'Send' }, svgIcon('send'));
  const form = h('form', { class: 'compose', onsubmit: async (e) => {
    e.preventDefault();
    if (!text.value.trim() && !pack) return text.focus();
    sendBtn.disabled = true;
    try {
      await onSend({ text: text.value, pack: pack ? { code: pack.code, name: pack.name || undefined } : undefined });
      text.value = ''; pack = null; showChip(); grow(); status.textContent = '';
    } catch (err) {
      status.textContent = err.message;
    } finally {
      sendBtn.disabled = false;
      text.focus();
    }
  } },
  tray, chip, status,
  h('div', { class: 'compose-row' },
    h('button', { type: 'button', class: 'round-btn', 'aria-label': 'Attach a training pack', title: 'Attach a training pack', onclick: () => { tray.hidden = !tray.hidden; if (!tray.hidden) code.focus(); } }, svgIcon('plus')),
    h('div', { class: 'compose-field' }, text, sendBtn)));
  // Enter sends, Shift+Enter makes a new line.
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  form.focusText = () => text.focus();
  return form;
}

// "Report" opens this small form.
function reportForm(username, { hasChat = false } = {}) {
  const status = h('p', { class: 'form-status', role: 'status' });
  const form = h('form', { class: 'report-form', onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const r = await api('/reports', { method: 'POST', body: { username, reason: fd.get('reason'), details: fd.get('details'), includeMessages: fd.get('includeMessages') === 'on' } });
      fill(form, h('p', { class: 'form-status ok' }, r.message));
    } catch (err) {
      status.textContent = err.message; status.className = 'form-status error';
    }
  } },
  h('strong', {}, `Report ${username}`),
  h('label', {}, 'What happened?', h('select', { name: 'reason', required: true }, Object.entries(REPORT_REASONS).map(([v, l]) => h('option', { value: v }, l)))),
  h('label', {}, 'Anything else (optional)', h('textarea', { name: 'details', rows: 3, maxlength: 1000 })),
  hasChat ? h('label', { class: 'check-row' }, h('input', { type: 'checkbox', name: 'includeMessages', checked: true }), 'Include our latest messages') : null,
  h('button', { class: 'btn', type: 'submit' }, 'Send report'),
  status);
  return form;
}

// Rows in the side panel of a chat (block, report, …).
function sheetButton(label, onclick, danger = false) {
  return h('button', { type: 'button', class: `sheet-row${danger ? ' danger' : ''}`, onclick }, label);
}
async function toggleBlock(username, blocked) {
  if (!blocked && !confirm(`Block ${username}? You won’t be able to message each other, and you’ll stop being friends.`)) return false;
  await api(`/users/me/blocks/${enc(username)}`, { method: blocked ? 'DELETE' : 'PUT' });
  return true;
}

// A friend button that follows the friendship: Add friend → Requested → Accept → Friends.
function friendButton(username, state, after) {
  const labels = { null: '+ Add friend', 'request-sent': 'Requested', 'request-received': 'Accept', friends: 'Friends ✓' };
  const btn = h('button', { type: 'button', class: `btn small${state === 'friends' || state === 'request-sent' ? ' ghost' : ''}` }, labels[state ?? null]);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      if (state === 'friends' || state === 'request-sent') {
        if (!confirm(state === 'friends' ? `Remove ${username} from your friends?` : 'Take back your friend request?')) return;
        await api(`/users/me/friends/${enc(username)}`, { method: 'DELETE' });
      } else {
        await api(`/users/me/friends/${enc(username)}`, { method: 'PUT' });
      }
      await refreshMe();
      if (after) after(); else route();
    } catch (err) {
      alert(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  return btn;
}

// A chat fills the window below the site header (whose height changes with the window).
function fitChat() {
  const screen = app.querySelector('.chat-screen');
  if (!screen) return;
  const top = document.querySelector('.topbar')?.offsetHeight || 64;
  screen.style.height = `${window.innerHeight - top}px`;
}
window.addEventListener('resize', fitChat);

// ---------- /messages ----------
async function messagesView() {
  if (!me.user) return needLogin(here());
  const { conversations } = await api('/users/me/conversations');
  const requests = conversations.filter((c) => c.status === 'request-received');
  const chats = conversations.filter((c) => c.status !== 'request-received');
  const title = (c) => (c.kind === 'group' ? c.name : c.with);
  const preview = (c) => {
    if (c.status === 'request-sent') return 'Request sent · waiting for them to accept';
    if (!c.last) return '';
    const who = c.last.system ? '' : isMe(c.last.from) ? 'You: ' : c.kind === 'group' ? `${c.last.from}: ` : '';
    return `${who}${c.last.text || ''}${c.last.pack ? `${c.last.text ? ' ' : ''}📦 Training pack` : ''}`;
  };
  const row = (c) => h('li', {},
    h('a', { class: `thread${c.unread && c.status !== 'request-sent' ? ' unread' : ''}`, href: c.page },
      c.unread && c.status !== 'request-sent' ? h('span', { class: 'unread-dot', 'aria-label': 'Unread' }) : h('span', { class: 'unread-space' }),
      c.kind === 'group' ? groupAvatar(c.members) : avatar(c.with),
      h('span', { class: 'thread-main' },
        h('span', { class: 'thread-top' }, h('strong', { class: 'thread-name' }, title(c)), c.last ? h('time', { datetime: c.last.at }, whenText(c.last.at)) : null),
        h('span', { class: 'thread-preview' }, preview(c)))));

  const reqList = h('ul', { class: 'threads' }, requests.map(row));
  render(
    h('div', { class: 'msg-home' },
      h('header', { class: 'msg-home-head' },
        h('h1', {}, 'Messages'),
        h('div', { class: 'msg-home-actions' },
          h('a', { class: 'icon-btn', href: '/friends', title: 'Friends', 'aria-label': 'Friends' }, svgIcon('people'), me.friendRequests ? h('span', { class: 'nav-badge' }, String(me.friendRequests)) : null),
          h('a', { class: 'icon-btn accent', href: '/messages/new', title: 'New message', 'aria-label': 'New message' }, svgIcon('compose')))),
      requests.length ? h('details', { class: 'requests', open: true },
        h('summary', {}, `Message requests (${requests.length})`, h('span', { class: 'muted small' }, ' · from players who aren’t your friends')), reqList) : null,
      chats.length ? h('ul', { class: 'threads' }, chats.map(row))
        : h('div', { class: 'empty-chats' },
          h('p', {}, 'No chats yet.'),
          h('p', { class: 'muted' }, 'Add friends to chat straight away or start a group, or message any player by their username.'),
          h('div', { class: 'row' }, h('a', { class: 'btn', href: '/messages/new' }, 'New message'), h('a', { class: 'btn ghost', href: '/friends' }, 'Find friends')))));
}

// ---------- /messages/new ----------
// Pick friends as chips (one = a chat, two or more = a group), or type any username.
async function newMessageView() {
  if (!me.user) return needLogin(here());
  const params = new URLSearchParams(location.search);
  const sharePack = PACK_CODE_RE.test(params.get('pack') || '') ? { code: params.get('pack'), name: params.get('packName') || '' } : null;
  const { friends } = await api('/users/me/friends');
  const picked = params.get('to') ? [params.get('to')] : [];
  const chips = h('span', { class: 'to-chips' });
  const toInput = h('input', { class: 'to-input', placeholder: picked.length ? '' : 'Name', autocomplete: 'off', 'aria-label': 'To' });
  const groupName = h('input', { class: 'group-name-input', maxlength: 40, placeholder: 'Group name (optional)', 'aria-label': 'Group name' });
  const groupRow = h('div', { class: 'to-row', hidden: true }, h('span', { class: 'to-label' }, 'Name:'), groupName);
  const list = h('ul', { class: 'pick-list' });
  const hint = h('p', { class: 'small muted pick-hint' });
  const drawPicked = () => {
    fill(chips, picked.map((n) => h('span', { class: 'to-chip' }, n, h('button', { type: 'button', class: 'chip-x', 'aria-label': `Remove ${n}`, onclick: () => { picked.splice(picked.indexOf(n), 1); drawPicked(); drawList(); } }, '×'))));
    groupRow.hidden = picked.length < 2;
    hint.textContent = picked.length >= 2 ? `Group chat with ${picked.length} friends.` : picked.length === 1 ? '' : friends.length ? 'Pick a friend, or two or more for a group chat. You can also type any player’s username.' : 'Type a player’s username. Add friends to start group chats.';
  };
  const drawList = () => {
    const q = toInput.value.trim().toLowerCase();
    const options = friends.filter((f) => !picked.some((p) => sameName(p, f.username)) && (!q || f.username.toLowerCase().includes(q) || (f.discord && f.discord.username.toLowerCase().includes(q))));
    fill(list, options.map((f) => h('li', {}, h('button', { type: 'button', class: 'pick', onclick: () => { picked.push(f.username); toInput.value = ''; drawPicked(); drawList(); toInput.focus(); } },
      avatar(f.username), h('span', {}, h('strong', {}, f.username), f.discord ? h('span', { class: 'small muted' }, ` · ${f.discord.username}`) : null)))));
  };
  toInput.addEventListener('input', drawList);
  toInput.addEventListener('keydown', (e) => {
    if (e.key === 'Backspace' && !toInput.value && picked.length) { picked.pop(); drawPicked(); drawList(); }
    if (e.key === 'Enter') { e.preventDefault(); bar.focusText(); }
  });
  drawPicked();
  drawList();

  const bar = composeBar(async (msg) => {
    const typed = toInput.value.trim();
    const names = [...picked];
    if (typed && !names.some((n) => sameName(n, typed))) names.push(typed);
    if (!names.length) throw new Error('Pick a friend or type a username.');
    if (names.length >= 2) {
      const notFriends = names.filter((n) => !friends.some((f) => sameName(f.username, n)));
      if (notFriends.length) throw new Error(`Group chats are for friends. Add ${notFriends.join(', ')} as a friend first.`);
      const r = await api('/users/me/groups', { method: 'POST', body: { name: groupName.value, members: names, ...msg } });
      return navigate(r.conversation.page);
    }
    try {
      await api('/users/me/conversations', { method: 'POST', body: { to: names[0], ...msg } });
    } catch (err) {
      if (err.status !== 409) throw err;
      await api(`/users/me/conversations/${enc(names[0])}/messages`, { method: 'POST', body: msg }); // already chatting
    }
    navigate(`/messages/${enc(names[0])}`);
  }, { pack: sharePack, placeholder: 'Message' });

  render(
    h('div', { class: 'chat-screen' },
      h('header', { class: 'chat-bar' },
        h('a', { class: 'icon-btn', href: '/messages', 'aria-label': 'Back to messages' }, svgIcon('back')),
        h('strong', { class: 'chat-bar-title' }, sharePack ? 'Send a training pack' : 'New message'),
        h('span', { class: 'icon-btn-space' })),
      h('div', { class: 'to-box' }, h('div', { class: 'to-row' }, h('span', { class: 'to-label' }, 'To:'), chips, toInput), groupRow),
      h('div', { class: 'chat-scroll' }, hint, list),
      bar));
  document.body.classList.add('in-chat');
  fitChat();
  toInput.focus();
}

// ---------- one chat (direct or group) ----------
async function chatScreen({ load, send, poll, title, avatarEl, subtitle, banner, panel, canSend }) {
  const data = await load();
  const view = messageList(data.isGroup);
  view.add(data.messages);
  const scroll = h('div', { class: 'chat-scroll' }, view.list);
  const down = () => { scroll.scrollTop = scroll.scrollHeight; };
  const side = h('aside', { class: 'chat-panel-sheet', hidden: true });
  const toggleInfo = () => {
    side.hidden = !side.hidden;
    if (!side.hidden) fill(side, panel(data));
  };
  const bottom = canSend(data)
    ? composeBar(async (msg) => { const m = await send(msg); view.add([m]); down(); })
    : null;
  render(
    h('div', { class: 'chat-screen' },
      h('header', { class: 'chat-bar' },
        h('a', { class: 'icon-btn', href: '/messages', 'aria-label': 'Back to messages' }, svgIcon('back')),
        h('button', { type: 'button', class: 'chat-bar-who', onclick: toggleInfo, 'aria-label': 'Chat details' },
          avatarEl(data), h('span', { class: 'chat-bar-text' }, h('strong', {}, title(data)), subtitle(data))),
        h('button', { type: 'button', class: 'icon-btn', onclick: toggleInfo, 'aria-label': 'Chat details', title: 'Details' }, svgIcon('info'))),
      side,
      scroll,
      banner(data),
      bottom));
  document.body.classList.add('in-chat');
  fitChat();
  down();
  requestAnimationFrame(down);
  if (bottom && matchMedia('(pointer: fine)').matches) bottom.focusText(); // not on phones: the keyboard would jump up
  refreshMe(); // the unread badge in the header drops

  stopChatTimer();
  if (!poll || !canSend(data)) return;
  const path = location.pathname;
  chatTimer = setInterval(async () => {
    if (location.pathname !== path) return stopChatTimer();
    if (document.hidden) return;
    try {
      const fresh = (await poll(view.last())).filter((m) => m.createdAt > view.last());
      if (fresh.length) {
        const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
        view.add(fresh);
        if (atBottom) down();
      }
    } catch { /* try again next time */ }
  }, 4000);
}

async function chatView(name) {
  if (!me.user) return needLogin(here());
  const url = `/users/me/conversations/${enc(name)}`;
  let first;
  try {
    first = await api(url);
  } catch (err) {
    if (err.status !== 404) throw err;
    return navigate(`/u/${enc(name)}`); // no chat yet: their profile has a message box
  }
  setPage(`Messages with ${first.with.username}`);
  const status = first.conversation.status;
  return chatScreen({
    load: async () => ({ ...first, isGroup: false }),
    send: (msg) => api(`${url}/messages`, { method: 'POST', body: msg }),
    poll: async (after) => (await api(`${url}?after=${enc(after)}`)).messages,
    title: (d) => d.with.username,
    avatarEl: (d) => avatar(d.with.username, 'small'),
    subtitle: (d) => (d.with.discord ? h('span', { class: 'chat-bar-sub' }, discordBadge(d.with.discord)) : null),
    canSend: (d) => d.conversation.status === 'accepted' && !d.youBlocked,
    banner: (d) => {
      const other = d.with.username;
      if (d.youBlocked) return h('div', { class: 'chat-banner' }, h('p', {}, `You blocked ${other}.`), h('button', { class: 'btn small ghost', onclick: async () => { await toggleBlock(other, true); route(); } }, 'Unblock'));
      if (status === 'request-received') {
        return h('div', { class: 'chat-banner request' },
          h('p', {}, h('strong', {}, other), ' wants to message you. They won’t know if you decline.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn', onclick: async () => { await api(url, { method: 'PATCH', body: { status: 'accepted' } }); await refreshMe(); route(); } }, 'Accept'),
            h('button', { class: 'btn ghost', onclick: async () => { await api(url, { method: 'DELETE' }); await refreshMe(); navigate('/messages'); } }, 'Decline'),
            h('button', { class: 'btn ghost', onclick: async () => { if (await toggleBlock(other, false)) { await api(url, { method: 'DELETE' }).catch(() => {}); navigate('/messages'); } } }, 'Block')));
      }
      if (status === 'request-sent') {
        return h('div', { class: 'chat-banner' },
          h('p', { class: 'muted' }, `Request sent. You can send more once ${other} accepts.`),
          h('button', { class: 'btn ghost small', onclick: async () => { if (!confirm('Take back your message request?')) return; await api(url, { method: 'DELETE' }); navigate('/messages'); } }, 'Take it back'));
      }
      return null;
    },
    panel: (d) => {
      const other = d.with.username;
      const reportSlot = h('div', {});
      return [
        h('div', { class: 'sheet-head' }, avatar(other, 'big'), h('strong', {}, other), discordBadge(d.with.discord),
          h('a', { class: 'small', href: `/u/${enc(other)}` }, 'View profile')),
        sheetButton(d.youBlocked ? `Unblock ${other}` : `Block ${other}`, async () => { if (await toggleBlock(other, d.youBlocked)) route(); }, !d.youBlocked),
        sheetButton(`Report ${other}`, () => fill(reportSlot, reportSlot.childElementCount ? [] : reportForm(other, { hasChat: true })), true),
        reportSlot,
      ];
    },
  });
}

async function groupView(id) {
  if (!me.user) return needLogin(here());
  const url = `/users/me/groups/${enc(id)}`;
  const first = await api(url);
  setPage(first.conversation.name);
  return chatScreen({
    load: async () => ({ ...first, isGroup: true }),
    send: (msg) => api(`${url}/messages`, { method: 'POST', body: msg }),
    poll: async (after) => (await api(`${url}?after=${enc(after)}`)).messages,
    title: (d) => d.conversation.name,
    avatarEl: (d) => groupAvatar(d.conversation.members, 'small'),
    subtitle: (d) => h('span', { class: 'chat-bar-sub' }, `${d.members.length} players`),
    canSend: () => true,
    banner: () => null,
    panel: (d) => {
      const mineToRemove = sameName(d.conversation.createdBy, me.user.username);
      const nameInput = h('input', { value: d.conversation.name, maxlength: 40, 'aria-label': 'Group name' });
      const addSlot = h('div', {});
      return [
        h('div', { class: 'sheet-head' }, groupAvatar(d.conversation.members, 'big'),
          h('form', { class: 'rename', onsubmit: async (e) => { e.preventDefault(); await api(url, { method: 'PATCH', body: { name: nameInput.value } }); route(); } },
            nameInput, h('button', { class: 'btn small', type: 'submit' }, 'Rename'))),
        h('p', { class: 'sheet-label' }, `${d.members.length} players`),
        h('ul', { class: 'sheet-members' }, d.members.map((m) => h('li', {},
          avatar(m.username, 'small'), h('a', { href: `/u/${enc(m.username)}` }, isMe(m.username) ? `${m.username} (you)` : m.username),
          m.discord ? h('span', { class: 'small muted' }, m.discord.username) : null,
          mineToRemove && !isMe(m.username) ? h('button', { type: 'button', class: 'link-btn danger', onclick: async () => { if (!confirm(`Remove ${m.username} from the group?`)) return; await api(url, { method: 'PATCH', body: { remove: [m.username] } }); route(); } }, 'Remove') : null))),
        sheetButton('+ Add friends', async () => {
          if (addSlot.childElementCount) return fill(addSlot);
          const { friends } = await api('/users/me/friends');
          const can = friends.filter((f) => !d.members.some((m) => sameName(m.username, f.username)));
          fill(addSlot, can.length
            ? h('ul', { class: 'sheet-members' }, can.map((f) => h('li', {}, avatar(f.username, 'small'), h('span', {}, f.username),
              h('button', { type: 'button', class: 'btn small', onclick: async () => { try { await api(url, { method: 'PATCH', body: { add: [f.username] } }); route(); } catch (err) { alert(err.message); } } }, 'Add'))))
            : h('p', { class: 'small muted' }, 'All your friends are already here. ', h('a', { href: '/friends' }, 'Find more friends'), '.'));
        }),
        addSlot,
        sheetButton('Leave group', async () => { if (!confirm('Leave this group chat?')) return; await api(url, { method: 'DELETE' }); navigate('/messages'); }, true),
      ];
    },
  });
}

// ---------- /friends ----------
async function friendsView() {
  if (!me.user) return needLogin(here());
  const data = await api('/users/me/friends');
  const results = h('div', { class: 'search-results-people' });
  const q = h('input', { type: 'search', class: 'friend-search', placeholder: 'Exact RL Reps or Discord username', autocomplete: 'off', 'aria-label': 'Find a player' });
  const personRow = (p, actions) => h('li', { class: 'person' },
    avatar(p.username),
    h('span', { class: 'person-main' }, h('a', { href: `/u/${enc(p.username)}` }, h('strong', {}, p.username)), p.discord ? discordBadge(p.discord) : null),
    h('span', { class: 'person-actions' }, actions));
  const search = h('form', { class: 'friend-find', onsubmit: async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/players?q=${enc(q.value.trim())}`);
      fill(results, r.players.length
        ? h('ul', { class: 'people' }, r.players.map((p) => personRow(p, p.you ? h('span', { class: 'muted small' }, 'That’s you') : [
          friendButton(p.username, p.friendship),
          h('a', { class: 'btn small ghost', href: p.conversation ? `/messages/${enc(p.username)}` : `/u/${enc(p.username)}` }, 'Message')])))
        : h('p', { class: 'muted' }, `No player called “${r.query}”. Check the spelling: it has to be their exact RL Reps or Discord username.`));
    } catch (err) {
      fill(results, h('p', { class: 'form-status error' }, err.message));
    }
  } }, q, h('button', { class: 'btn', type: 'submit' }, 'Find'));

  const section = (title, items) => (items.length ? h('section', { class: 'friends-section' }, h('h2', {}, title), h('ul', { class: 'people' }, items)) : null);
  render(
    h('div', { class: 'friends-page' },
      h('header', { class: 'msg-home-head' }, h('h1', {}, 'Friends'), h('a', { class: 'icon-btn', href: '/messages', title: 'Messages', 'aria-label': 'Messages' }, svgIcon('compose'))),
      h('section', { class: 'friends-section' }, h('h2', {}, 'Find a player'), search, results),
      section(`Friend requests (${data.incoming.length})`, data.incoming.map((p) => personRow(p, [friendButton(p.username, 'request-received'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: async () => { await api(`/users/me/friends/${enc(p.username)}`, { method: 'DELETE' }); await refreshMe(); route(); } }, 'Decline')]))),
      h('section', { class: 'friends-section' }, h('h2', {}, `Your friends (${data.friends.length})`),
        data.friends.length
          ? h('ul', { class: 'people' }, data.friends.map((p) => personRow(p, [h('a', { class: 'btn small', href: `/messages/${enc(p.username)}`, onclick: async (e) => {
            // No chat yet: open the new-message screen with them picked.
            e.preventDefault();
            try { await api(`/users/me/conversations/${enc(p.username)}`); navigate(`/messages/${enc(p.username)}`); } catch { navigate(`/messages/new?to=${enc(p.username)}`); }
          } }, 'Message'), friendButton(p.username, 'friends')])))
          : h('p', { class: 'muted' }, 'No friends yet. Find players above by their username, or add people you’ve chatted with.')),
      section('Requests you sent', data.outgoing.map((p) => personRow(p, friendButton(p.username, 'request-sent')))),
      section('People you’ve chatted with', data.suggestions.map((p) => personRow(p, friendButton(p.username, null))))));
}

// ---------- /u/:name ----------
async function profileView(name) {
  const p = await api(`/users/${enc(name)}`);
  const flash = sessionStorage.getItem('rlreps_flash');
  if (flash && isMe(p.username)) { sessionStorage.removeItem('rlreps_flash'); setTimeout(() => app.querySelector('.profile-head')?.after(h('p', { class: 'form-status ok' }, flash)), 0); }
  setPage(`${p.username} on RL Reps`);
  const mine = isMe(p.username);
  let action = null;
  if (!me.user) {
    action = h('p', { class: 'muted' }, h('a', { href: '/login', onclick: () => sessionStorage.setItem('rlreps_after_login', here()) }, 'Log in'), ' to add or message this player.');
  } else if (mine) {
    action = h('p', { class: 'muted' }, 'This is your profile. ', !p.discord && me.user.discordAvailable ? [h('a', { href: '/account#discord' }, 'Connect your Discord'), ' so people know who you are.'] : null);
  } else if (p.youBlocked) {
    action = h('div', { class: 'row' }, h('p', { class: 'muted' }, 'You blocked this player.'), h('button', { class: 'btn small ghost', onclick: async () => { await toggleBlock(p.username, true); route(); } }, 'Unblock'));
  } else {
    const msgBox = h('div', { class: 'profile-compose', hidden: Boolean(p.conversation) });
    if (!p.conversation) {
      msgBox.append(
        p.friendship === 'friends' ? null : h('p', { class: 'small muted' }, 'You’re not friends yet, so your first message is a request they can accept.'),
        composeBar(async (msg) => {
          await api('/users/me/conversations', { method: 'POST', body: { to: p.username, ...msg } });
          navigate(`/messages/${enc(p.username)}`);
        }, { placeholder: `Message ${p.username}` }));
    }
    action = h('div', { class: 'profile-actions' },
      h('div', { class: 'row' },
        friendButton(p.username, p.friendship),
        p.conversation ? h('a', { class: 'btn small ghost', href: `/messages/${enc(p.username)}` }, 'Open chat') : null),
      msgBox);
  }
  const reportSlot = h('div', {});
  const filled = profileFilled(p.profile);
  render(
    h('div', { class: `profile-page pf-color-${(p.profile && p.profile.color) || 'orange'}` },
      profileCard(p, { editLink: mine && filled }),
      mine && !filled ? h('section', { class: 'pf-empty' },
        h('h2', {}, 'Make your profile yours'),
        h('p', { class: 'muted' }, 'Add your rank, what you’re working on and how you play, so friends and teammates know who they’re practicing with.'),
        h('a', { class: 'btn', href: '/profile' }, 'Set up my profile')) : null,
      action,
      me.user && !mine ? h('div', { class: 'safety-row' },
        h('button', { type: 'button', class: 'link-btn', onclick: async () => { if (await toggleBlock(p.username, p.youBlocked)) route(); } }, p.youBlocked ? 'Unblock' : 'Block'),
        h('button', { type: 'button', class: 'link-btn', onclick: () => fill(reportSlot, reportSlot.childElementCount ? [] : reportForm(p.username, { hasChat: Boolean(p.conversation) })) }, 'Report')) : null,
      reportSlot));
}

// A player's profile as others see it: banner, rank badge, bio, stats, goals and
// details. The profile page and the editor's live preview both draw it.
function rankTierOf(rank) {
  if (!rank || rank === 'Unranked') return 'unranked';
  if (rank === 'Supersonic Legend') return 'ssl';
  return rank.replace(/ I+$/, '').toLowerCase().replace(/ /g, '-');
}
function profileFilled(pr) {
  return PROFILE_SHOWN.some((k) => pr && pr[k] != null && pr[k] !== '' && pr[k] !== false && !(Array.isArray(pr[k]) && !pr[k].length));
}
function profileCard(p, { editLink = false } = {}) {
  const pr = p.profile || {};
  const st = p.stats || {};
  const details = [['playlist', 'Main playlist'], ['playstyle', 'Playstyle'], ['platform', 'Platform'], ['region', 'Region'], ['hitbox', 'Hitbox']]
    .filter(([k]) => pr[k]).map(([k, label]) => h('div', { class: 'pf-detail' }, h('span', { class: 'muted small' }, label), h('strong', {}, pr[k])));
  return [
    h('div', { class: 'pf-banner' }),
    h('header', { class: 'profile-head' },
      avatar(p.username, 'big'),
      h('div', {},
        h('h1', {}, p.username),
        pr.rank ? h('p', { class: 'pf-rank-line' }, h('span', { class: `rank-badge rank-${rankTierOf(pr.rank)}` }, pr.rank)) : null,
        p.discord ? h('p', {}, 'Discord: ', discordBadge(p.discord)) : null,
        p.memberSince ? h('p', { class: 'muted small' }, `Member since ${new Date(`${p.memberSince}T12:00:00`).toLocaleDateString([], { month: 'long', year: 'numeric' })}`) : null),
      editLink ? h('a', { class: 'btn small ghost pf-edit', href: '/profile' }, 'Edit profile') : null),
    pr.lookingForTeam ? h('p', { class: 'lft-pill' }, '🤝 Looking for teammates') : null,
    pr.bio ? h('p', { class: 'pf-bio' }, pr.bio) : null,
    h('div', { class: 'pf-stats' },
      h('div', {}, h('strong', {}, String(st.lessonsDone || 0)), h('span', {}, st.lessonsDone === 1 ? 'lesson done' : 'lessons done')),
      h('div', {}, h('strong', {}, String(st.coursesFinished || 0)), h('span', {}, st.coursesFinished === 1 ? 'course finished' : 'courses finished')),
      h('div', {}, h('strong', {}, `${st.streak || 0}${st.streak ? ' 🔥' : ''}`), h('span', {}, 'day streak'))),
    pr.goals && pr.goals.length ? h('section', { class: 'pf-section' }, h('h2', {}, 'Working on'), h('div', { class: 'chips' }, pr.goals.map((g) => h('span', { class: 'goal-chip' }, g)))) : null,
    details.length ? h('section', { class: 'pf-section' }, h('div', { class: 'pf-details' }, details)) : null,
  ];
}

// /profile: pick your rank, goals, playstyle and so on (choices from GET /profile-options).
// Every click saves straight away, and the preview next to it shows your profile as others see it.
const PROFILE_SHOWN = ['rank', 'playlist', 'goals', 'playstyle', 'platform', 'region', 'hitbox', 'lookingForTeam', 'bio'];
const PROFILE_GROUPS = [
  ['Your rank', ['rank', 'playlist']],
  ['How you play', ['goals', 'playstyle', 'lookingForTeam']],
  ['Your setup', ['platform', 'region', 'hitbox']],
  ['About you', ['bio', 'color']],
];
let profileOptionsCache = null;
async function profileEditView() {
  if (!me.user) {
    sessionStorage.setItem('rlreps_after_login', '/profile');
    navigate('/login');
    return;
  }
  const [{ profile }, opts, pub] = await Promise.all([api('/users/me/profile'), profileOptionsCache || api('/profile-options'), api(`/users/${enc(me.user.username)}`)]);
  profileOptionsCache = opts;
  const field = Object.fromEntries(opts.fields.map((f) => [f.name, f]));
  const value = { ...profile };

  // Live preview: redrawn on every click.
  const preview = h('div', { class: 'profile-page pf-preview-card' });
  const drawPreview = () => {
    preview.className = `profile-page pf-preview-card pf-color-${value.color || 'orange'}`;
    fill(preview, profileCard({ ...pub, profile: value }));
  };

  // Saving: straight after a click, or once you pause typing in "About me".
  const status = h('span', { class: 'save-state', role: 'status', 'aria-live': 'polite' }, 'Changes save as you go');
  let timer = null;
  let saving = Promise.resolve();
  const body = () => Object.fromEntries(opts.fields.filter((f) => value[f.name] != null && value[f.name] !== '').map((f) => [f.name, value[f.name]]));
  function saveNow() {
    clearTimeout(timer);
    timer = null;
    status.className = 'save-state';
    status.textContent = 'Saving…';
    saving = saving.then(async () => {
      try {
        await api('/users/me/profile', { method: 'PUT', body: body() });
        status.className = 'save-state ok';
        status.textContent = 'Saved ✓';
      } catch (err) {
        status.className = 'save-state error';
        status.textContent = err.message;
      }
    });
    return saving;
  }
  // Leaving the page with a save still waiting: send it anyway.
  const flush = () => { if (timer) saveNow(); };
  window.addEventListener('pagehide', flush, { once: true });
  const dirty = (wait = 0) => {
    drawPreview();
    clearTimeout(timer);
    status.className = 'save-state';
    status.textContent = 'Saving…';
    timer = setTimeout(saveNow, wait);
  };

  function chipsOne(f) {
    const group = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': f.label });
    const draw = () => fill(group, f.choices.map((c) => h('button', {
      type: 'button', class: 'chip-btn', role: 'radio', 'aria-checked': String(value[f.name] === c),
      onclick: () => { value[f.name] = value[f.name] === c ? null : c; draw(); dirty(); },
    }, c)));
    draw();
    return group;
  }
  function chipsMany(f) {
    const note = h('span', { class: 'muted small' });
    const group = h('div', { class: 'chips', role: 'group', 'aria-label': f.label });
    const draw = () => {
      const picked = value[f.name] || [];
      note.textContent = `${picked.length} of ${f.max} picked`;
      fill(group, f.choices.map((c) => {
        const on = picked.includes(c);
        return h('button', {
          type: 'button', class: 'chip-btn', role: 'checkbox', 'aria-checked': String(on), disabled: !on && picked.length >= f.max,
          onclick: () => { value[f.name] = on ? picked.filter((x) => x !== c) : [...picked, c]; draw(); dirty(); },
        }, c);
      }));
    };
    draw();
    return [group, note];
  }
  function rankSelect(f) {
    return h('select', { 'aria-label': f.label, onchange: (e) => { value[f.name] = e.target.value || null; dirty(); } },
      h('option', { value: '' }, 'Not set'),
      f.choices.map((c) => h('option', { value: c, selected: value[f.name] === c }, c)));
  }
  function colorPick(f) {
    const group = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': f.label });
    const draw = () => fill(group, f.choices.map((c) => h('button', {
      type: 'button', class: `swatch pf-color-${c}`, role: 'radio', 'aria-label': c, title: c,
      'aria-checked': String((value[f.name] || 'orange') === c),
      onclick: () => { value[f.name] = c; draw(); dirty(); },
    })));
    draw();
    return group;
  }
  function control(f) {
    if (f.name === 'rank') return rankSelect(f);
    if (f.name === 'color') return colorPick(f);
    if (f.kind === 'one') return chipsOne(f);
    if (f.kind === 'many') return chipsMany(f);
    if (f.kind === 'flag') {
      return h('label', { class: 'switch-row' },
        h('input', { type: 'checkbox', checked: Boolean(value[f.name]), onchange: (e) => { value[f.name] = e.target.checked; dirty(); } }),
        h('span', {}, 'Show a “Looking for teammates” tag on my profile'));
    }
    const count = h('span', { class: 'muted small' }, `${(value.bio || '').length}/${f.max}`);
    return [h('textarea', { 'aria-label': f.label, rows: 3, maxlength: f.max, placeholder: 'Main since 2017, grinding for GC, always up for 2s after 8pm.', oninput: (e) => { value[f.name] = e.target.value; count.textContent = `${e.target.value.length}/${f.max}`; dirty(700); }, onblur: flush }, value[f.name] || ''), count];
  }

  const form = h('form', { class: 'profile-editor', onsubmit: (e) => e.preventDefault() },
    PROFILE_GROUPS.map(([title, names]) => h('section', { class: 'settings-card' },
      h('h2', {}, title),
      names.filter((n) => field[n]).map((n) => h('div', { class: 'pf-field' }, h('h3', {}, field[n].label), control(field[n]))))));

  drawPreview();
  render(h('div', { class: 'pf-edit-page' },
    h('div', { class: 'pf-edit-top' },
      h('div', {},
        h('h1', {}, 'Your profile'),
        h('p', { class: 'muted' }, 'Pick what fits. Everything is optional, saves as you click, and anyone who opens your profile can see it.')),
      h('div', { class: 'pf-edit-actions' }, status,
        h('a', { class: 'btn', href: `/u/${enc(me.user.username)}`, onclick: async (e) => { if (!timer) return; e.preventDefault(); await saveNow(); navigate(`/u/${enc(me.user.username)}`); } }, 'Done'))),
    h('div', { class: 'pf-edit-cols' },
      form,
      h('aside', { class: 'pf-preview', 'aria-label': 'Preview of your profile' },
        h('p', { class: 'pf-preview-label' }, 'Preview · how others see you'),
        preview))));
}

// Account page: connect or disconnect Discord (verified by signing in with Discord).
const DISCORD_RESULTS = {
  linked: ['ok', 'Discord connected. It now shows on your profile and in your chats.'],
  cancelled: ['error', 'Discord wasn’t connected: you cancelled on Discord’s page.'],
  taken: ['error', 'That Discord account is already connected to another RL Reps account.'],
  off: ['error', 'Connecting Discord isn’t switched on yet.'],
  error: ['error', 'Something went wrong connecting Discord. Please try again.'],
};
function discordCard() {
  const result = DISCORD_RESULTS[new URLSearchParams(location.search).get('discord')];
  const d = me.user.discord;
  return h('section', { class: 'settings-card', id: 'discord' },
    h('h2', {}, 'Discord'),
    result ? h('p', { class: `form-status ${result[0]}` }, result[1]) : null,
    d
      ? [h('p', {}, 'Connected: ', discordBadge(d)),
        h('p', { class: 'muted small' }, 'Other players see your Discord name on your profile and in chats, so they know who you are.'),
        h('button', { class: 'btn ghost', onclick: async () => { await api('/users/me/discord', { method: 'DELETE' }); await refreshMe(); route(); } }, 'Disconnect Discord')]
      : [h('p', { class: 'muted' }, 'Show your Discord name on your profile, so players you chat with know who you are. You sign in with Discord to prove it’s yours; we only get your Discord name, never your messages or servers.'),
        me.user.discordAvailable
          ? h('a', { class: 'btn discord-btn', href: '/api/v1/discord/connect' }, 'Connect Discord')
          : h('p', { class: 'muted small' }, 'Connecting Discord isn’t switched on yet. Check back soon.')]);
}

// Lesson pages come with their pack cards ready-made (lib/markdown.js); signed-in
// players get a "Send to a player" button added to each.
new MutationObserver(() => {
  if (!me.user) return;
  for (const box of app.querySelectorAll('.pack .pack-code:not(.has-send)')) {
    box.classList.add('has-send');
    const name = box.closest('.pack').querySelector('.pack-title strong')?.textContent || '';
    const code = box.querySelector('code')?.textContent || '';
    box.append(h('button', { type: 'button', class: 'btn ghost small send-pack', 'data-code': code, 'data-name': name, 'aria-label': `Send ${name} to a player` }, 'Send to a player'));
  }
}).observe(app, { childList: true, subtree: true });

// "Send to a player" on training pack cards opens /messages with the pack attached.
app.addEventListener('click', (e) => {
  const btn = e.target.closest('button.send-pack');
  if (!btn) return;
  const q = new URLSearchParams({ pack: btn.dataset.code, packName: btn.dataset.name || '' });
  navigate(`/messages/new?${q}`);
});

// ---------- router ----------
const PAGE_TITLES = { replays: 'Replay lab', messages: 'Messages', friends: 'Friends', profile: 'Your profile', u: 'Player profile', packs: 'Rocket League Training Pack Codes by Skill', create: 'Make your own course', made: 'Member-made course', login: 'Log in', register: 'Sign up', account: 'Account settings', 'forgot-password': 'Forgot password', 'reset-password': 'Choose a new password', advertise: 'Advertise on RL Reps', founder: 'Blain College, Founder of RL Reps', course: 'Course' };
// The first page comes ready-made from the server (lib/pages.js). If the API
// can't be reached at all on that first load, keep that page instead of an
// error: search engines obey robots.txt's "Disallow: /api/", so their API calls
// fail, and they would otherwise index "Something went wrong".
let firstLoad = true;
const keepReadyPage = (err) => err.status == null && app.childElementCount > 0;

// The Replay lab's code (public/replay-lab.js) loads only when it's needed.
let replayLabLoading = null;
function loadReplayLab() {
  if (window.ReplayLab) return Promise.resolve();
  replayLabLoading ||= new Promise((resolve, reject) => {
    document.head.append(h('script', { src: '/replay-lab.js', onload: resolve, onerror: () => { replayLabLoading = null; reject(new Error('The Replay lab didn’t load. Check your connection and reload the page.')); } }));
  });
  return replayLabLoading;
}

async function route() {
  const first = firstLoad;
  firstLoad = false;
  const parts = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  document.body.classList.toggle('on-advertise', parts[0] === 'advertise');
  document.body.classList.toggle('wide-page', parts[0] === 'replays' && Boolean(parts[1]));
  setPage(PAGE_TITLES[parts[0]] || null);
  if (parts[0] !== 'create' || !parts[1]) editorDirty = false;
  stopChatTimer();
  document.body.classList.remove('in-chat');
  try {
    // Every account needs an email (for password resets). Accounts made before
    // emails were required must add one before using the site.
    if (me.user && !me.user.email) return addEmailView();
    if (parts[0] === 'login') return authView('login');
    if (parts[0] === 'register') return authView('register');
    if (parts[0] === 'account') return await accountView();
    if (parts[0] === 'forgot-password') return forgotView();
    if (parts[0] === 'reset-password') return resetView();
    if (parts[0] === 'advertise') return advertiseView();
    if (parts[0] === 'founder') return await founderView();
    if (parts[0] === 'packs') return await packsView();
    if (parts[0] === 'replays') {
      await loadReplayLab();
      return parts[1] ? await ReplayLab.replayView(parts[1]) : await ReplayLab.listView();
    }
    if (parts[0] === 'messages' && parts[1] === 'new') return await newMessageView();
    if (parts[0] === 'messages' && parts[1] === 'g' && parts[2]) return await groupView(parts[2]);
    if (parts[0] === 'messages' && parts[1]) return await chatView(parts[1]);
    if (parts[0] === 'friends') return await friendsView();
    if (parts[0] === 'profile' && !parts[1]) return await profileEditView();
    if (parts[0] === 'messages') return await messagesView();
    if (parts[0] === 'u' && parts[1]) return await profileView(parts[1]);
    if (parts[0] === 'create' && parts[1]) return await courseEditorView(parts[1]);
    if (parts[0] === 'create') return await createView();
    if (parts[0] === 'made' && parts[2]) return await madeUnitView(parts[1], parts[2]);
    if (parts[0] === 'made' && parts[1]) return await madeCourseView(parts[1]);
    if (parts[0] === 'course' && parts[2]) return await unitView(parts[1], parts[2]);
    if (parts[0] === 'course' && parts[1]) return await courseView(parts[1]);
    return await catalogView();
  } catch (err) {
    if (first && keepReadyPage(err)) return;
    errorView(err);
  }
}

// One-click copy for training pack codes.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for browsers that block the clipboard API.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

app.addEventListener('click', async (e) => {
  const btn = e.target.closest('button.copy-code');
  if (!btn) return;
  const ok = await copyText(btn.dataset.code);
  btn.textContent = ok ? 'Copied ✓' : 'Press Cmd/Ctrl+C';
  btn.classList.toggle('copied', ok);
  if (!ok) {
    const range = document.createRange();
    range.selectNodeContents(btn.previousElementSibling);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }
  clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1800);
});

// Clicking a looping clip restarts it from the beginning.
app.addEventListener('click', (e) => {
  const img = e.target.closest('figure.clip img');
  if (!img) return;
  const url = new URL(img.src);
  url.searchParams.set('replay', Date.now());
  img.src = url.toString();
});

// ---------- question bot (bottom right) ----------
// A chat panel that asks POST /api/v1/assistant/questions. The chat is kept for this
// browser tab (sessionStorage), so it survives page changes and reloads.
const CHAT_KEY = 'rlreps_chat';
const CHAT_SUGGESTIONS = ['Where should a new player start?', 'How do I hit aerials more often?', 'How do I stop running out of boost?', 'How do I defend balls off my backboard?'];
const LESSON_REF = /\[\[([a-z0-9-]+)\/([a-z0-9-]+)\]\]/g;

function setupChat() {
  let chat = [];
  try { chat = JSON.parse(sessionStorage.getItem(CHAT_KEY)) || []; } catch { chat = []; }
  let busy = false;

  const icon = (d) => h('span', { class: 'chat-icon', 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${d}</svg>` });
  const bubbleIcon = '<path d="M20 12.5a7.5 7.5 0 0 1-11 6.6L4 20l1-4.3A7.5 7.5 0 1 1 20 12.5Z"/><path d="M9.5 10.2a2.6 2.6 0 1 1 3.3 2.5c-.5.2-.8.6-.8 1.1v.4M12 16.6h.01"/>';
  const log = h('div', { class: 'chat-log', 'aria-live': 'polite' });
  const input = h('textarea', { class: 'chat-input', rows: '1', maxlength: '500', placeholder: 'Ask a question…', 'aria-label': 'Your question' });
  const send = h('button', { class: 'chat-send', type: 'submit', 'aria-label': 'Send', title: 'Send' }, icon('<path d="M5 12h13M13 6l6 6-6 6"/>'));
  const form = h('form', { class: 'chat-form' }, input, send);
  const closeBtn = h('button', { class: 'chat-close', type: 'button', 'aria-label': 'Close', title: 'Close' }, icon('<path d="M6 6l12 12M18 6 6 18"/>'));
  const panel = h('section', { class: 'chat-panel', role: 'dialog', 'aria-label': 'Ask RL Reps', hidden: true },
    h('header', { class: 'chat-head' },
      h('div', {}, h('h2', {}, 'Ask RL Reps'), h('p', {}, 'Answers from the courses on this site')),
      h('button', { class: 'chat-clear linkish', type: 'button', onclick: () => { chat = []; save(); draw(); input.focus(); } }, 'New chat'),
      closeBtn),
    log,
    form,
    h('p', { class: 'chat-note' }, 'AI answers can be wrong. Don\'t share personal info.'));
  const fab = h('button', { class: 'chat-fab', type: 'button', 'aria-label': 'Ask a question', 'aria-expanded': 'false' }, icon(bubbleIcon), h('span', { class: 'chat-fab-label' }, 'Ask a question'));

  function save() {
    try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(chat.slice(-20))); } catch { /* storage full or blocked: keep it in memory */ }
  }

  // Bot text → lines, with [[course/unit]] refs as links to the lessons.
  function answerNode(text, lessons = []) {
    const byRef = Object.fromEntries(lessons.map((l) => [`${l.courseId}/${l.unitId}`, l]));
    const box = h('div', { class: 'chat-text' });
    for (const line of text.split('\n')) {
      const p = h('p', {});
      let last = 0;
      for (const m of line.matchAll(LESSON_REF)) {
        p.append(line.slice(last, m.index));
        const l = byRef[`${m[1]}/${m[2]}`];
        p.append(h('a', { href: `/course/${m[1]}/${m[2]}`, class: 'chat-lesson', onclick: () => { if (innerWidth < 600) toggle(false); } },
          l ? `${l.title}` : 'this lesson'));
        last = m.index + m[0].length;
      }
      p.append(line.slice(last));
      if (p.textContent.trim()) box.append(p);
    }
    return box;
  }

  function draw() {
    const items = [];
    if (!chat.length) {
      items.push(h('div', { class: 'chat-msg bot' }, h('div', { class: 'chat-text' },
        h('p', {}, 'Hi! I can help you figure out what to practice. Ask about any mechanic, drill or course.'))));
      items.push(h('div', { class: 'chat-suggestions' }, CHAT_SUGGESTIONS.map((s) =>
        h('button', { type: 'button', class: 'chat-chip', onclick: () => ask(s) }, s))));
    }
    for (const m of chat) {
      items.push(h('div', { class: `chat-msg ${m.role === 'user' ? 'me' : m.error ? 'bot error' : 'bot'}` },
        m.role === 'user' ? h('div', { class: 'chat-text' }, h('p', {}, m.content)) : answerNode(m.content, m.lessons)));
    }
    if (busy) items.push(h('div', { class: 'chat-msg bot' }, h('div', { class: 'chat-typing', 'aria-label': 'Thinking' }, h('span'), h('span'), h('span'))));
    fill(log, items);
    log.scrollTop = log.scrollHeight;
  }

  async function ask(question) {
    question = question.trim();
    if (!question || busy) return;
    const history = chat.filter((m) => !m.error).map(({ role, content }) => ({ role, content }));
    chat.push({ role: 'user', content: question });
    busy = true;
    send.disabled = true;
    input.value = '';
    fitInput();
    save();
    draw();
    try {
      const r = await api('/assistant/questions', { method: 'POST', body: { question, history } });
      chat.push({ role: 'assistant', content: r.answer, lessons: r.lessons });
    } catch (err) {
      chat.push({ role: 'assistant', content: err.message, error: true });
    } finally {
      busy = false;
      send.disabled = false;
      save();
      draw();
      input.focus();
    }
  }

  function fitInput() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  }

  function toggle(open = panel.hidden) {
    panel.hidden = !open;
    fab.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('chat-open', open);
    if (open) { draw(); input.focus(); } else fab.focus();
  }

  fab.addEventListener('click', () => toggle());
  closeBtn.addEventListener('click', () => toggle(false));
  form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
  input.addEventListener('input', fitInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); }
  });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
  document.body.append(panel, fab);
}

// ---------- ad spot (bottom left) ----------
// A placeholder ad that slides in after a short while. Closing it hides it for a day.
const AD_HIDDEN_KEY = 'rlreps_ad_hidden_until';
const AD_DELAY_MS = 20000;

// ---------- cookie banner ----------
// Google Analytics (through Tag Manager, see index.html) starts with consent mode set
// to "denied": no analytics cookies until the visitor picks "Accept". The choice is
// kept in localStorage; "Cookie settings" in the footer brings the banner back.
const COOKIE_KEY = 'rlreps_cookie_consent'; // 'granted' | 'denied' (same name as index.html)

function cookieChoice() {
  try { return localStorage.getItem(COOKIE_KEY); } catch { return null; }
}

function setCookieChoice(choice) {
  try { localStorage.setItem(COOKIE_KEY, choice); } catch { /* private mode: ask again next visit */ }
  if (typeof window.gtag === 'function') window.gtag('consent', 'update', { analytics_storage: choice });
  if (choice === 'denied') {
    // Clear Google Analytics cookies set before the visitor said no.
    const host = location.hostname;
    for (const name of document.cookie.split(';').map((c) => c.split('=')[0].trim())) {
      if (!/^_ga/.test(name)) continue;
      for (const domain of ['', `; domain=${host}`, `; domain=.${host.replace(/^www\./, '')}`]) {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domain}`;
      }
    }
  }
}

function showCookieBanner() {
  document.querySelector('.cookie-banner')?.remove();
  const close = (choice) => {
    setCookieChoice(choice);
    banner.classList.remove('shown');
    setTimeout(() => banner.remove(), 300);
    setupAd();
  };
  const banner = h('aside', { class: 'cookie-banner', role: 'region', 'aria-label': 'Cookie choice' },
    h('p', { class: 'cookie-title' }, 'Cookies'),
    h('p', { class: 'cookie-text' },
      'We’d like to use Google Analytics cookies to see which lessons people use, so we can make better ones. ',
      'No ads, nothing sold. Your sign-in cookie is always on, since the site needs it.'),
    h('div', { class: 'cookie-actions' },
      h('button', { class: 'btn ghost', type: 'button', onclick: () => close('denied') }, 'No thanks'),
      h('button', { class: 'btn', type: 'button', onclick: () => close('granted') }, 'Accept')));
  document.body.append(banner);
  requestAnimationFrame(() => requestAnimationFrame(() => banner.classList.add('shown')));
}

function setupCookieBanner() {
  document.getElementById('cookie-settings')?.addEventListener('click', showCookieBanner);
  if (cookieChoice() !== 'granted' && cookieChoice() !== 'denied') showCookieBanner();
}

let adStarted = false;
function setupAd() {
  if (adStarted || !cookieChoice()) return; // the ad card waits until the cookie banner is answered
  adStarted = true;
  if (Number(localStorage.getItem(AD_HIDDEN_KEY) || 0) > Date.now()) return;
  setTimeout(() => {
    const card = h('aside', { class: 'ad-card', 'aria-label': 'Advertisement' },
      h('span', { class: 'ad-label' }, 'Ad'),
      h('button', { class: 'ad-close', type: 'button', 'aria-label': 'Close ad', title: 'Close',
        onclick: () => {
          localStorage.setItem(AD_HIDDEN_KEY, String(Date.now() + 24 * 3600 * 1000));
          card.classList.remove('shown');
          setTimeout(() => card.remove(), 300);
        } }, '×'),
      h('a', { class: 'ad-link', href: '/advertise' },
        h('p', { class: 'ad-title' }, 'Put your ads here'),
        h('p', { class: 'ad-text' }, 'Reach Rocket League players who are putting in the reps.'),
        h('span', { class: 'ad-cta' }, 'Advertise with us →')));
    document.body.append(card);
    requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add('shown')));
  }, AD_DELAY_MS);
}

// Old #/ addresses (bookmarks, shared links) become the new ones.
if (location.hash.startsWith('#/')) history.replaceState(null, '', location.hash.slice(1) || '/');

// Links to pages of the site change the page here, without reloading.
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href]');
  if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
  if (/^\/(api|media)(\/|$)/.test(a.pathname) || /\.\w+$/.test(a.pathname)) return;
  e.preventDefault();
  if (editorDirty && !confirm('Leave without saving your course?')) return;
  editorDirty = false;
  navigate(a.pathname + a.search + a.hash);
});
window.addEventListener('popstate', route);
// API unreachable (no status): carry on signed out; route() keeps the ready-made page.
refreshMe().catch((err) => { if (err.status != null) throw err; }).then(route, errorView).then(() => liveCheck());
setupChat();
setupCookieBanner();
setupAd();

// ---------- live updates ----------
// While the tab is open, check GET /users/me/notifications every few seconds (it's
// small and cheap). When something changes: the header badges update, a pop-up shows
// new friend requests, and the Friends, Messages and profile pages redraw themselves.
// Hidden tabs stop checking and check again the moment they're shown.
const LIVE_EVERY = 4000;
let liveStamp = null;
let liveBusy = false;
const seenRequests = new Set(JSON.parse(sessionStorage.getItem('rlreps_seen_requests') || '[]'));
const navBadge = (n) => (n ? h('span', { class: 'nav-badge' }, n > 99 ? '99+' : String(n)) : null);

function setBadges(unreadMessages, friendRequests) {
  if (unreadMessages !== me.unreadMessages) {
    me.unreadMessages = unreadMessages;
    const link = nav.querySelector('.messages-link');
    if (link) fill(link, 'Messages', navBadge(unreadMessages));
  }
  if (friendRequests !== me.friendRequests) {
    me.friendRequests = friendRequests;
    const link = nav.querySelector('.friends-link');
    if (link) fill(link, 'Friends', navBadge(friendRequests));
    const icon = app.querySelector('.msg-home-actions a[href="/friends"]');
    if (icon) { icon.querySelector('.nav-badge')?.remove(); if (friendRequests) icon.append(navBadge(friendRequests)); }
  }
}

// Pop-ups in the bottom corner (new friend requests).
const toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
document.body.append(toasts);
function friendRequestToast(username) {
  const t = h('div', { class: 'toast', role: 'status' },
    avatar(username, 'small'),
    h('div', { class: 'toast-main' }, h('strong', {}, username), h('span', {}, ' sent you a friend request')),
    h('div', { class: 'toast-actions' },
      h('button', { type: 'button', class: 'btn small', onclick: async () => {
        try { await api(`/users/me/friends/${enc(username)}`, { method: 'PUT' }); fill(t.querySelector('.toast-main'), h('span', {}, 'You and ', h('strong', {}, username), ' are friends now 🎉')); t.querySelector('.toast-actions').remove(); liveCheck(true); setTimeout(() => t.remove(), 3500); } catch (err) { alert(err.message); }
      } }, 'Accept'),
      h('a', { class: 'btn small ghost', href: '/friends', onclick: () => t.remove() }, 'View')),
    h('button', { type: 'button', class: 'toast-x', 'aria-label': 'Close', onclick: () => t.remove() }, '×'));
  toasts.append(t);
  setTimeout(() => t.classList.add('in'), 10);
  setTimeout(() => t.remove(), 20000);
}

// Is the person typing or in the middle of something on this page? Then don't redraw it.
function busyOnPage() {
  const el = document.activeElement;
  if (el && el.matches('input, textarea, select') && el.value) return true;
  return [...app.querySelectorAll('input:not([type=checkbox]), textarea')].some((i) => i.value && i.type !== 'hidden' && !i.readOnly && i.defaultValue !== i.value)
    || Boolean(app.querySelector('.report-form, .chat-panel-sheet:not([hidden])'));
}

async function liveCheck(force = false) {
  if (!me.user || liveBusy || (document.hidden && !force)) return;
  liveBusy = true;
  try {
    const n = await api('/users/me/notifications');
    setBadges(n.unreadMessages, n.friendRequests);
    // Pop up requests we haven't shown yet (not on the first check after loading,
    // and not while you're already looking at the Friends page).
    for (const r of n.incoming) {
      if (seenRequests.has(r.username + r.at)) continue;
      seenRequests.add(r.username + r.at);
      if (liveStamp !== null && location.pathname !== '/friends') friendRequestToast(r.username);
    }
    sessionStorage.setItem('rlreps_seen_requests', JSON.stringify([...seenRequests].slice(-50)));
    const changed = liveStamp !== null && n.stamp !== liveStamp;
    liveStamp = n.stamp;
    if (!changed) return;
    // Redraw the pages that show friends or chats, keeping the scroll position.
    const page = location.pathname.split('/').filter(Boolean);
    const redraw = page[0] === 'friends' || (page[0] === 'messages' && !page[1]) || page[0] === 'u';
    if (redraw && !busyOnPage()) {
      const y = window.scrollY;
      await route();
      window.scrollTo(0, y);
    }
  } catch (err) {
    if (err.status === 401) me.user = null; // signed out elsewhere
  } finally {
    liveBusy = false;
  }
}
setInterval(liveCheck, LIVE_EVERY);
document.addEventListener('visibilitychange', () => { if (!document.hidden) liveCheck(); });
window.addEventListener('focus', () => liveCheck());
