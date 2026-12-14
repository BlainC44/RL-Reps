// RL Reps front end — a tiny hash-routed single-page app, no framework.
// Routes:  /  ·  /login  ·  /register  ·  /course/:id  ·  /course/:id/:unitId
//          /account  ·  /forgot-password  ·  /reset-password?token=…  ·  /advertise  ·  /founder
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
    const { username, email, streak, resume } = await api('/users/me');
    me = { user: { username, email }, streak, resume };
  } catch (err) {
    if (err.status !== 401) throw err;
    me = { user: null }; // signed out
  }
  nav.replaceChildren(
    // filter(Boolean): replaceChildren() would render a null entry as the text "null"
    h('a', { class: 'nav-link', href: '/founder' }, 'Founder'),
    ...(me.user
      ? [
          me.streak && me.streak.days > 0
            ? h('span', { class: 'streak', title: 'Days in a row with at least one completed unit' }, `🔥 ${me.streak.days}-day streak`)
            : null,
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
      h('h3', { class: 'group-title' }, GROUPS[type].title),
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
    h('div', { class: 'pack-code' }, h('code', {}, p.code), h('button', { type: 'button', class: 'btn small copy-code', 'data-code': p.code, 'aria-label': `Copy code ${p.code}` }, 'Copy')),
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
      emailForm, passwordForm, forgotCard));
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

  // Drill rep counter (in-page only; completion is what gets saved).
  let reps = 0;
  const repCount = h('span', { class: 'rep-count' }, '0');
  const repBox = u.type === 'drill'
    ? h('div', { class: 'reps' },
        h('div', {},
          h('p', { class: 'eyebrow' }, 'Rep counter'),
          h('p', {}, repCount, u.reps ? h('span', { class: 'muted' }, ` / ${u.reps}`) : null)),
        h('div', { class: 'rep-buttons' },
          h('button', { class: 'btn ghost', onclick: () => { reps = Math.max(0, reps - 1); repCount.textContent = reps; } }, '−1'),
          h('button', { class: 'btn', onclick: () => {
            reps++;
            repCount.textContent = reps;
            if (u.reps && reps === u.reps) status.textContent = 'Target hit — mark it complete when you’re ready.';
          } }, '+1 rep')))
    : null;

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

// ---------- router ----------
const PAGE_TITLES = { login: 'Log in', register: 'Sign up', account: 'Account settings', 'forgot-password': 'Forgot password', 'reset-password': 'Choose a new password', advertise: 'Advertise on RL Reps', founder: 'Blain College, Founder of RL Reps', course: 'Course' };
// The first page comes ready-made from the server (lib/pages.js). If the API
// can't be reached at all on that first load, keep that page instead of an
// error: search engines obey robots.txt's "Disallow: /api/", so their API calls
// fail, and they would otherwise index "Something went wrong".
let firstLoad = true;
const keepReadyPage = (err) => err.status == null && app.childElementCount > 0;

async function route() {
  const first = firstLoad;
  firstLoad = false;
  const parts = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  document.body.classList.toggle('on-advertise', parts[0] === 'advertise');
  setPage(PAGE_TITLES[parts[0]] || null);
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

function setupAd() {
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
  navigate(a.pathname + a.search);
});
window.addEventListener('popstate', route);
// API unreachable (no status): carry on signed out; route() keeps the ready-made page.
refreshMe().catch((err) => { if (err.status != null) throw err; }).then(route, errorView);
setupChat();
setupAd();
