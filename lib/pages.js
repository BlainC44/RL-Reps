// Ready-made pages for search engines and link previews.
//
// Every course and lesson has its own address (/course/<id>/<unit>). When a page is
// opened, the server (or Amplify, from the files scripts/build-amplify.js writes)
// sends public/index.html with that page's own <title>, description, canonical link
// and its text already inside <main>. The app (public/app.js) then takes over and
// draws the full interactive page.
//
// Also builds sitemap.xml, robots.txt and llms.txt.

const fs = require('node:fs');
const path = require('node:path');

const SITE_URL = (process.env.PUBLIC_URL || 'https://rlreps.net').replace(/\/$/, '');
const SITE_NAME = 'RL Reps';
const HOME_DESCRIPTION = 'Free, short Rocket League training courses: aerials, recoveries, shooting, defense and more. Run the drills, track your reps, and pick up where you left off tomorrow.';

// Pages that are only for people (forms), not for search results.
const APP_PAGES = {
  login: { title: 'Log in', noindex: true },
  register: { title: 'Sign up', noindex: true },
  account: { title: 'Account settings', noindex: true },
  'forgot-password': { title: 'Forgot password', noindex: true },
  'reset-password': { title: 'Choose a new password', noindex: true },
  create: { title: 'Make your own course', noindex: true },
  messages: { title: 'Messages', noindex: true },
  friends: { title: 'Friends', noindex: true },
  profile: { title: 'Your profile', noindex: true },
  replays: { title: 'Replay lab: Rocket League Replay Analysis', description: 'Upload a Rocket League replay from your Demos folder and break it down: a top-down view, a 3D view from any player’s camera, or your own footage of the game, with pause, slow motion, and drawings and notes pinned to each moment. Free.' },
  advertise: { title: 'Advertise on RL Reps', description: 'Put your brand in front of Rocket League players who practice. Ad spots on RL Reps, a free site of short training courses.' },
};

// The founder page's text, shared with the app (public/partials/founder.html).
const FOUNDER = {
  title: 'Blain College, Founder of RL Reps',
  description: 'Who makes RL Reps: Blain College, a Supersonic Legend Rocket League player and founder of the Car Soccar Association league, and why the courses are built around daily reps.',
};
// Read on each request (a small file), so edits show without a restart.
function founderBody() {
  try {
    return fs.readFileSync(path.join(__dirname, '..', 'public', 'partials', 'founder.html'), 'utf8').replace(/<!--[\s\S]*?-->\s*/g, '').trim();
  } catch {
    return '';
  }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const coursePath = (c) => `/course/${c.id}`;

// Page titles. Keep in step with courseTitle/lessonTitle in public/app.js.
const courseTitle = (c) => `Rocket League ${c.title}: Free Training Course`;
const lessonTitle = (c, u) => `${u.title} · Rocket League ${c.title}`;
const HERO = { src: '/img/hero.jpg', alt: 'Rocket League cars in the air over the field', width: 1600, height: 900 };

// Structured data (schema.org JSON-LD) for search engines. "<" is escaped so a
// title can never close the <script> tag.
const jsonLd = (data) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...data }).replace(/</g, '\\u003c')}</script>`;
const ORG = { '@type': 'Organization', name: SITE_NAME, url: `${SITE_URL}/` };
const crumbs = (items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, p], i) => ({ '@type': 'ListItem', position: i + 1, name, item: SITE_URL + p })),
});

function courseData(c) {
  const minutes = c.estimatedMinutes || c.units.reduce((n, u) => n + (u.minutes || 0), 0);
  return {
    '@type': 'Course',
    name: `Rocket League ${c.title}`,
    description: c.summary,
    url: SITE_URL + coursePath(c),
    provider: ORG,
    inLanguage: 'en',
    isAccessibleForFree: true,
    ...(c.level ? { educationalLevel: c.level } : {}),
    ...(c.cover ? { image: SITE_URL + c.cover.src } : {}),
    offers: { '@type': 'Offer', category: 'Free', price: 0, priceCurrency: 'USD' },
    hasCourseInstance: { '@type': 'CourseInstance', courseMode: 'Online', ...(minutes ? { courseWorkload: `PT${minutes}M` } : {}) },
    syllabusSections: c.units.map((u) => ({ '@type': 'Syllabus', name: u.title, ...(u.minutes ? { timeRequired: `PT${u.minutes}M` } : {}) })),
  };
}
const unitPath = (c, u) => `/course/${c.id}/${u.id}`;

// Plain text of the first paragraph, cut to a search-result-sized description.
function firstParagraph(html, max = 160) {
  const m = /<p>([\s\S]*?)<\/p>/.exec(html || '');
  if (!m) return '';
  const text = m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : text;
}

// Video players are swapped for plain links, so the ready-made page doesn't start
// loading YouTube before the app has drawn the real page.
const withoutPlayers = (html) => html.replace(/<div class="video"><iframe src="([^"]+)"[^>]*><\/iframe><\/div>/g, '<p><a href="$1" target="_blank" rel="noopener">Watch the video</a></p>');

function homeBody(courses) {
  const sections = [];
  for (const c of courses.list) {
    const name = c.section || 'Courses';
    let s = sections.find((x) => x.name === name);
    if (!s) sections.push((s = { name, courses: [] }));
    s.courses.push(c);
  }
  return `<section class="hero"><h1>Get your reps in.</h1><p class="lead">Short, structured Rocket League courses for deliberate practice. Pick a course, run the drills, and pick up where you left off tomorrow.</p></section>${
    sections.map((s) => `<h2 class="section-title">${esc(s.name)}</h2><div class="grid">${
      s.courses.map((c) => `<a class="card" href="${coursePath(c)}"><h3>${esc(c.title)}</h3><p class="muted">${esc(c.summary)}</p></a>`).join('')
    }</div>`).join('')}`;
}

// The training pack finder (/packs). The app adds search and filters; this ready-made
// version lists every pack with its code, grouped by what it trains, for search engines.
// Keep the title in step with PACKS_TITLE in public/app.js.
const PACKS = {
  title: 'Rocket League Training Pack Codes by Skill',
  description: 'Find free Rocket League custom training pack codes for the skill you want to practice: aerials, air dribbles, flip resets, shooting, saves and more. Copy the code and go.',
};
function packsBody(courses) {
  const groups = new Map(); // category label → [{ pack, course, unit }]
  const seen = new Set();
  for (const c of courses.list) {
    for (const u of c.units) {
      for (const p of u.packs || []) {
        if (seen.has(p.code)) continue;
        seen.add(p.code);
        if (!groups.has(c.categoryLabel)) groups.set(c.categoryLabel, []);
        groups.get(c.categoryLabel).push({ p, c, u });
      }
    }
  }
  return `<section class="maker-head"><h1>Training pack finder</h1><p class="lead">Rocket League custom training pack codes, sorted by what they train. In game: Training → Custom Training → Enter code.</p></section>${
    [...groups].map(([label, list]) => `<h2 class="section-title">${esc(label)}</h2><ul>${
      list.map(({ p, c, u }) => `<li><strong>${esc(p.name)}</strong>${p.creator ? ` by ${esc(p.creator)}` : ''}: <code>${esc(p.code)}</code>${p.why ? `. ${esc(p.why)}` : ''} (<a href="${unitPath(c, u)}">${esc(c.title)}: ${esc(u.title)}</a>)</li>`).join('')
    }</ul>`).join('')}`;
}

function courseBody(c) {
  return `<a href="/" class="back">← All courses</a>${
    c.cover ? `<img class="course-banner" src="${esc(c.cover.src)}" alt="${esc(c.cover.alt)}">` : ''
  }<section class="course-head"><h1>${esc(c.title)}</h1><p class="lead">${esc(c.summary)}</p>${
    c.description ? `<div class="prose">${c.description}</div>` : ''
  }<a class="btn big" href="${unitPath(c, c.units[0])}">Start course</a></section><h2 class="section-title">Lessons</h2><ol class="unit-grid">${
    c.units.map((u, i) => `<li><a class="unit-card" href="${unitPath(c, u)}"><div class="unit-card-top"><span class="unit-num">Lesson ${i + 1}</span></div><h3>${esc(u.title)}</h3><p>${esc(firstParagraph(u.html, 220))}</p></a></li>`).join('')
  }</ol>`;
}

function unitBody(c, u, index) {
  const prev = c.units[index - 1];
  const next = c.units[index + 1];
  return `<div class="player"><aside class="player-side"><a href="${coursePath(c)}" class="back">← ${esc(c.title)}</a><ol class="mini-units">${
    c.units.map((x) => `<li${x.id === u.id ? ' class="current"' : ''}><a href="${unitPath(c, x)}"><span class="check"></span>${esc(x.title)}</a></li>`).join('')
  }</ol></aside><article class="player-main"><p class="eyebrow">Unit ${index + 1} of ${c.units.length}</p><h1>${esc(u.title)}</h1><div class="prose">${withoutPlayers(u.html)}</div><div class="player-actions">${
    prev ? `<a class="btn ghost" href="${unitPath(c, prev)}">← Previous</a>` : '<span></span>'
  }${next ? `<a class="btn" href="${unitPath(c, next)}">Next →</a>` : '<a class="btn" href="/">Back to courses</a>'}</div></article></div>`;
}

// The page at an address: { status, title, description, path, image, noindex, body }.
// Unknown addresses get status 404 (the app still loads and shows its own message).
function pageFor(pathname, courses) {
  const parts = pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  if (!parts.length) {
    return {
      status: 200, title: `${SITE_NAME}: Free Rocket League Training Courses`, fullTitle: true, description: HOME_DESCRIPTION, path: '/', image: HERO, preload: HERO.src, body: homeBody(courses),
      data: [
        { '@type': 'WebSite', name: SITE_NAME, url: `${SITE_URL}/`, description: HOME_DESCRIPTION, publisher: ORG },
        { '@type': 'ItemList', itemListElement: courses.list.map((c, i) => ({ '@type': 'ListItem', position: i + 1, url: SITE_URL + coursePath(c) })) },
      ],
    };
  }
  if (parts.length === 1 && parts[0] === 'founder') {
    return {
      status: 200, title: FOUNDER.title, description: FOUNDER.description, path: '/founder', image: HERO, body: founderBody(),
      data: [{
        '@type': 'ProfilePage', name: FOUNDER.title, url: `${SITE_URL}/founder`,
        mainEntity: { '@type': 'Person', name: 'Blain College', jobTitle: 'Founder', worksFor: ORG, knowsAbout: 'Rocket League', alternateName: 'LikeWisse', sameAs: ['https://rocketleague.tracker.network/rocket-league/profile/steam/76561198985500492/overview'] },
      }],
    };
  }
  if (parts.length === 1 && parts[0] === 'packs') {
    return {
      status: 200, title: PACKS.title, description: PACKS.description, path: '/packs', image: HERO, body: packsBody(courses),
      data: [crumbs([['Courses', '/'], ['Training pack finder', '/packs']])],
    };
  }
  if (parts.length === 1 && APP_PAGES[parts[0]]) {
    const p = APP_PAGES[parts[0]];
    return { status: 200, title: p.title, description: p.description || HOME_DESCRIPTION, path: `/${parts[0]}`, image: HERO, noindex: p.noindex, body: '' };
  }
  // The course maker and member-made courses: private (shared by link), never indexed.
  // Chats and member profiles: private, never indexed.
  if ((parts[0] === 'messages' && (parts.length === 2 || (parts.length === 3 && parts[1] === 'g'))) || (parts[0] === 'u' && parts.length === 2)) {
    return { status: 200, title: parts[0] === 'u' ? 'Player profile' : 'Messages', description: HOME_DESCRIPTION, path: pathname, image: HERO, noindex: true, body: '' };
  }
  if (parts[0] === 'replays' && parts.length === 2) {
    return { status: 200, title: 'Replay', description: HOME_DESCRIPTION, path: pathname, image: HERO, noindex: true, body: '' };
  }
  if ((parts[0] === 'create' && parts.length === 2) || (parts[0] === 'made' && parts.length >= 2 && parts.length <= 3)) {
    return { status: 200, title: parts[0] === 'create' ? 'Edit your course' : 'Member-made course', description: HOME_DESCRIPTION, path: pathname, image: HERO, noindex: true, body: '' };
  }
  if (parts[0] === 'course' && parts.length <= 3) {
    const c = courses.byId[parts[1]];
    if (c && parts.length === 2) {
      return {
        status: 200, title: courseTitle(c), description: c.summary || firstParagraph(c.description), path: coursePath(c), image: c.cover || HERO, body: courseBody(c),
        data: [courseData(c), crumbs([['Courses', '/'], [c.title, coursePath(c)]])],
      };
    }
    const index = c ? c.units.findIndex((u) => u.id === parts[2]) : -1;
    if (index !== -1) {
      const u = c.units[index];
      const description = firstParagraph(u.html) || c.summary;
      return {
        status: 200, title: lessonTitle(c, u), description, path: unitPath(c, u), image: u.cover || c.cover || HERO, body: unitBody(c, u, index),
        data: [
          {
            '@type': 'LearningResource', name: u.title, description, url: SITE_URL + unitPath(c, u), inLanguage: 'en', isAccessibleForFree: true,
            learningResourceType: u.type === 'drill' ? 'Drill' : 'Lesson', ...(u.minutes ? { timeRequired: `PT${u.minutes}M` } : {}),
            isPartOf: { '@type': 'Course', name: `Rocket League ${c.title}`, url: SITE_URL + coursePath(c) }, provider: ORG,
          },
          crumbs([['Courses', '/'], [c.title, coursePath(c)], [u.title, unitPath(c, u)]]),
        ],
      };
    }
  }
  return { status: 404, title: 'Page not found', description: HOME_DESCRIPTION, path: pathname, noindex: true, body: '' };
}

// Fills public/index.html in with one page's details.
function renderPage(template, page) {
  const title = page.fullTitle ? page.title : `${page.title} | ${SITE_NAME}`;
  const url = SITE_URL + page.path;
  const head = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(page.description)}">`,
    page.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(url)}">`,
    '<meta property="og:site_name" content="RL Reps">',
    '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(page.description)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    page.image ? `<meta property="og:image" content="${esc(SITE_URL + page.image.src)}">` : '',
    page.image ? `<meta property="og:image:alt" content="${esc(page.image.alt || '')}">` : '',
    page.image ? '<meta name="twitter:card" content="summary_large_image">' : '',
    page.preload ? `<link rel="preload" as="image" href="${esc(page.preload)}" fetchpriority="high">` : '',
    ...(page.noindex ? [] : (page.data || []).map(jsonLd)),
  ].filter(Boolean).join('\n  ');
  return template
    .replace(/<title>[\s\S]*?<\/title>\s*<meta name="description"[^>]*>/, head)
    .replace(/<main id="app"([^>]*)><\/main>/, (_, attrs) => `<main id="app"${attrs}>${page.body}</main>`);
}

// Every address worth listing in search engines.
function sitePaths(courses) {
  const paths = ['/', '/packs', '/replays', '/founder', '/advertise'];
  for (const c of courses.list) {
    paths.push(coursePath(c));
    for (const u of c.units) paths.push(unitPath(c, u));
  }
  return paths;
}

function sitemapXml(courses) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
    sitePaths(courses).map((p) => `  <url><loc>${esc(SITE_URL + p)}</loc></url>`).join('\n')
  }\n</urlset>\n`;
}

// llms.txt (https://llmstxt.org): a plain Markdown map of the site for AI tools,
// with every course and lesson, its address and a one-line summary.
function llmsTxt(courses) {
  const line = (title, url, note) => `- [${title}](${url})${note ? `: ${note}` : ''}`;
  const out = [
    `# ${SITE_NAME}`,
    '',
    `> ${HOME_DESCRIPTION}`,
    '',
    'RL Reps is a free site of short Rocket League courses built for deliberate practice. Each course has a read-first lesson and drill lessons; each drill has a gameplay video, the controller inputs, step-by-step cues, common mistakes, the Free Play or Custom Training setup, real training pack codes where they exist, and what counts as a good rep. No account is needed to read the lessons.',
  ];
  for (const c of courses.list) {
    out.push('', `## ${c.title}${c.level ? ` (${c.level})` : ''}`, '');
    out.push(line(`Rocket League ${c.title} course`, SITE_URL + coursePath(c), c.summary || firstParagraph(c.description)));
    for (const u of c.units) out.push(line(u.title, SITE_URL + unitPath(c, u), firstParagraph(u.html)));
  }
  return `${out.join('\n')}\n`;
}

function robotsTxt() {
  return `User-agent: *\nDisallow: /api/\nDisallow: /made/\nDisallow: /replays/\nDisallow: /create\nDisallow: /messages\nDisallow: /friends\nDisallow: /profile\nDisallow: /u/\nAllow: /api/docs\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
}

module.exports = { courseTitle, lessonTitle, pageFor, renderPage, sitePaths, sitemapXml, robotsTxt, llmsTxt, SITE_URL };
