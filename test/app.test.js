// Run with: npm test   (uses Node's built-in test runner, no installs)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../server');
const { renderMarkdown } = require('../lib/markdown');
const { toEmbed } = require('../lib/markdown');

// RLREPS_TEST_STORE=dynamo (set by test/dynamo.test.js) runs every test against the
// DynamoDB store, talking to an in-memory fake DynamoDB instead of the JSON file.
async function startServer(opts = {}) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rlreps-')), 'db.json');
  let fake = null;
  if (process.env.RLREPS_TEST_STORE === 'dynamo' && !opts.store) {
    const { startFakeDynamo } = require('./fake-dynamo');
    const { DynamoStore } = require('../lib/dynamo-store');
    fake = await startFakeDynamo();
    opts = { ...opts, store: new DynamoStore({ table: 'rl-reps-test', endpoint: fake.endpoint, region: 'us-east-2', credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'test' } }) };
  }
  const { server } = createApp({ dataFile, mailer: { configured: false, async send() {} }, ...opts });
  if (fake) {
    const close = server.close.bind(server);
    server.close = (cb) => { fake.close(); return close(cb); };
  }
  return new Promise((resolve) => server.listen(0, () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

function client(base) {
  let cookie = '';
  const call = async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  call.cookie = () => cookie;
  return call;
}

test('markdown escapes HTML and renders basics', () => {
  const html = renderMarkdown('# Hi\n\n<script>alert(1)</script> **bold** [x](javascript:alert(1))\n\n- a\n- b');
  assert.match(html, /<h2>Hi<\/h2>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<ul><li>a<\/li><li>b<\/li><\/ul>/);
});

test('images and clips render as figures', () => {
  const html = renderMarkdown('![A <b>clip</b>](media/x-clip.svg)\n\n![Pic](media/y.png)\n\n![Vid](media/z.mp4)', {
    resolveMedia: (p) => `/media/c/${p}`,
  });
  assert.match(html, /<figure class="media clip"><img src="\/media\/c\/media\/x-clip.svg" alt="A &lt;b&gt;clip&lt;\/b&gt;"/);
  assert.match(html, /<figure class="media"><img src="\/media\/c\/media\/y.png"/);
  assert.match(html, /<video src="\/media\/c\/media\/z.mp4" autoplay muted loop/);
  assert.doesNotMatch(html, /<b>/);
});

test('every sample lesson has visuals and they all load', async () => {
  const { server, base } = await startServer();
  try {
    const call = client(base);
    const { body } = await call('GET', '/api/courses');
    for (const c of body.courses) {
      const course = (await call('GET', `/api/courses/${c.id}`)).body;
      for (const u of course.units) {
        const srcs = [...u.html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
        assert.ok(srcs.length > 0, `${c.id}/${u.id} has no pictures or clips`);
        if (u.type === 'drill') {
          assert.match(u.html, /youtube-nocookie\.com\/embed\//, `${c.id}/${u.id} has no real gameplay video`);
          assert.ok(srcs.some((src) => src.includes('-inputs-clip.svg')), `${c.id}/${u.id} has no stick/button clip`);
        }
        for (const src of srcs) {
          const res = await fetch(base + src);
          assert.equal(res.status, 200, src);
          assert.equal(res.headers.get('content-type'), 'image/svg+xml', src);
          await res.arrayBuffer();
        }
      }
    }
    // Media can't escape its course folder or serve non-media files.
    assert.equal((await fetch(`${base}/media/aerial-foundations/course.json`)).status, 404);
    assert.equal((await fetch(`${base}/media/aerial-foundations/..%2f..%2fserver.js`)).status, 404);
    assert.equal((await fetch(`${base}/media/nope/media/x.svg`)).status, 404);
  } finally {
    server.close();
  }
});

test('training pack blocks render copyable codes and reject typos', () => {
  const html = renderMarkdown(':::packs\n0A40-E21D-61C1-49C6 | Novice Aerials | WayProtein | Beginner | Start <here> | featured\n:::');
  assert.match(html, /<code>0A40-E21D-61C1-49C6<\/code><button type="button" class="btn small copy-code" data-code="0A40-E21D-61C1-49C6"/);
  assert.match(html, /Featured by Psyonix/);
  assert.match(html, /Start &lt;here&gt;/);
  assert.throws(() => renderMarkdown(':::packs\nABCD-1234 | Bad\n:::'), /Invalid training pack code/);
});

test('dropdown blocks open to show Markdown, packs included', () => {
  const packs = [];
  const html = renderMarkdown('Intro\n+++ Musty <flick> | Advanced\n1. **Tilt** back\n\n:::packs\n0A40-E21D-61C1-49C6 | Pack\n:::\n+++\nAfter', { onPack: (p) => packs.push(p) });
  assert.match(html, /<details class="dropdown"><summary><span class="dropdown-title">Musty &lt;flick&gt;<\/span><span class="tag subtle level-advanced">Advanced<\/span><\/summary>/);
  assert.match(html, /<div class="dropdown-body"><ol><li><strong>Tilt<\/strong> back<\/li><\/ol>/);
  assert.match(html, /data-code="0A40-E21D-61C1-49C6"[\s\S]*<\/details>\n<p>After<\/p>/);
  assert.equal(packs.length, 1);
  assert.doesNotMatch(renderMarkdown('+++ No level\nx\n+++'), /tag/);
  assert.throws(() => renderMarkdown('+++ Open\nnever closed'), /no closing \+\+\+/);
});

test('lesson links stay on the site and point at real lessons', () => {
  const html = renderMarkdown('See [Backboard Defense](/course/backboard-defense/why-the-backboard), [old form](#/course/demos), not [this](#/x" onclick="y).');
  assert.match(html, /<a href="\/course\/backboard-defense\/why-the-backboard">Backboard Defense<\/a>/);
  assert.match(html, /<a href="\/course\/demos">old form<\/a>/);
  assert.doesNotMatch(html, /onclick="/);
  const { loadCourses } = require('../lib/courses');
  const { byId } = loadCourses(path.join(__dirname, '..', 'courses'));
  for (const c of Object.values(byId)) {
    for (const u of c.units) {
      for (const [, cid, uid] of u.html.matchAll(/href="\/course\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?"/g)) {
        assert.ok(byId[cid], `${c.id}/${u.id} links to a missing course ${cid}`);
        if (uid) assert.ok(byId[cid].units.some((x) => x.id === uid), `${c.id}/${u.id} links to a missing lesson ${cid}/${uid}`);
      }
    }
  }
});

test('every drill has training packs or explains why not', async () => {
  const { loadCourses } = require('../lib/courses');
  const { list } = loadCourses(require('node:path').join(__dirname, '..', 'courses'));
  for (const c of list) {
    for (const u of c.units.filter((x) => x.type === 'drill')) {
      assert.match(u.html, /<h2>Training packs<\/h2>/, `${c.id}/${u.id} has no Training packs section`);
    }
  }
});

test('every course has a category with an icon, and the API returns it', async () => {
  const { loadCourses, CATEGORIES } = require('../lib/courses');
  const coursesDir = path.join(__dirname, '..', 'courses');
  const { list } = loadCourses(coursesDir);
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  for (const key of Object.keys(CATEGORIES)) {
    assert.match(appJs, new RegExp(`^\\s*'?${key}'?: '<`, 'm'), `no icon for category "${key}" in public/app.js`);
  }
  for (const c of list) assert.ok(CATEGORIES[c.category], `${c.id} has no category`);
  assert.equal(list.find((c) => c.id === 'backboard-defense').category, 'defense');

  // A course with an unknown category stops the server from starting.
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'rlreps-courses-'));
  fs.mkdirSync(path.join(bad, 'x'));
  fs.writeFileSync(path.join(bad, 'x', 'course.json'), JSON.stringify({ title: 'X', category: 'goalkeeping', units: [{ id: 'a', title: 'A' }] }));
  assert.throws(() => loadCourses(bad), /"category" must be one of/);

  const { server, base } = await startServer();
  try {
    const r = await (await fetch(`${base}/api/v1/courses/backboard-defense`)).json();
    assert.equal(r.category, 'defense');
    assert.equal(r.categoryLabel, 'Defense');
    const s = await (await fetch(`${base}/api/v1/search?q=rebound&type=lessons`)).json();
    assert.ok(s.lessons.items.some((l) => l.courseCategory === 'defense'));
  } finally {
    server.close();
  }
});

test('courses and lessons can have cover pictures', () => {
  const { loadCourses } = require('../lib/courses');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rlreps-courses-'));
  const folder = path.join(dir, 'demo');
  fs.mkdirSync(path.join(folder, 'media'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'media', 'cover.jpg'), 'jpg');
  fs.writeFileSync(path.join(folder, '01.md'), '# Goal\n\nHit it.\n');
  const write = (meta) => fs.writeFileSync(path.join(folder, 'course.json'), JSON.stringify({ title: 'Demo', category: 'aerial', units: [{ id: 'one', title: 'One', file: '01.md' }], ...meta }));

  write({ cover: 'media/cover.jpg', coverAlt: 'A car in the air', units: [{ id: 'one', title: 'One', file: '01.md', cover: 'media/cover.jpg', coverAlt: 'Kickoff' }] });
  const c = loadCourses(dir).list[0];
  assert.deepEqual(c.cover, { src: '/media/demo/media/cover.jpg', alt: 'A car in the air' });
  assert.deepEqual(c.units[0].cover, { src: '/media/demo/media/cover.jpg', alt: 'Kickoff' });

  write({});
  assert.equal(loadCourses(dir).list[0].cover, null);
  write({ cover: 'media/missing.jpg', coverAlt: 'x' });
  assert.throws(() => loadCourses(dir), /media file not found/);
  write({ cover: 'media/cover.jpg' });
  assert.throws(() => loadCourses(dir), /coverAlt/);
  write({ cover: '01.md', coverAlt: 'x' });
  assert.throws(() => loadCourses(dir), /\.jpg, \.png or \.webp/);
  write({ cover: '../../etc/passwd.jpg', coverAlt: 'x' });
  assert.throws(() => loadCourses(dir), /media file not found/);
});

test('video links become embeds', () => {
  assert.equal(toEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ').src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(toEmbed('https://vimeo.com/12345').src, 'https://player.vimeo.com/video/12345');
  assert.equal(toEmbed('https://example.com/clip.mp4').kind, 'file');
  assert.equal(toEmbed('not a url'), null);
  assert.equal(toEmbed('https://www.youtube.com/watch?v=KOMQSgjLJ7k&t=56').src, 'https://www.youtube-nocookie.com/embed/KOMQSgjLJ7k?start=56');
  assert.equal(toEmbed('https://youtu.be/dQw4w9WgXcQ?t=1m30s').src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90');
});

test('YouTube links on their own line become embedded players', () => {
  const html = renderMarkdown('![Real gameplay: half-flip](https://www.youtube.com/watch?v=XZIkmuheKe8)');
  assert.match(html, /<figure class="media embed"><div class="video"><iframe src="https:\/\/www.youtube-nocookie.com\/embed\/XZIkmuheKe8"/);
  assert.match(html, /Real gameplay · YouTube/);
});

test('full repetition loop: register → browse → complete → resume', async () => {
  const { server, base } = await startServer();
  const call = client(base);
  try {
    let r = await call('GET', '/api/me');
    assert.equal(r.body.user, null);

    r = await call('POST', '/api/register', { username: 'blain', password: 'password123' });
    assert.equal(r.status, 410, 'the old sign-up route is closed: it can\'t take an email');

    r = await call('POST', '/api/v1/users', { username: 'blain', password: 'password123', email: 'blain@example.com' });
    assert.equal(r.status, 201);

    r = await call('POST', '/api/v1/users', { username: 'BLAIN', password: 'password123', email: 'other@example.com' });
    assert.equal(r.status, 409, 'usernames are case-insensitive');

    r = await call('GET', '/api/courses');
    assert.ok(r.body.courses.length >= 1);
    const course = r.body.courses[0];
    assert.equal(course.completedCount, 0);

    r = await call('GET', `/api/courses/${course.id}`);
    const [u1, u2] = r.body.units;
    assert.ok(u1.html.length > 0);

    r = await call('POST', '/api/progress', { courseId: course.id, unitId: 'nope' });
    assert.equal(r.status, 404);

    r = await call('POST', '/api/progress', { courseId: course.id, unitId: u1.id, completed: true });
    assert.equal(r.body.completedCount, 1);
    assert.equal(r.body.streak.days, 1);
    assert.equal(r.body.streak.practicedToday, true);

    r = await call('GET', '/api/me');
    assert.equal(r.body.resume.courseId, course.id);
    assert.equal(r.body.resume.nextUnitId, u2.id, 'resume points at the next unfinished unit');

    // Log out and back in: progress persists.
    await call('POST', '/api/logout');
    r = await call('GET', '/api/me');
    assert.equal(r.body.user, null);
    r = await call('POST', '/api/progress', { courseId: course.id, unitId: u2.id });
    assert.equal(r.status, 401);

    r = await call('POST', '/api/login', { username: 'blain', password: 'wrong-password' });
    assert.equal(r.status, 401);
    r = await call('POST', '/api/login', { username: 'Blain', password: 'password123' });
    assert.equal(r.status, 200);
    r = await call('GET', `/api/courses/${course.id}`);
    assert.ok(r.body.units[0].completedAt);
    assert.equal(r.body.units[1].completedAt, null);

    // Undo completion.
    r = await call('POST', '/api/progress', { courseId: course.id, unitId: u1.id, completed: false });
    assert.equal(r.body.completedCount, 0);
  } finally {
    server.close();
  }
});

// The JSON-LD blocks of a page, by @type. Each must parse and name schema.org.
function ldOf(html) {
  const out = {};
  for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const data = JSON.parse(json);
    assert.equal(data['@context'], 'https://schema.org');
    out[data['@type']] = data;
  }
  return out;
}

test('every course and lesson has its own address, title and description', async () => {
  const { server, base } = await startServer();
  try {
    let res = await fetch(`${base}/course/flip-resets/get-the-reset`);
    assert.equal(res.status, 200);
    let html = await res.text();
    assert.match(html, /<title>Get the reset · Rocket League Flip Resets \| RL Reps<\/title>/);
    assert.match(html, /<link rel="canonical" href="https:\/\/rlreps\.net\/course\/flip-resets\/get-the-reset">/);
    assert.match(html, /<meta name="description" content="[^"]{20,}">/);
    assert.match(html, /<main id="app"[^>]*><div class="player">[\s\S]*<h1>Get the reset<\/h1>/);
    assert.doesNotMatch(html, /<iframe/); // players are added by the app, not the ready-made page
    const lesson = ldOf(html);
    assert.equal(lesson.LearningResource.isPartOf.url, 'https://rlreps.net/course/flip-resets');
    assert.equal(lesson.BreadcrumbList.itemListElement.length, 3);

    html = await (await fetch(`${base}/course/flip-resets`)).text();
    assert.match(html, /<title>Rocket League Flip Resets: Free Training Course \| RL Reps<\/title>/);
    assert.match(html, /href="\/course\/flip-resets\/get-the-reset"/);
    const course = ldOf(html);
    assert.equal(course.Course.name, 'Rocket League Flip Resets');
    assert.equal(course.Course.provider.name, 'RL Reps');
    assert.equal(course.Course.offers.price, 0);
    assert.match(course.Course.hasCourseInstance.courseWorkload, /^PT\d+M$/);
    assert.equal(course.Course.syllabusSections.length, 4);
    assert.deepEqual(course.BreadcrumbList.itemListElement.map((x) => x.item), ['https://rlreps.net/', 'https://rlreps.net/course/flip-resets']);

    html = await (await fetch(`${base}/`)).text();
    assert.match(html, /href="\/course\/aerial-foundations"/);
    const home = ldOf(html);
    assert.equal(home.WebSite.name, 'RL Reps');
    assert.ok(home.ItemList.itemListElement.length >= 14);
    assert.match(html, /<link rel="preload" as="image" href="\/img\/hero.jpg"/);
    assert.match(html, /<meta property="og:image" content="https:\/\/rlreps\.net\/img\/hero\.jpg">/);

    // The founder page: its text from public/partials/founder.html, a Person for search engines.
    html = await (await fetch(`${base}/founder`)).text();
    assert.match(html, /<title>Blain College, Founder of RL Reps \| RL Reps<\/title>/);
    assert.match(html, /<link rel="canonical" href="https:\/\/rlreps\.net\/founder">/);
    assert.match(html, /<article class="founder">[\s\S]*<h1>Blain College<\/h1>/);
    assert.doesNotMatch(html, /<!--[^>]*founder page/);
    assert.equal(ldOf(html).ProfilePage.mainEntity.name, 'Blain College');
    assert.match(html, /href="https:\/\/rocketleague\.tracker\.network\/rocket-league\/profile\/steam\/76561198985500492\/overview"/);
    assert.match(await (await fetch(`${base}/partials/founder.html`)).text(), /class="founder"/);

    html = await (await fetch(`${base}/login`)).text();
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(html, /application\/ld\+json/);

    res = await fetch(`${base}/course/nope`);
    assert.equal(res.status, 404);
    assert.match(await res.text(), /<script src="\/app.js">/); // the app still loads

    res = await fetch(`${base}/sitemap.xml`);
    const xml = await res.text();
    assert.match(xml, /<loc>https:\/\/rlreps\.net\/course\/flip-resets\/get-the-reset<\/loc>/);
    assert.doesNotMatch(xml, /login/);
    assert.match(xml, /<loc>https:\/\/rlreps\.net\/founder<\/loc>/);
    assert.match(await (await fetch(`${base}/robots.txt`)).text(), /Sitemap: https:\/\/rlreps\.net\/sitemap\.xml/);

    // llms.txt: every course and lesson with its address, for AI tools.
    const llms = await (await fetch(`${base}/llms.txt`)).text();
    assert.match(llms, /^# RL Reps\n/);
    assert.match(llms, /## Flip Resets/);
    assert.match(llms, /\]\(https:\/\/rlreps\.net\/course\/flip-resets\/get-the-reset\)/);
    assert.doesNotMatch(llms, /login|<\w/);

    res = await fetch(`${base}/missing.js`);
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test('static files are served and path traversal is blocked', async () => {
  const { server, base } = await startServer();
  try {
    let res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /RL Reps/);
    res = await fetch(`${base}/..%2fserver.js`);
    assert.notEqual((await res.text()).includes('createApp'), true);
  } finally {
    server.close();
  }
});

// ---------- REST API v1 ----------
function restClient(base) {
  let cookie = '';
  return async (method, p, body, headers = {}) => {
    const res = await fetch(`${base}/api/v1${p}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
}

test('REST v1: sign up → progress → sign out, with proper status codes', async () => {
  const { server, base } = await startServer();
  const api = restClient(base);
  try {
    let r = await api('GET', '/users/me');
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'unauthorized');

    r = await api('POST', '/users', { username: 'x', password: 'password123' });
    assert.equal(r.status, 422);
    assert.equal(r.body.error.code, 'invalid_input');

    r = await api('POST', '/users', { username: 'blain', password: 'password123', email: 'blain@example.com' });
    assert.equal(r.status, 201);
    assert.equal(r.headers.get('location'), '/api/v1/users/me');

    r = await api('POST', '/users', { username: 'Blain', password: 'password123' });
    assert.equal(r.status, 409);

    const { body: course } = await api('GET', '/courses/aerial-foundations');
    const [u1, u2] = course.units;
    const path = `/users/me/progress/${course.id}/${u1.id}`;

    r = await api('PUT', path);
    assert.equal(r.status, 201, 'first PUT creates the progress record');
    assert.equal(r.headers.get('location'), `/api/v1${path}`);
    const firstTime = r.body.completedAt;
    assert.equal(r.body.streak.days, 1);

    r = await api('PUT', path);
    assert.equal(r.status, 200, 'PUT again is idempotent');
    assert.equal(r.body.completedAt, firstTime, 'and keeps the first completion time');

    r = await api('GET', '/users/me');
    assert.equal(r.body.resume.nextUnitId, u2.id);

    r = await api('GET', '/users/me/progress');
    assert.deepEqual(r.body.courses.find((c) => c.courseId === course.id).completedUnits.map((u) => u.unitId), [u1.id]);

    r = await api('PUT', `/users/me/progress/${course.id}/nope`);
    assert.equal(r.status, 404);

    r = await api('DELETE', path);
    assert.equal(r.status, 204);
    assert.equal(r.body, null);
    r = await api('GET', path);
    assert.equal(r.status, 404);

    r = await api('DELETE', '/sessions/current');
    assert.equal(r.status, 204);
    r = await api('PUT', path);
    assert.equal(r.status, 401);

    r = await api('POST', '/sessions', { username: 'blain', password: 'wrong-password' });
    assert.equal(r.status, 401);
    r = await api('POST', '/sessions', { username: 'BLAIN', password: 'password123' });
    assert.equal(r.status, 201);
    assert.equal(r.body.username, 'blain');
  } finally {
    server.close();
  }
});

test('REST v1: courses, lessons, packs, caching and errors', async () => {
  const { server, base } = await startServer();
  const api = restClient(base);
  try {
    let r = await api('GET', '/courses');
    assert.equal(r.status, 200);
    const etag = r.headers.get('etag');
    assert.ok(etag);
    assert.equal(r.headers.get('cache-control'), 'private, no-cache');
    r = await api('GET', '/courses', undefined, { 'If-None-Match': etag });
    assert.equal(r.status, 304);

    r = await api('GET', '/courses/air-dribbling/units/carry-the-ball');
    assert.equal(r.status, 200);
    assert.equal(r.body.links.next, '/api/v1/courses/air-dribbling/units/wall-to-air');
    assert.ok(r.body.packs.length > 0);

    r = await api('GET', '/courses/nope');
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, 'not_found');

    r = await api('GET', '/packs');
    assert.ok(r.body.packs.length > 0);
    const codes = r.body.packs.map((p) => p.code);
    assert.equal(new Set(codes).size, codes.length, 'each pack listed once');
    r = await api('GET', `/packs/${codes[0].toLowerCase()}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.usedIn.length > 0);

    r = await api('PATCH', '/courses');
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'GET, HEAD');

    r = await api('POST', '/sessions', 'username=x', { 'Content-Type': 'application/x-www-form-urlencoded' });
    assert.equal(r.status, 415);

    r = await api('POST', '/sessions', '{oops');
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'bad_request');

    r = await api('GET', '/nope');
    assert.equal(r.status, 404);

    // The old unversioned API still answers, marked deprecated.
    const old = await fetch(`${base}/api/courses`);
    assert.equal(old.status, 200);
    assert.equal(old.headers.get('deprecation'), 'true');
  } finally {
    server.close();
  }
});

test('OpenAPI spec matches the v1 routes, and the docs page is served', async () => {
  const { spec } = require('../lib/openapi');
  const { server, base } = await startServer();
  try {
    // Pull the route list out of a live app.
    const { createApiV1 } = require('../lib/api-v1');
    const { loadCourses } = require('../lib/courses');
    const handle = createApiV1({ courses: loadCourses(path.join(__dirname, '..', 'courses')), store: {} });
    const fromCode = new Set();
    for (const r of handle.routes) {
      if (r.pattern === '/openapi.json') continue;
      for (const m of r.methods) fromCode.add(`${m} ${r.pattern.replace(/:(\w+)/g, '{$1}')}`);
    }
    const fromSpec = new Set();
    for (const [p, ops] of Object.entries(spec.paths)) {
      for (const m of Object.keys(ops)) if (m !== 'parameters') fromSpec.add(`${m.toUpperCase()} ${p}`);
    }
    assert.deepEqual([...fromSpec].sort(), [...fromCode].sort(), 'every route is documented, and every documented route exists');

    // Every $ref points at a real schema.
    for (const [, name] of JSON.stringify(spec).matchAll(/"#\/components\/schemas\/(\w+)"/g)) {
      assert.ok(spec.components.schemas[name], `missing schema ${name}`);
    }

    const res = await fetch(`${base}/api/v1/openapi.json`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).openapi, '3.0.3');

    const docs = await fetch(`${base}/api/docs`);
    assert.equal(docs.status, 200);
    assert.match(await docs.text(), /SwaggerUIBundle\(/);
  } finally {
    server.close();
  }
});

test('REST v1: browsers get a styled page, apps get JSON', async () => {
  const { server, base } = await startServer();
  try {
    const html = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
    let res = await fetch(`${base}/api/v1/courses`, { headers: html });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    const page = await res.text();
    assert.match(page, /<a class="j-str j-link" href="\/api\/v1\/courses\/aerial-foundations">/, 'links are clickable');
    assert.doesNotMatch(page, /<p>/, 'lesson HTML is shown as text, never rendered');

    res = await fetch(`${base}/api/v1/users/me`, { headers: html });
    assert.equal(res.status, 401, 'status codes are kept in the browser view');

    res = await fetch(`${base}/api/v1/courses?format=json`, { headers: html });
    assert.match(res.headers.get('content-type'), /application\/json/);

    res = await fetch(`${base}/api/v1/courses`);
    assert.match(res.headers.get('content-type'), /application\/json/, 'apps still get JSON');

    res = await fetch(`${base}/api/v1`);
    assert.equal((await res.json()).links.courses, '/api/v1/courses');
  } finally {
    server.close();
  }
});

test('search finds courses, lessons and packs, and forgives typos', async () => {
  const { server, base } = await startServer();
  const find = async (q) => (await fetch(`${base}/api/v1/search?q=${encodeURIComponent(q)}`)).json();
  try {
    const top = async (q) => (await find(q)).courses.items[0]?.id;
    assert.equal(await top('air dribbling'), 'air-dribbling');
    assert.equal(await top('air dribbel'), 'air-dribbling', 'small typo');
    assert.equal(await top('backbord'), 'backboard-defense', 'small typo');
    assert.equal(await top('far'), 'free-air-roll', 'course initials');
    assert.equal(await top('dar'), 'directional-air-roll', 'course initials');
    assert.equal(await top('powershot'), 'shooting-and-power-shooting', 'words typed together');
    assert.equal(await top('small pads'), 'small-pad-pathing');

    let r = await find('tornado');
    assert.ok(r.lessons.items.some((l) => l.unitId === 'tornado-spin'), 'finds lessons by their text');
    assert.ok(r.lessons.items[0].snippet.toLowerCase().includes('tornado'), 'snippet shows the match');

    r = await find('D74D-FB19');
    assert.equal(r.packs.items[0].code, 'D74D-FB19-06F3-CC67', 'finds packs by code');
    assert.ok(r.packs.items[0].usedIn[0].unitTitle);

    r = await find('wayprotein');
    assert.ok(r.packs.items.length > 0, 'finds packs by creator');

    r = await find('xyzzy plugh');
    assert.equal(r.total, 0);

    r = await find('');
    assert.equal(r.total, 0);

    const long = await fetch(`${base}/api/v1/search?q=${'a'.repeat(101)}`);
    assert.equal(long.status, 422);
  } finally {
    server.close();
  }
});

test('lists and search results are paged', async () => {
  const { server, base } = await startServer();
  const get = async (p) => {
    const res = await fetch(`${base}/api/v1${p}`);
    return { status: res.status, link: res.headers.get('link'), body: await res.json() };
  };
  try {
    const all = (await get('/courses?perPage=100')).body;
    const n = all.courses.length;
    assert.equal(all.pagination.total, n);

    let r = await get('/courses?perPage=2&page=2');
    assert.deepEqual(r.body.courses.map((c) => c.id), all.courses.slice(2, 4).map((c) => c.id));
    assert.equal(r.body.pagination.totalPages, Math.ceil(n / 2));
    assert.equal(r.body.pagination.links.prev, '/api/v1/courses?perPage=2&page=1');
    assert.equal(r.body.pagination.links.next, '/api/v1/courses?perPage=2&page=3');
    assert.match(r.link, /rel="next"/);

    r = await get(`/courses?perPage=2&page=${Math.ceil(n / 2)}`);
    assert.equal(r.body.pagination.links.next, null, 'last page has no next');

    r = await get('/courses?page=999');
    assert.equal(r.body.courses.length, 0, 'past the end is empty, not an error');

    for (const bad of ['/courses?page=0', '/courses?perPage=101', '/packs?page=abc', '/search?q=air&page=2', '/search?q=air&type=nope']) {
      assert.equal((await get(bad)).status, 422, bad);
    }

    r = await get('/packs?perPage=5');
    assert.equal(r.body.packs.length, 5);

    r = await get('/search?q=air&perPage=3');
    assert.ok(r.body.lessons.total > 3);
    assert.equal(r.body.lessons.items.length, 3);
    const page2 = await get('/search?q=air&type=lessons&page=2&perPage=3');
    assert.equal(page2.body.courses, undefined, 'type= returns only that group');
    assert.notDeepEqual(page2.body.lessons.items, r.body.lessons.items);
    assert.equal(page2.body.lessons.pagination.links.prev, '/api/v1/search?q=air&type=lessons&page=1&perPage=3');
  } finally {
    server.close();
  }
});

test('accounts: email, password change, and forgot-password reset links', async () => {
  const sent = [];
  const { server, base } = await startServer({ mailer: { configured: true, async send(m) { sent.push(m); } } });
  const api = restClient(base);
  const other = restClient(base);
  try {
    let r = await api('POST', '/users', { username: 'rick', password: 'password123' });
    assert.equal(r.status, 422, 'email is required to sign up');
    r = await api('POST', '/users', { username: 'rick', password: 'password123', email: 'not-an-email' });
    assert.equal(r.status, 422);
    r = await api('POST', '/users', { username: 'rick', password: 'password123', email: 'Rick@Example.com' });
    assert.equal(r.status, 201);
    r = await other('POST', '/users', { username: 'rick2', password: 'password123', email: 'rick@example.com' });
    assert.equal(r.status, 409, 'emails are unique, ignoring case');
    assert.equal(r.body.error.code, 'email_taken');

    assert.equal((await api('GET', '/users/me')).body.email, 'Rick@Example.com');

    // Changing email needs the current password.
    r = await api('PATCH', '/users/me', { email: 'rick@new.example', currentPassword: 'wrong-password' });
    assert.equal(r.status, 403);
    r = await api('PATCH', '/users/me', { email: 'rick@new.example', currentPassword: 'password123' });
    assert.equal(r.body.email, 'rick@new.example');

    // Changing password keeps this session and ends the others.
    await other('POST', '/sessions', { username: 'rick', password: 'password123' });
    assert.equal((await other('GET', '/users/me')).status, 200);
    r = await api('PUT', '/users/me/password', { currentPassword: 'password123', newPassword: 'short' });
    assert.equal(r.status, 422);
    r = await api('PUT', '/users/me/password', { currentPassword: 'password123', newPassword: 'second-pass' });
    assert.equal(r.status, 204);
    assert.equal((await api('GET', '/users/me')).status, 200, 'this device stays signed in');
    assert.equal((await other('GET', '/users/me')).status, 401, 'other devices are signed out');

    // Forgot password: same answer whether or not the account exists.
    r = await other('POST', '/password-resets', { account: 'nobody@example.com' });
    assert.equal(r.status, 202);
    assert.equal(sent.length, 0);
    r = await other('POST', '/password-resets', { account: 'RICK@new.example' });
    assert.equal(r.status, 202);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'rick@new.example');
    const token = sent[0].text.match(/reset-password\?token=([\w-]+)/)[1];

    r = await other('POST', '/password-resets/confirm', { token: 'made-up', password: 'third-pass' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'invalid_token');
    r = await other('POST', '/password-resets/confirm', { token, password: 'third-pass' });
    assert.equal(r.status, 200);
    assert.equal((await other('GET', '/users/me')).body.username, 'rick', 'signed in after resetting');
    assert.equal((await api('GET', '/users/me')).status, 401, 'old sessions end after a reset');
    r = await other('POST', '/password-resets/confirm', { token, password: 'fourth-pass' });
    assert.equal(r.status, 400, 'a link works only once');

    r = await api('POST', '/sessions', { username: 'rick', password: 'third-pass' });
    assert.equal(r.status, 201, 'the new password works');

    // Asking by username works too, and the limit is 3 emails per account per hour.
    for (let i = 0; i < 4; i++) await other('POST', '/password-resets', { account: 'rick' });
    assert.equal(sent.length, 3, 'at most 3 reset emails per account per hour');
  } finally {
    server.close();
  }
});

test('forgot password says so when email is not set up', async () => {
  const { server, base } = await startServer();
  try {
    const r = await restClient(base)('POST', '/password-resets', { account: 'anyone@example.com' });
    assert.equal(r.status, 503);
    assert.equal(r.body.error.code, 'email_unavailable');
  } finally {
    server.close();
  }
});

test('AWS request signing matches the AWS documentation example', () => {
  const { signRequest } = require('../lib/aws');
  // https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html (IAM ListUsers example)
  const h = signRequest({
    method: 'GET',
    url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    region: 'us-east-1',
    service: 'iam',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    date: new Date('2015-08-30T12:36:00Z'),
  });
  assert.match(h.Authorization, /Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7$/);
});

test('SES mailer signs and sends a SendEmail request', async () => {
  const { createMailer } = require('../lib/mailer');
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ MessageId: 'm-1' }) };
  };
  process.env.AWS_ACCESS_KEY_ID = 'AKIDEXAMPLE';
  process.env.AWS_SECRET_ACCESS_KEY = 'secret';
  try {
    const mailer = createMailer({ mode: 'ses', from: 'RL Reps <no-reply@example.com>', region: 'us-east-2', fetchImpl: fakeFetch });
    assert.equal(mailer.configured, true);
    assert.equal(await mailer.send({ to: 'rick@example.com', subject: 'Hi', text: 'Body' }), 'm-1');
    await mailer.send({ to: 'owner@example.com', replyTo: 'brand@example.com', subject: 'Ad', text: 'Body' });
    assert.deepEqual(JSON.parse(calls[1].opts.body).ReplyToAddresses, ['brand@example.com']);
    assert.equal(calls[0].url, 'https://email.us-east-2.amazonaws.com/v2/email/outbound-emails');
    assert.match(calls[0].opts.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-2\/ses\/aws4_request/);
    const body = JSON.parse(calls[0].opts.body);
    assert.deepEqual(body.Destination.ToAddresses, ['rick@example.com']);
    assert.equal(body.FromEmailAddress, 'RL Reps <no-reply@example.com>');
    assert.throws(() => createMailer({ mode: 'ses', from: '' }), /MAIL_FROM/);
  } finally {
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
  }
});

test('runs as an AWS Lambda function (Function URL events)', async () => {
  const { invoke } = require('../lib/lambda-adapter');
  const { startFakeDynamo } = require('./fake-dynamo');
  const { DynamoStore } = require('../lib/dynamo-store');
  const fake = await startFakeDynamo();
  try {
    const store = new DynamoStore({ table: 'rl-reps-lambda', endpoint: fake.endpoint, region: 'us-east-2', credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'test' } });
    const { handleRequest } = createApp({ store, mailer: { configured: false, async send() {} } });
    const event = (method, rawPath, { body, cookies, query = '', headers = {} } = {}) => ({
      version: '2.0',
      rawPath,
      rawQueryString: query,
      cookies,
      headers: { host: 'abc.lambda-url.us-east-2.on.aws', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      requestContext: { http: { method, sourceIp: '203.0.113.9' } },
      body: body ? Buffer.from(JSON.stringify(body)).toString('base64') : undefined,
      isBase64Encoded: Boolean(body),
    });

    let r = await invoke(handleRequest, event('GET', '/api/v1/courses', { query: 'perPage=2' }));
    assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).courses.length, 2);
    assert.match(r.headers.link, /rel="next"/);

    r = await invoke(handleRequest, event('POST', '/api/v1/users', { body: { username: 'lambdauser', password: 'password123', email: 'l@example.com' } }));
    assert.equal(r.statusCode, 201);
    assert.equal(r.cookies.length, 1, 'Set-Cookie comes back in the cookies array');
    const cookie = r.cookies[0].split(';')[0];

    r = await invoke(handleRequest, event('PUT', '/api/v1/users/me/progress/aerial-foundations/first-air-touch', { cookies: [cookie] }));
    assert.ok([201, 404].includes(r.statusCode), r.body);
    r = await invoke(handleRequest, event('GET', '/api/v1/users/me', { cookies: [cookie] }));
    assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).email, 'l@example.com');

    r = await invoke(handleRequest, event('GET', '/api/v1/courses', { headers: { accept: 'text/html' } }));
    assert.match(r.headers['content-type'], /text\/html/);
    assert.equal(r.isBase64Encoded, false);

    r = await invoke(handleRequest, event('GET', '/api/docs'));
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /SwaggerUIBundle/);

    r = await invoke(handleRequest, event('DELETE', '/api/v1/sessions/current', { cookies: [cookie] }));
    assert.equal(r.statusCode, 204);
    assert.match(r.cookies[0], /Max-Age=0/);
  } finally {
    fake.close();
  }
});

test('moves accounts from the JSON file into DynamoDB', async () => {
  const { startFakeDynamo } = require('./fake-dynamo');
  const { DynamoStore } = require('../lib/dynamo-store');
  const { Store } = require('../lib/store');
  const crypto = require('node:crypto');
  const fake = await startFakeDynamo();
  try {
    const file = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rlreps-')), 'db.json'));
    const salt = 'abcd';
    const hash = crypto.scryptSync('password123', salt, 64).toString('hex');
    file.createUser('OldTimer', { salt, hash }, 'old@example.com');
    file.createUser('NoEmail', { salt, hash }, null);
    file.setProgress('OldTimer', 'aerial-foundations', 'u1', true);
    file.createSession('live-token', 'OldTimer', 30);
    file.data.sessions['dead-token'] = { username: 'OldTimer', expires: Date.now() - 1000 };

    const db = new DynamoStore({ table: 'rl-reps-import', endpoint: fake.endpoint, region: 'us-east-2', credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'test' } });
    const counts = await db.importFrom(file.data);
    assert.deepEqual({ users: counts.users, sessions: counts.sessions, progress: counts.progress, skipped: counts.skipped }, { users: 2, sessions: 1, progress: 1, skipped: 1 });

    assert.equal((await db.getUser('oldtimer')).username, 'OldTimer');
    assert.equal((await db.userByEmail('OLD@example.com')).username, 'OldTimer');
    assert.equal((await db.getUser('noemail')).email, null);
    assert.equal(await db.userForSession('live-token'), 'OldTimer', 'people stay signed in');
    assert.equal(await db.userForSession('dead-token'), null);
    assert.ok((await db.allProgress('OldTimer'))['aerial-foundations'].u1);
    assert.equal((await db.streak('OldTimer')).days, 1);

    await db.importFrom(file.data); // running it twice is harmless
    assert.equal((await db.allProgress('OldTimer'))['aerial-foundations'].u1, file.data.progress.oldtimer['aerial-foundations'].u1);
  } finally {
    fake.close();
  }
});

test('question bot: answers with the model, links real lessons only, and limits use', async () => {
  const sent = [];
  let reply = () => ({
    text: 'Try [[aerial-foundations/fast-aerial]] then [[made-up/lesson]]. Pack E4AE-EDC9-E77E-9FC0, not 1111-2222-3333-4444.',
    refused: false,
    usage: { inputTokens: 20, cacheReadInputTokens: 25000, outputTokens: 40 },
  });
  const chat = { configured: true, async chat(req) { sent.push(req); return reply(); } };
  const { server, base } = await startServer({ chat });
  const ask = (body) => fetch(`${base}/api/v1/assistant/questions`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  try {
    let r = await ask({ question: '   ' });
    assert.equal(r.status, 422);

    r = await ask({ question: 'How do I aerial faster?', history: [{ role: 'assistant', content: 'Hi!' }, { role: 'user', content: 'hello' }, { role: 'assistant', content: 'Hey, ask away.' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.answer, 'Try [[aerial-foundations/fast-aerial]] then . Pack E4AE-EDC9-E77E-9FC0, not (code not on the site).');
    assert.deepEqual(r.body.lessons.map((l) => `${l.courseId}/${l.unitId}`), ['aerial-foundations/fast-aerial']);
    assert.equal(r.body.lessons[0].title, 'The fast aerial');
    assert.equal(r.body.remainingToday, 19);

    // What went to the model: the whole site, with the chat so far (starting with the visitor).
    const req = sent[0];
    assert.match(req.system, /\[\[backboard-defense\/backboard-rotation\]\]/);
    assert.match(req.system, /E4AE-EDC9-E77E-9FC0/);
    assert.deepEqual(req.messages.map((m) => m.role), ['user', 'assistant', 'user']);
    assert.equal(req.messages.at(-1).content, 'How do I aerial faster?');

    // Markdown the chat can't show is dropped; the rules are repeated after the course text.
    reply = () => ({ text: '## Tip\nUse **Fast Aerial Training** (code __F6D6-E749-4D17-484D__).', refused: false });
    r = await ask({ question: 'pack?' });
    assert.equal(r.body.answer, 'Tip\nUse Fast Aerial Training (code F6D6-E749-4D17-484D).');
    assert.match(req.system, /Remember: answer only questions about Rocket League[^]*\[\[course-id\/unit-id\]\][^]*$/);

    reply = () => ({ text: '', refused: true });
    r = await ask({ question: 'something off-topic' });
    assert.equal(r.status, 200);
    assert.match(r.body.answer, /can't help with that/);

    reply = () => { throw new Error('boom'); };
    r = await ask({ question: 'anything' });
    assert.equal(r.status, 502);

    reply = () => ({ text: 'ok', refused: false });
    for (let i = 0; i < 16; i++) assert.equal((await ask({ question: `q${i}` })).status, 200);
    r = await ask({ question: 'one too many' });
    assert.equal(r.status, 429);
    assert.equal(r.body.error.code, 'too_many_requests');
  } finally {
    server.close();
  }

  // Without credentials the bot says it's off.
  const off = await startServer({ chat: { configured: false } });
  try {
    const r = await fetch(`${off.base}/api/v1/assistant/questions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'hi' }) });
    assert.equal(r.status, 503);
  } finally {
    off.server.close();
  }
});

test('question bot model clients: Nova Micro on Bedrock by default, Claude by name', async () => {
  const { createChat } = require('../lib/assistant');
  const { createBedrock, BedrockError } = require('../lib/bedrock');

  // Bedrock: a signed Converse request to the US Nova Micro inference profile, with the site text cached.
  let seen;
  const bedrock = createBedrock({
    region: 'us-east-2',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', sessionToken: 'tok' },
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ output: { message: { role: 'assistant', content: [{ text: 'Hold jump, tilt back.' }] } }, stopReason: 'end_turn', usage: { inputTokens: 9 } }), { status: 200 });
    },
  });
  assert.equal(bedrock.configured, true);
  const nova = createChat('us.amazon.nova-micro-v1:0', { bedrock });
  let r = await nova.chat({ system: 'SITE TEXT', messages: [{ role: 'user', content: 'How do I fast aerial?' }] });
  assert.deepEqual(r, { text: 'Hold jump, tilt back.', refused: false, usage: { inputTokens: 9 } });
  assert.equal(seen.url, 'https://bedrock-runtime.us-east-2.amazonaws.com/model/us.amazon.nova-micro-v1:0/converse');
  assert.match(seen.init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-2\/bedrock\/aws4_request, /);
  assert.equal(seen.init.headers['x-amz-security-token'], 'tok');
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.system, [{ text: 'SITE TEXT' }, { cachePoint: { type: 'default' } }]);
  assert.deepEqual(body.messages, [{ role: 'user', content: [{ text: 'How do I fast aerial?' }] }]);
  assert.equal(body.modelId, undefined);

  const blocked = createChat('us.amazon.nova-micro-v1:0', { bedrock: { configured: true, converse: async () => ({ output: { message: { content: [] } }, stopReason: 'guardrail_intervened' }) } });
  assert.equal((await blocked.chat({ system: 's', messages: [] })).refused, true);

  const denied = createBedrock({
    credentials: { accessKeyId: 'a', secretAccessKey: 'b' },
    fetchImpl: async () => new Response(JSON.stringify({ message: 'not allowed' }), { status: 403, headers: { 'x-amzn-errortype': 'AccessDeniedException:http://internal.amazon.com/' } }),
  });
  await assert.rejects(denied.converse({ modelId: 'm' }), (err) => err instanceof BedrockError && err.status === 403 && err.type === 'AccessDeniedException');

  // Claude: cached system prompt, refusal fallbacks except on Haiku.
  const bodies = [];
  const claude = { configured: true, async messages(b) { bodies.push(b); return { stop_reason: 'refusal', content: [] }; } };
  r = await createChat('claude-opus-5-5', { claude }).chat({ system: 'SITE', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.refused, true);
  assert.deepEqual(bodies[0].system, [{ type: 'text', text: 'SITE', cache_control: { type: 'ephemeral' } }]);
  assert.equal(bodies[0].fallbacks, 'default');
  await createChat('claude-haiku-5-5', { claude }).chat({ system: 'SITE', messages: [] });
  assert.equal(bodies[1].fallbacks, undefined);
});

test('messages: requests, accept, packs, blocks, reports and profiles', async () => {
  const sent = [];
  const { server, base } = await startServer({ mailer: { configured: true, async send(m) { sent.push(m); } } });
  const ann = client(base);
  const bob = client(base);
  const cat = client(base);
  const anon = client(base);
  try {
    for (const [c, name] of [[ann, 'ann_dm'], [bob, 'bob_dm'], [cat, 'cat_dm']]) {
      assert.equal((await c('POST', '/api/v1/users', { username: name, password: 'longenough1', email: `${name}@example.com` })).status, 201);
    }
    assert.equal((await anon('GET', '/api/v1/users/me/conversations')).status, 401);

    // Public profile: no email.
    let r = await anon('GET', '/api/v1/users/BOB_DM');
    assert.equal(r.status, 200);
    assert.equal(r.body.username, 'bob_dm');
    assert.equal(r.body.email, undefined);
    assert.equal(r.body.discord, null);
    assert.equal((await anon('GET', '/api/v1/users/nobody_here')).status, 404);

    // A message request: one message, then wait.
    assert.equal((await ann('POST', '/api/v1/users/me/conversations', { to: 'ann_dm', text: 'me' })).status, 422);
    assert.equal((await ann('POST', '/api/v1/users/me/conversations', { to: 'bob_dm' })).status, 422, 'needs text or a pack');
    r = await ann('POST', '/api/v1/users/me/conversations', { to: 'Bob_DM', text: 'Want to run some packs?', pack: { code: '0a40-e21d-61c1-49c6' } });
    assert.equal(r.status, 201);
    assert.equal(r.body.conversation.status, 'request-sent');
    assert.equal(r.body.messages[0].pack.name, 'Novice Aerials', 'a site pack gets its name');
    assert.equal((await ann('POST', '/api/v1/users/me/conversations', { to: 'bob_dm', text: 'again' })).status, 409);
    assert.equal((await ann('POST', '/api/v1/users/me/conversations/bob_dm/messages', { text: 'hello??' })).status, 403, 'wait for accept');

    r = await bob('GET', '/api/v1/users/me');
    assert.equal(r.body.unreadMessages, 1);
    r = await bob('GET', '/api/v1/users/me/conversations');
    assert.equal(r.body.requests, 1);
    assert.equal(r.body.conversations[0].status, 'request-received');
    assert.equal(r.body.conversations[0].with, 'ann_dm');
    assert.equal((await bob('POST', '/api/v1/users/me/conversations/ann_dm/messages', { text: 'hi' })).status, 409, 'accept first');
    assert.equal((await ann('PATCH', '/api/v1/users/me/conversations/bob_dm', { status: 'accepted' })).status, 409, 'only the receiver accepts');
    assert.equal((await cat('GET', '/api/v1/users/me/conversations/ann_dm')).status, 404, 'others can\'t read it');

    r = await bob('PATCH', '/api/v1/users/me/conversations/ann_dm', { status: 'accepted' });
    assert.equal(r.body.conversation.status, 'accepted');
    r = await bob('POST', '/api/v1/users/me/conversations/ann_dm/messages', { text: '<b>sure</b>', pack: { code: 'ABCD-ABCD-ABCD-ABCD', name: 'My own pack' } });
    assert.equal(r.status, 201);
    assert.equal(r.body.pack.name, 'My own pack');
    assert.equal(r.body.pack.onSite, false);
    assert.equal((await bob('POST', '/api/v1/users/me/conversations/ann_dm/messages', { pack: { code: 'nope' } })).status, 422);

    r = await ann('GET', '/api/v1/users/me/conversations/bob_dm');
    assert.equal(r.body.messages.length, 2);
    assert.equal(r.body.messages[1].text, '<b>sure</b>', 'stored as plain text; the page shows it as text');
    assert.equal(r.body.with.username, 'bob_dm');
    assert.equal((await ann('GET', '/api/v1/users/me')).body.unreadMessages, 0, 'opening it marks it read');
    const after = r.body.messages[1].createdAt;
    await bob('POST', '/api/v1/users/me/conversations/ann_dm/messages', { text: 'new one' });
    r = await ann('GET', `/api/v1/users/me/conversations/bob_dm?after=${encodeURIComponent(after)}`);
    assert.deepEqual(r.body.messages.map((m) => m.text), ['new one']);
    assert.equal((await ann('DELETE', '/api/v1/users/me/conversations/bob_dm')).status, 409, 'accepted chats are blocked, not deleted');

    // Declining a request removes it.
    await cat('POST', '/api/v1/users/me/conversations', { to: 'ann_dm', text: 'hey' });
    assert.equal((await ann('DELETE', '/api/v1/users/me/conversations/cat_dm')).status, 204);
    assert.equal((await cat('GET', '/api/v1/users/me/conversations')).body.conversations.length, 0);

    // Blocking stops messages both ways.
    assert.equal((await ann('PUT', '/api/v1/users/me/blocks/cat_dm')).status, 204);
    assert.equal((await cat('POST', '/api/v1/users/me/conversations', { to: 'ann_dm', text: 'hey again' })).status, 403);
    assert.equal((await ann('POST', '/api/v1/users/me/conversations', { to: 'cat_dm', text: 'hi' })).status, 403);
    assert.deepEqual((await ann('GET', '/api/v1/users/me/blocks')).body.blocked.map((b) => b.username), ['cat_dm']);
    assert.equal((await ann('GET', '/api/v1/users/cat_dm')).body.youBlocked, true);
    assert.equal((await ann('DELETE', '/api/v1/users/me/blocks/cat_dm')).status, 204);
    assert.equal((await cat('POST', '/api/v1/users/me/conversations', { to: 'ann_dm', text: 'hey again' })).status, 201);

    // Reports go to the owner, with the chat if asked.
    process.env.REPORTS_INBOX = 'owner@example.com';
    assert.equal((await ann('POST', '/api/v1/reports', { username: 'bob_dm', reason: 'nope' })).status, 422);
    r = await ann('POST', '/api/v1/reports', { username: 'bob_dm', reason: 'spam', details: 'test', includeMessages: true });
    assert.equal(r.status, 202);
    assert.equal(sent.at(-1).to, 'owner@example.com');
    assert.match(sent.at(-1).subject, /ann_dm reported bob_dm \(Spam\)/);
    assert.match(sent.at(-1).text, /bob_dm: new one/);
    delete process.env.REPORTS_INBOX;

    // Discord isn't set up in tests: connecting says so.
    assert.equal((await ann('GET', '/api/v1/users/me')).body.discordAvailable, false);
    const res = await fetch(`${base}/api/v1/discord/connect`, { redirect: 'manual' });
    assert.equal(res.status, 302, 'signed out: off to log in');
    assert.equal(res.headers.get('location'), '/login');

    // Pages load (and stay out of search engines).
    for (const p of ['/messages', '/messages/bob_dm', '/u/bob_dm']) {
      const page = await fetch(base + p);
      assert.equal(page.status, 200, p);
      assert.match(await page.text(), /<meta name="robots" content="noindex">/, p);
    }
  } finally {
    server.close();
  }
});

test('friends: requests, search by username or Discord, friends chat straight away, group chats', async () => {
  const discordFetch = async (url) => (url.endsWith('/token') ? Response.json({ access_token: 't' }) : Response.json({ id: '42', username: 'DeeOnDiscord', global_name: 'Dee' }));
  const { server, base } = await startServer({ discord: { clientId: 'c', clientSecret: 's', redirectUri: 'https://x.test/cb', fetch: discordFetch } });
  const [amy, ben, cal, dee, eve] = [client(base), client(base), client(base), client(base), client(base)];
  try {
    for (const [c, name] of [[amy, 'amy_fr'], [ben, 'ben_fr'], [cal, 'cal_fr'], [dee, 'dee_fr'], [eve, 'eve_fr']]) {
      assert.equal((await c('POST', '/api/v1/users', { username: name, password: 'longenough1', email: `${name}@example.com` })).status, 201);
    }
    // Search: signed in, exact username (any case), or Discord username.
    assert.equal((await client(base)('GET', '/api/v1/players?q=ben_fr')).status, 401);
    let r = await amy('GET', '/api/v1/players?q=BEN_FR');
    assert.deepEqual(r.body.players.map((p) => [p.username, p.friendship]), [['ben_fr', null]]);
    assert.equal((await amy('GET', '/api/v1/players?q=ben')).body.players.length, 0, 'exact names only');
    assert.equal((await amy('GET', '/api/v1/players?q=x')).status, 422);
    // dee connects Discord, then can be found by that name.
    const res = await fetch(`${base}/api/v1/discord/connect`, { redirect: 'manual', headers: { Cookie: dee.cookie() } });
    const state = new URL(res.headers.get('location')).searchParams.get('state');
    await fetch(`${base}/api/v1/discord/callback?code=c&state=${state}`, { redirect: 'manual', headers: { Cookie: `${dee.cookie()}; ${res.headers.get('set-cookie').split(';')[0]}` } });
    r = await amy('GET', '/api/v1/players?q=@deeondiscord');
    assert.deepEqual(r.body.players.map((p) => [p.username, p.matchedBy]), [['dee_fr', 'discord']]);

    // Friend request → accept (by sending one back, or PUT from the other side).
    const before = (await ben('GET', '/api/v1/users/me/notifications')).body;
    assert.equal(before.friendRequests, 0);
    r = await amy('PUT', '/api/v1/users/me/friends/ben_fr');
    const after = (await ben('GET', '/api/v1/users/me/notifications')).body;
    assert.equal(after.friendRequests, 1, 'seen on the next check, no reload');
    assert.equal(after.incoming[0].username, 'amy_fr');
    assert.notEqual(after.stamp, before.stamp, 'the stamp changes so pages redraw');
    assert.equal((await client(base)('GET', '/api/v1/users/me/notifications')).status, 401);
    assert.equal(r.status, 201);
    assert.equal(r.body.friendship, 'request-sent');
    assert.equal((await ben('GET', '/api/v1/users/me')).body.friendRequests, 1);
    r = await ben('GET', '/api/v1/users/me/friends');
    assert.deepEqual(r.body.incoming.map((f) => f.username), ['amy_fr']);
    assert.equal((await ben('GET', '/api/v1/users/amy_fr')).body.friendship, 'request-received');
    r = await ben('PUT', '/api/v1/users/me/friends/amy_fr');
    assert.equal(r.body.friendship, 'friends');
    const amyStamp = (await amy('GET', '/api/v1/users/me/notifications')).body.stamp;
    assert.notEqual(amyStamp, after.stamp);
    assert.equal((await amy('GET', '/api/v1/users/me/notifications')).body.stamp, amyStamp, 'steady when nothing changes');
    assert.deepEqual((await amy('GET', '/api/v1/users/me/friends')).body.friends.map((f) => f.username), ['ben_fr']);

    // Friends' first message is a chat, not a request.
    r = await amy('POST', '/api/v1/users/me/conversations', { to: 'ben_fr', text: 'gg' });
    assert.equal(r.body.conversation.status, 'accepted');
    assert.equal((await ben('POST', '/api/v1/users/me/conversations/amy_fr/messages', { text: 'gg wp' })).status, 201);
    // A waiting message request opens once they become friends.
    await cal('POST', '/api/v1/users/me/conversations', { to: 'amy_fr', text: 'hi' });
    await cal('PUT', '/api/v1/users/me/friends/amy_fr');
    await amy('PUT', '/api/v1/users/me/friends/cal_fr');
    assert.equal((await cal('GET', '/api/v1/users/me/conversations/amy_fr')).body.conversation.status, 'accepted');

    // Groups: friends only, 2+ others.
    assert.equal((await amy('POST', '/api/v1/users/me/groups', { members: ['ben_fr'] })).status, 422, 'needs 2 friends');
    assert.equal((await amy('POST', '/api/v1/users/me/groups', { members: ['ben_fr', 'eve_fr'] })).status, 422, 'eve is not a friend');
    r = await amy('POST', '/api/v1/users/me/groups', { name: 'Ranked trio', members: ['ben_fr', 'cal_fr'], text: 'Scrims at 8?', pack: { code: 'BFAA-45A5-7A56-73CC' } });
    assert.equal(r.status, 201);
    const gid = r.body.conversation.id;
    assert.deepEqual(r.body.conversation.members, ['amy_fr', 'ben_fr', 'cal_fr']);
    r = await ben('GET', '/api/v1/users/me/conversations');
    const g = r.body.conversations.find((c) => c.kind === 'group');
    assert.equal(g.name, 'Ranked trio');
    assert.equal(g.unread, 2, 'the start note and the first message');
    assert.equal((await ben('POST', `/api/v1/users/me/groups/${gid}/messages`, { text: 'in' })).status, 201);
    r = await cal('GET', `/api/v1/users/me/groups/${gid}`);
    assert.deepEqual(r.body.messages.map((m) => m.system ? `* ${m.text}` : `${m.from}: ${m.text}`), ['* amy_fr started the group', 'amy_fr: Scrims at 8?', 'ben_fr: in']);
    // Each message is strictly later than the one before (the note and first message are
    // made in the same instant; DynamoDB orders by time, and ?after= relies on it).
    const stamps = r.body.messages.map((m) => m.createdAt);
    stamps.slice(1).forEach((s2, i) => assert.ok(s2 > stamps[i], `message ${i + 1} is after message ${i}`));
    assert.deepEqual((await cal('GET', `/api/v1/users/me/groups/${gid}?after=${encodeURIComponent(stamps[0])}`)).body.messages.map((m) => m.text), ['Scrims at 8?', 'in'], 'nothing missed after the note');
    assert.equal(r.body.members.length, 3);
    assert.equal((await eve('GET', `/api/v1/users/me/groups/${gid}`)).status, 404, 'not a member');
    assert.equal((await eve('POST', `/api/v1/users/me/groups/${gid}/messages`, { text: 'x' })).status, 404);
    r = await cal('PATCH', `/api/v1/users/me/groups/${gid}`, { name: 'Trio 🚀' });
    assert.equal(r.body.conversation.name, 'Trio 🚀');
    assert.equal((await cal('PATCH', `/api/v1/users/me/groups/${gid}`, { remove: ['ben_fr'] })).status, 403, 'only the creator removes');
    // Blocked players' messages are hidden for you.
    await cal('PUT', '/api/v1/users/me/blocks/ben_fr');
    r = await cal('GET', `/api/v1/users/me/groups/${gid}`);
    assert.equal(r.body.messages.find((m) => m.from === 'ben_fr').hidden, true);
    assert.equal(r.body.messages.find((m) => m.from === 'ben_fr').text, '');
    // Leaving.
    assert.equal((await ben('DELETE', `/api/v1/users/me/groups/${gid}`)).status, 204);
    assert.equal((await ben('GET', '/api/v1/users/me/conversations')).body.conversations.some((c) => c.kind === 'group'), false);
    r = await amy('GET', `/api/v1/users/me/groups/${gid}`);
    assert.equal(r.body.messages.at(-1).text, 'ben_fr left the group');
    assert.deepEqual(r.body.conversation.members, ['amy_fr', 'cal_fr']);

    // Unfriend; blocking ends a friendship.
    assert.equal((await amy('DELETE', '/api/v1/users/me/friends/ben_fr')).status, 204);
    assert.equal((await ben('GET', '/api/v1/users/me/friends')).body.friends.length, 0);
    assert.equal((await amy('GET', '/api/v1/users/me/friends')).body.suggestions.some((x) => x.username === 'ben_fr'), true, 'chatted, not friends: suggested');
    await dee('PUT', '/api/v1/users/me/friends/eve_fr');
    await eve('PUT', '/api/v1/users/me/blocks/dee_fr');
    assert.equal((await dee('GET', '/api/v1/users/me/friends')).body.outgoing.length, 0);
    assert.equal((await dee('PUT', '/api/v1/users/me/friends/eve_fr')).status, 403);
    assert.equal((await dee('GET', '/api/v1/players?q=eve_fr')).body.players.length, 0, 'hidden from people they blocked');

    for (const p of ['/friends', '/messages/g/abcdefghijkl']) {
      const page = await fetch(base + p);
      assert.equal(page.status, 200, p);
      assert.match(await page.text(), /noindex/, p);
    }
  } finally {
    server.close();
  }
});

test('Discord: connect by signing in with Discord; state is checked; one account each', async () => {
  const calls = [];
  const fakeDiscord = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.endsWith('/oauth2/token')) {
      const body = new URLSearchParams(opts.body);
      if (body.get('code') !== 'good-code') return new Response('{}', { status: 400 });
      return Response.json({ access_token: 'tok', token_type: 'Bearer' });
    }
    if (url.endsWith('/users/@me')) return Response.json({ id: '80351110224678912', username: 'nelly', global_name: 'Nelly' });
    return new Response('', { status: 404 });
  };
  const discord = { clientId: 'cid', clientSecret: 'shh', redirectUri: 'https://rlreps.test/api/v1/discord/callback', fetch: fakeDiscord };
  const { server, base } = await startServer({ discord });
  const signUp = async (name) => {
    const res = await fetch(`${base}/api/v1/users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: name, password: 'longenough1', email: `${name}@example.com` }) });
    return res.headers.get('set-cookie').split(';')[0];
  };
  const go = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: { Cookie: cookie } });
  try {
    const sess = await signUp('discord_one');
    let res = await go('/api/v1/discord/connect', sess);
    assert.equal(res.status, 302);
    const to = new URL(res.headers.get('location'));
    assert.equal(to.origin + to.pathname, 'https://discord.com/oauth2/authorize');
    assert.equal(to.searchParams.get('scope'), 'identify');
    assert.equal(to.searchParams.get('redirect_uri'), discord.redirectUri);
    const state = to.searchParams.get('state');
    const stateCookie = res.headers.get('set-cookie').split(';')[0];
    assert.match(res.headers.get('set-cookie'), /HttpOnly/);

    // A wrong state (someone else's link) is refused.
    res = await go(`/api/v1/discord/callback?code=good-code&state=forged`, `${sess}; ${stateCookie}`);
    assert.equal(res.headers.get('location'), '/account?discord=error');
    res = await go(`/api/v1/discord/callback?error=access_denied&state=${state}`, `${sess}; ${stateCookie}`);
    assert.equal(res.headers.get('location'), '/account?discord=cancelled');
    res = await go(`/api/v1/discord/callback?code=good-code&state=${state}`, `${sess}; ${stateCookie}`);
    assert.equal(res.headers.get('location'), '/account?discord=linked');
    assert.equal(new URLSearchParams(calls.find((c) => c.url.endsWith('/token')).opts.body).get('client_secret'), 'shh');

    let me = await (await go('/api/v1/users/me', sess)).json();
    assert.deepEqual(me.discord, { username: 'nelly', globalName: 'Nelly', verified: true });
    assert.equal(me.discordAvailable, true);
    const profile = await (await fetch(`${base}/api/v1/users/discord_one`)).json();
    assert.equal(profile.discord.username, 'nelly');
    assert.equal(JSON.stringify(profile).includes('80351110224678912'), false, 'the Discord id stays private');

    // The same Discord account can't go on a second RL Reps account.
    const sess2 = await signUp('discord_two');
    res = await go('/api/v1/discord/connect', sess2);
    const state2 = new URL(res.headers.get('location')).searchParams.get('state');
    res = await go(`/api/v1/discord/callback?code=good-code&state=${state2}`, `${sess2}; ${res.headers.get('set-cookie').split(';')[0]}`);
    assert.equal(res.headers.get('location'), '/account?discord=taken');

    // Disconnect frees it.
    assert.equal((await fetch(`${base}/api/v1/users/me/discord`, { method: 'DELETE', headers: { Cookie: sess } })).status, 204);
    me = await (await go('/api/v1/users/me', sess)).json();
    assert.equal(me.discord, null);
  } finally {
    server.close();
  }
});

test('pack finder: search packs by what they train, with filters', async () => {
  const { server, base } = await startServer();
  const get = async (p) => { const r = await fetch(`${base}/api/v1${p}`); return { status: r.status, body: await r.json() }; };
  try {
    const all = (await get('/packs?perPage=100')).body;
    assert.ok(all.pagination.total >= 50);
    for (const p of all.packs) {
      assert.ok(p.categories.length > 0, `${p.code} has a category`);
      assert.ok(p.usedIn.every((u) => u.courseTitle && u.unitTitle && u.category), `${p.code} lessons have titles`);
      assert.ok(p.tier === null || ['beginner', 'intermediate', 'advanced', 'expert'].includes(p.tier));
    }

    // Skill words find packs whose names don't contain them, through the lessons that use them.
    let r = await get('/packs?q=saves');
    assert.ok(r.body.packs.length > 0);
    assert.ok(r.body.packs.every((p) => p.categories.includes('defense')), 'saves → defense packs');
    r = await get('/packs?q=flip+reset');
    assert.ok(r.body.packs.some((p) => /reset/i.test(p.name)));
    assert.match(r.body.packs[0].name, /reset/i, 'best match first');
    for (const pick of ['aerials', 'fast aerials', 'air dribbles', 'flip resets', 'shooting', 'power shots', 'saves', 'backboard', 'dribbles', 'flicks', 'double taps', 'redirects', 'half flips', 'wall clears']) {
      assert.ok((await get(`/packs?q=${encodeURIComponent(pick)}`)).body.pagination.total > 0, `quick pick "${pick}" finds packs`);
    }

    r = await get('/packs?category=defense&perPage=100');
    assert.ok(r.body.packs.length > 0 && r.body.packs.every((p) => p.categories.includes('defense')));
    r = await get('/packs?tier=beginner&perPage=100');
    assert.ok(r.body.packs.length > 0 && r.body.packs.every((p) => p.tier === 'beginner'));
    r = await get('/packs?featured=true&q=aerial&perPage=100');
    assert.ok(r.body.packs.length > 0 && r.body.packs.every((p) => p.featured));
    assert.equal((await get('/packs?q=zzzzqqq')).body.pagination.total, 0);
    for (const bad of ['/packs?category=nope', '/packs?tier=pro', '/packs?featured=yes']) assert.equal((await get(bad)).status, 422, bad);

    // Its own indexable page, listing every code for search engines.
    const res = await fetch(`${base}/packs`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<title>Rocket League Training Pack Codes by Skill \| RL Reps<\/title>/);
    assert.doesNotMatch(html, /noindex/);
    for (const p of all.packs) assert.ok(html.includes(p.code), `${p.code} is on the ready-made page`);
    assert.match(await (await fetch(`${base}/sitemap.xml`)).text(), /<loc>https:\/\/rlreps\.net\/packs<\/loc>/);
  } finally {
    server.close();
  }
});

test('make a course: guide templates, private courses shared by link, maker-only edits', async () => {
  const { server, base } = await startServer();
  try {
    const maker = client(base);
    const other = client(base);
    const anon = client(base);

    // The guide's starting points are public.
    let r = await anon('GET', '/api/v1/course-templates');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.templates.map((t) => t.id), ['mechanic', 'playlist', 'routine']);
    for (const t of r.body.templates) assert.ok(t.questions.some((q) => q.type === 'choice' && q.options.length > 1));

    // Making one needs an account.
    r = await anon('POST', '/api/v1/users/me/courses', { template: 'mechanic', answers: { name: 'Ceiling shots' } });
    assert.equal(r.status, 401);
    assert.equal((await maker('POST', '/api/v1/users', { username: 'maker1', password: 'longenough1', email: 'maker1@example.com' })).status, 201);
    assert.equal((await other('POST', '/api/v1/users', { username: 'other1', password: 'longenough1', email: 'other1@example.com' })).status, 201);

    r = await maker('POST', '/api/v1/users/me/courses', { template: 'nope', answers: {} });
    assert.equal(r.status, 422);
    r = await maker('POST', '/api/v1/users/me/courses', { template: 'mechanic', answers: {} });
    assert.equal(r.status, 422, 'the mechanic name is required');

    // Every template builds an outline that follows the house order.
    r = await maker('POST', '/api/v1/users/me/courses', { template: 'mechanic', answers: { name: 'Ceiling shots', category: 'aerial', level: 'Advanced', drills: '3' } });
    assert.equal(r.status, 201);
    const course = r.body;
    assert.match(course.id, /^[\w-]{11}$/);
    assert.equal(course.mine, true);
    assert.equal(course.level, 'Advanced');
    assert.equal(course.units.length, 5, 'read-first + 3 drills + wrap-up');
    assert.equal(course.units[0].type, 'text');
    const drill = course.units[1];
    assert.equal(drill.type, 'drill');
    const order = ['Goal', 'Cues', 'Common mistakes', 'Setup', 'A rep counts when…'].map((x) => drill.html.indexOf(`<h2>${x}</h2>`));
    assert.ok(order.every((i, k) => i > -1 && (k === 0 || i > order[k - 1])), 'drill sections in house order');
    assert.doesNotMatch(drill.html, /Training packs/, 'an empty section is hidden from viewers');
    assert.doesNotMatch(drill.html, /\/\//, 'tip lines are hidden from viewers');
    assert.match(drill.body, /^\/\/ /m, 'the maker still sees the tips');
    assert.match(course.units.at(-1).html, /You finished the course 🎉/);
    for (const template of ['playlist', 'routine']) {
      r = await maker('POST', '/api/v1/users/me/courses', { template, answers: { name: 'Warm-up' } });
      assert.equal(r.status, 201, template);
    }
    assert.equal(r.body.units.reduce((n, u) => n + u.minutes, 0), 30, 'routine minutes add up to the default session length');

    r = await maker('GET', '/api/v1/users/me/courses');
    assert.equal(r.body.courses.length, 3);
    assert.equal((await other('GET', '/api/v1/users/me/courses')).body.courses.length, 0, 'courses are private to their maker');

    // Anyone with the link can read it, without the Markdown.
    r = await anon('GET', `/api/v1/member-courses/${course.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.mine, false);
    assert.equal(r.body.owner, 'maker1');
    assert.equal(r.body.units[1].body, undefined);
    assert.equal((await anon('GET', '/api/v1/member-courses/aaaaaaaaaaa')).status, 404);
    assert.equal((await anon('GET', '/api/v1/member-courses/..%2Fx')).status, 404);

    // Only the maker can change or delete it.
    const edit = {
      title: 'Ceiling shots 101',
      summary: 'Drive up, fall, flip.',
      category: 'aerial',
      level: 'Intermediate',
      units: [
        { title: 'Watch', type: 'text', minutes: 2, body: '# Watch\n![A ceiling shot](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30)\n\n<script>x</script>' },
        { title: 'Drill', type: 'drill', minutes: 10, reps: 15, body: '# Training packs\n:::packs\n0A40-E21D-61C1-49C6 | Ceiling practice | someone |  | Good reps\n:::' },
      ],
    };
    assert.equal((await other('PUT', `/api/v1/member-courses/${course.id}`, edit)).status, 403);
    assert.equal((await anon('PUT', `/api/v1/member-courses/${course.id}`, edit)).status, 401);
    assert.equal((await other('DELETE', `/api/v1/member-courses/${course.id}`)).status, 403);
    r = await maker('PUT', `/api/v1/member-courses/${course.id}`, edit);
    assert.equal(r.status, 200);
    assert.equal(r.body.title, 'Ceiling shots 101');
    assert.equal(r.body.units.length, 2);
    assert.match(r.body.units[0].html, /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?start=30/);
    assert.match(r.body.units[0].html, /&lt;script&gt;/);
    assert.equal(r.body.units[1].packs[0].code, '0A40-E21D-61C1-49C6');
    assert.equal(r.body.units[1].reps, 15);

    // Lessons that don't render are refused, naming the lesson.
    const bad = (body) => maker('PUT', `/api/v1/member-courses/${course.id}`, { ...edit, units: [{ title: 'Oops', type: 'text', body }] });
    r = await bad(':::packs\nNOT-A-CODE | x\n:::');
    assert.equal(r.status, 422);
    assert.match(r.body.error.message, /Lesson 1 \("Oops"\).*pack code/);
    r = await bad('![x](https://example.com/tracker.png)');
    assert.equal(r.status, 422);
    assert.match(r.body.error.message, /YouTube or Vimeo/);
    assert.equal((await bad('![x](media/cover.jpg)')).status, 422);
    assert.equal((await bad('+++ Open me\nno end')).status, 422);
    assert.equal((await maker('PUT', `/api/v1/member-courses/${course.id}`, { ...edit, category: 'nope' })).status, 422);
    assert.equal((await maker('PUT', `/api/v1/member-courses/${course.id}`, { ...edit, units: [] })).status, 422);
    assert.equal((await maker('GET', `/api/v1/member-courses/${course.id}`)).body.title, 'Ceiling shots 101', 'a refused save changes nothing');

    // The pages load the app and stay out of search engines.
    for (const p of ['/create', `/create/${course.id}`, `/made/${course.id}`, `/made/${course.id}/1`]) {
      const res = await fetch(base + p);
      assert.equal(res.status, 200, p);
      assert.match(await res.text(), /<meta name="robots" content="noindex">/, p);
    }
    assert.match(await (await fetch(`${base}/robots.txt`)).text(), /Disallow: \/made\//);

    assert.equal((await maker('DELETE', `/api/v1/member-courses/${course.id}`)).status, 204);
    assert.equal((await anon('GET', `/api/v1/member-courses/${course.id}`)).status, 404);
    assert.equal((await maker('GET', '/api/v1/users/me/courses')).body.courses.length, 2);
  } finally {
    server.close();
  }
});

test('advertise form: saved, emailed to the owner, checked and limited', async () => {
  const sent = [];
  const logs = [];
  const { server, base } = await startServer({ mailer: { configured: true, async send(m) { sent.push(m); } } });
  const post = (body, ip = '198.51.100.7') => fetch(`${base}/api/v1/ad-inquiries`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  const good = { name: 'Sam', email: 'sam@example.com', company: 'Gear Co', message: 'We would like the slide-in card for a month.' };
  const log = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    // No inbox set: saved and logged, not emailed.
    delete process.env.ADS_INBOX;
    let r = await post(good);
    assert.equal(r.status, 202);
    assert.equal(sent.length, 0);
    assert.ok(logs.some((l) => /Ad inquiry .* saved \(not emailed: ADS_INBOX is not set\)/.test(l)));

    process.env.ADS_INBOX = 'owner@example.com';
    r = await post(good);
    assert.equal(r.status, 202);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'owner@example.com');
    assert.equal(sent[0].replyTo, 'sam@example.com');
    assert.match(sent[0].subject, /Sam \(Gear Co\)/);
    assert.match(sent[0].text, /slide-in card for a month/);

    // Bad input.
    assert.equal((await post({ ...good, name: '' })).status, 422);
    assert.equal((await post({ ...good, email: 'nope' })).status, 422);
    assert.equal((await post({ ...good, message: 'hi' })).status, 422);
    assert.equal((await post({ ...good, message: 'x'.repeat(2001) })).status, 422);
    // Honeypot: looks fine to the bot, nothing sent.
    r = await post({ ...good, website: 'http://spam.example' });
    assert.equal(r.status, 202);
    assert.equal(sent.length, 1);
    // 5 per IP per day.
    for (let i = 0; i < 3; i++) assert.equal((await post(good)).status, 202);
    r = await post(good);
    assert.equal(r.status, 429);
    assert.equal(r.body.error.code, 'too_many_requests');
    assert.equal((await post(good, '198.51.100.8')).status, 202);
  } finally {
    console.log = log;
    delete process.env.ADS_INBOX;
    server.close();
  }
});

test('Claude client sends the documented request', async () => {
  const { createClaude, textOf, ClaudeError } = require('../lib/claude');
  let seen;
  const claude = createClaude({
    apiKey: 'test-key',
    betas: ['server-side-fallback-2026-07-01'],
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn' }), { status: 200 });
    },
  });
  const msg = await claude.messages({ model: 'claude-opus-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(textOf(msg), 'Hello');
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.headers['x-api-key'], 'test-key');
  assert.equal(seen.init.headers['anthropic-version'], '2026-10-21');
  assert.equal(seen.init.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');

  const failing = createClaude({ apiKey: 'k', fetchImpl: async () => new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429 }) });
  await assert.rejects(failing.messages({}), (err) => err instanceof ClaudeError && err.status === 429 && err.type === 'rate_limit_error');
  assert.equal(createClaude({ apiKey: '' }).configured, false);
});

test('profiles: pick rank, goals and more; others see them with practice stats', async () => {
  const { server, base } = await startServer();
  const [ann, bob, anon] = [client(base), client(base), client(base)];
  try {
    for (const [c, name] of [[ann, 'ann_pf'], [bob, 'bob_pf']]) {
      assert.equal((await c('POST', '/api/v1/users', { username: name, password: 'longenough1', email: `${name}@example.com` })).status, 201);
    }
    const opts = (await anon('GET', '/api/v1/profile-options')).body;
    const field = Object.fromEntries(opts.fields.map((f) => [f.name, f]));
    assert.ok(field.rank.choices.includes('Supersonic Legend'));
    assert.equal(field.goals.kind, 'many');

    assert.deepEqual((await ann('GET', '/api/v1/users/me/profile')).body.profile, {});
    assert.equal((await anon('GET', '/api/v1/users/me/profile')).status, 401);
    assert.equal((await anon('PUT', '/api/v1/users/me/profile', { rank: 'Gold I' })).status, 401);

    const good = { rank: 'Champion II', playlist: '2v2 Doubles', goals: ['Air dribbles', 'Rotations'], playstyle: 'Playmaker', platform: 'PC', region: 'US East', hitbox: 'Octane', lookingForTeam: true, bio: '  Main since 2017 <b>hi</b>\r\n\r\n\r\nup for 2s  ', color: 'blue' };
    let r = await ann('PUT', '/api/v1/users/me/profile', good);
    assert.equal(r.status, 200);
    assert.equal(r.body.profile.bio, 'Main since 2017 <b>hi</b>\n\nup for 2s', 'trimmed, kept as plain text');

    // Bad choices are refused, and nothing is saved.
    for (const bad of [{ rank: 'Grand Champ' }, { goals: ['Flicks', 'Kickoffs', 'Rotations', 'Flip resets', 'Wave dashes'] }, { goals: ['Hacking'] }, { bio: 'x'.repeat(201) }, { lookingForTeam: 'yes' }, { favouriteFood: 'pizza' }, { goalRank: 'Grand Champion I' }, { color: '#fff' }]) {
      r = await ann('PUT', '/api/v1/users/me/profile', bad);
      assert.equal(r.status, 422, JSON.stringify(bad));
    }
    assert.equal((await ann('GET', '/api/v1/users/me/profile')).body.profile.rank, 'Champion II');

    // Practice shows up as stats.
    await ann('PUT', '/api/v1/users/me/progress/aerial-foundations/how-to-practice');
    r = await bob('GET', '/api/v1/users/ann_pf');
    assert.equal(r.body.profile.rank, 'Champion II');
    assert.equal(r.body.profile.rankTier, 'champion');
    assert.deepEqual(r.body.profile.goals, ['Air dribbles', 'Rotations']);
    assert.equal(r.body.profile.lookingForTeam, true);
    assert.equal(r.body.stats.lessonsDone, 1);
    assert.equal(r.body.stats.streak, 1);
    assert.equal(r.body.email, undefined);
    assert.equal((await anon('GET', '/api/v1/users/ann_pf')).body.profile.hitbox, 'Octane', 'public');

    // Clearing: an empty profile saves.
    assert.deepEqual((await ann('PUT', '/api/v1/users/me/profile', {})).body.profile, {});
    assert.equal((await bob('GET', '/api/v1/users/ann_pf')).body.profile.rank, undefined);

    // The editor page is served (not indexed).
    const page = await fetch(`${base}/profile`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /noindex/);
  } finally {
    server.close();
  }
});

// The Replay lab's browser code (public/replay-lab.js), loaded into Node so a track
// it packs can be checked against what the server accepts.
function loadReplayLab() {
  const vm = require('node:vm');
  const ctx = vm.createContext({ window: {}, URL, Blob, Response, CompressionStream, DecompressionStream, TextDecoder, DataView, Uint8Array, Uint16Array, Int16Array, btoa, atob, String, Math });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'replay-lab.js'), 'utf8'), ctx);
  return ctx.window.ReplayLab;
}

// A small made-up game: the ball and two cars moving, one car demolished for a while.
function fakeReplay(lab, { frames = 120, players = 2, channels = 5 } = {}) {
  const C = channels;
  const W = 1 + (players + 1) * C;
  const data = new Int16Array(frames * W);
  for (let f = 0; f < frames; f++) {
    data[f * W] = 300 - Math.floor(f / 10);
    for (let e = 0; e <= players; e++) {
      const o = f * W + 1 + e * C;
      if (e === 2 && f > 50 && f < 80) { data.fill(-32768, o, o + C); continue; }
      const yaw = Math.sin(f / 10) * 3.1415;
      const rot = C === 5 ? [e ? Math.round(yaw * 10000) : 0] : e ? [0, 0, Math.round(Math.sin(yaw / 2) * 4096), Math.round(Math.cos(yaw / 2) * 4096)] : [0, 0, 0, 4096];
      data.set([e * 1000 - 2000 + f * 7, -4000 + f * 50, 17 + (e === 0 ? 76 + (f % 40) * 20 : 0), ...rot, e ? (f * 2) % 256 + (f % 3 === 0 ? 256 : 0) : 0], o);
    }
  }
  return { data, W, frames };
}

test('Replay lab: upload, share by link, notes and drawings, owner-only changes', async () => {
  const lab = loadReplayLab();
  const { server, base } = await startServer();
  const owner = client(base);
  const other = client(base);
  const anon = client(base);
  try {
    // The browser packs the track; unpacking gives the same numbers back.
    const { data, W, frames } = fakeReplay(lab);
    const track = await lab.packTrack(data, W);
    assert.deepEqual(Array.from(await lab.unpackTrack(track, frames, W)), Array.from(data));

    const upload = {
      title: '', rate: 10, frames, track, me: 1,
      meta: { map: 'Stadium_P', date: '2026-12-16 10-00-00', matchType: 'Online', recordedBy: 'blue_guy', teamSize: 1, score: [1, 0] },
      players: [{ name: 'blue_guy', team: 0, platform: 'Epic', score: 300, goals: 1, assists: 0, saves: 2, shots: 3 }, { name: 'orange<b>', team: 1, score: 120 }],
      goals: [{ t: 8.4, team: 0, player: 'blue_guy' }],
    };
    assert.equal((await anon('POST', '/api/v1/users/me/replays', upload)).status, 401);
    assert.equal((await owner('POST', '/api/v1/users', { username: 'replayer', password: 'longenough1', email: 'replayer@example.com' })).status, 201);
    assert.equal((await other('POST', '/api/v1/users', { username: 'watcher', password: 'longenough1', email: 'watcher@example.com' })).status, 201);

    // A track that doesn't match its players and length is refused.
    const short = await lab.packTrack(data.subarray(0, (frames - 1) * W), W);
    assert.equal((await owner('POST', '/api/v1/users/me/replays', { ...upload, track: short })).status, 422);
    assert.equal((await owner('POST', '/api/v1/users/me/replays', { ...upload, track: 'not base64!' })).status, 422);
    assert.equal((await owner('POST', '/api/v1/users/me/replays', { ...upload, players: [] })).status, 422);
    assert.equal((await owner('POST', '/api/v1/users/me/replays', { ...upload, me: 5 })).status, 422);

    let r = await owner('POST', '/api/v1/users/me/replays', upload);
    assert.equal(r.status, 201);
    const id = r.body.id;
    assert.match(id, /^[\w-]{11}$/);
    assert.equal(r.body.title, 'blue_guy vs orange<b>', 'a blank title is made from the teams');
    assert.equal(r.body.duration, 12);
    assert.equal(r.body.mine, true);
    assert.equal(r.body.me, 1);

    // Anyone with the link watches; only the owner lists it.
    r = await anon('GET', `/api/v1/replays/${id}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.mine, false);
    assert.equal(r.body.owner, 'replayer');
    assert.deepEqual(Array.from(await lab.unpackTrack(r.body.track, r.body.frames, W)), Array.from(data));
    assert.equal((await owner('GET', '/api/v1/users/me/replays')).body.replays.length, 1);
    assert.equal((await owner('GET', '/api/v1/users/me/replays')).body.replays[0].track, undefined, 'lists leave the track out');
    assert.equal((await other('GET', '/api/v1/users/me/replays')).body.replays.length, 0);
    assert.equal((await anon('GET', '/api/v1/replays/aaaaaaaaaaa')).status, 404);
    assert.equal((await anon('GET', '/api/v1/replays/..%2Fx')).status, 404);

    // Notes: pinned to moments, with drawings in field units.
    const notes = [
      { id: 'n2', t: 9.5, text: 'Should have rotated back post here', shapes: [{ type: 'arrow', color: '#4da3ff', points: [[0, 0], [-1000, -4000]] }] },
      { t: 2, text: '', shapes: [{ type: 'pen', color: '#nope', points: [[10, 10], [200, 300], [400, 350]] }, { type: 'circle', color: '#ffd23f', points: [[0, 0], [500, 0]] }] },
    ];
    assert.equal((await other('PUT', `/api/v1/replays/${id}/notes`, { notes })).status, 403);
    assert.equal((await anon('PUT', `/api/v1/replays/${id}/notes`, { notes })).status, 401);
    r = await owner('PUT', `/api/v1/replays/${id}/notes`, { notes });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.notes.map((n) => n.t), [2, 9.5], 'sorted by time');
    assert.equal(r.body.notes[0].shapes[0].color, '#ff7a1a', 'unknown colours fall back');
    assert.match(r.body.notes[0].id, /^[\w-]{1,16}$/);
    for (const bad of [
      [{ t: 1, text: '', shapes: [] }],
      [{ t: 99, text: 'past the end' }],
      [{ t: 1, text: 'x'.repeat(501) }],
      [{ t: 1, shapes: [{ type: 'laser', points: [[0, 0], [1, 1]] }] }],
      [{ t: 1, shapes: [{ type: 'line', points: [[0, 0], [1, 1], [2, 2]] }] }],
      [{ t: 1, shapes: [{ type: 'line', points: [[0, 0], [99999, 1]] }] }],
      Array.from({ length: 151 }, () => ({ t: 1, text: 'x' })),
    ]) assert.equal((await owner('PUT', `/api/v1/replays/${id}/notes`, { notes: bad })).status, 422, JSON.stringify(bad).slice(0, 80));
    r = await anon('GET', `/api/v1/replays/${id}`);
    assert.equal(r.body.notes.length, 2, 'refused saves change nothing');
    assert.equal(r.body.noteCount, 2);

    // Rename and "which one is me": owner only.
    assert.equal((await other('PATCH', `/api/v1/replays/${id}`, { title: 'mine now' })).status, 403);
    r = await owner('PATCH', `/api/v1/replays/${id}`, { title: '  Ranked 1s, game 3 ', me: null });
    assert.equal(r.status, 200);
    assert.equal(r.body.title, 'Ranked 1s, game 3');
    assert.equal(r.body.me, null);

    // Pages: the lab is indexable, single replays aren't.
    let res = await fetch(`${base}/replays`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<title>Replay lab: Rocket League Replay Analysis \| RL Reps<\/title>/);
    res = await fetch(`${base}/replays/${id}`);
    assert.match(await res.text(), /<meta name="robots" content="noindex">/);
    assert.match(await (await fetch(`${base}/robots.txt`)).text(), /Disallow: \/replays\//);
    assert.match(await (await fetch(`${base}/sitemap.xml`)).text(), /<loc>https:\/\/rlreps\.net\/replays<\/loc>/);
    res = await fetch(`${base}/replay-lab.js`);
    assert.equal(res.status, 200);

    // Footage: a YouTube link lined up with the replay (owner only).
    assert.equal((await owner('PUT', `/api/v1/replays/${id}/notes`, { notes: [{ t: 1, text: 'drawn on a live mirror', view: 'footage' }] })).status, 200, 'gameplay notes need no linked video');
    assert.equal((await other('PATCH', `/api/v1/replays/${id}`, { footage: { youtube: 'dQw4w9WgXcQ', offset: 1 } })).status, 403);
    for (const bad of [{ youtube: 'https://vimeo.com/123' }, { youtube: 'dQw4w9WgXcQ', offset: 99999 }, 'dQw4w9WgXcQ']) {
      assert.equal((await owner('PATCH', `/api/v1/replays/${id}`, { footage: bad })).status, 422, JSON.stringify(bad));
    }
    r = await owner('PATCH', `/api/v1/replays/${id}`, { footage: { youtube: 'https://youtu.be/dQw4w9WgXcQ?t=40', offset: 31.257 } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.footage, { youtube: 'dQw4w9WgXcQ', offset: 31.26 });
    assert.deepEqual((await anon('GET', `/api/v1/replays/${id}`)).body.footage, { youtube: 'dQw4w9WgXcQ', offset: 31.26 });

    // Notes in the 3D and footage views: screen positions (0–10000), 3D ones keep their camera.
    r = await owner('PUT', `/api/v1/replays/${id}/notes`, { notes: [
      { t: 3, text: 'Ball cam: look at the gap', view: '3d', cam: { mode: 'ball', follow: 1 }, shapes: [{ type: 'circle', color: '#ffd23f', points: [[5000, 5000], [5600, 5000]] }] },
      { t: 4, text: 'Free cam', view: '3d', cam: { mode: 'free', follow: null, orbit: [45, 30, 7000] } },
      { t: 5, text: 'On the real footage', view: 'footage', shapes: [{ type: 'line', color: '#ffffff', points: [[0, 0], [10000, 10000]] }] },
      { t: 6, text: 'Old notes have no view' },
    ] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.notes.map((n) => n.view), ['3d', '3d', 'footage', 'field']);
    assert.deepEqual(r.body.notes[0].cam, { mode: 'ball', follow: 1 });
    assert.deepEqual(r.body.notes[1].cam, { mode: 'free', follow: null, orbit: [45, 30, 7000] });
    assert.equal(r.body.notes[2].cam, undefined);
    for (const bad of [
      [{ t: 1, text: 'x', view: 'sideways' }],
      [{ t: 1, view: 'footage', shapes: [{ type: 'line', points: [[0, 0], [10001, 5]] }] }],
      [{ t: 1, view: '3d', shapes: [{ type: 'line', points: [[-5, 0], [100, 5]] }] }],
      [{ t: 1, text: 'x', view: '3d', cam: { mode: 'ball', follow: 9 } }],
    ]) assert.equal((await owner('PUT', `/api/v1/replays/${id}/notes`, { notes: bad })).status, 422, JSON.stringify(bad).slice(0, 80));
    r = await owner('PATCH', `/api/v1/replays/${id}`, { footage: null });
    assert.equal(r.body.footage, null);

    // Delete: owner only, notes go too.
    assert.equal((await other('DELETE', `/api/v1/replays/${id}`)).status, 403);
    assert.equal((await owner('DELETE', `/api/v1/replays/${id}`)).status, 204);
    assert.equal((await anon('GET', `/api/v1/replays/${id}`)).status, 404);
    assert.equal((await owner('GET', '/api/v1/users/me/replays')).body.replays.length, 0);
  } finally {
    server.close();
  }
});

test('Replay lab: a full-length 3v3 track fits the upload limit and saves whole', async () => {
  const lab = loadReplayLab();
  const { LIMITS } = require('../lib/replays');
  // 7 minutes (5 + overtime) at 10 a second, ball + 6 cars with rotations, with
  // some noise so gzip can't cheat.
  const frames = 7 * 60 * 10;
  const players = 6;
  const C = 8;
  const W = 1 + (players + 1) * C;
  const data = new Int16Array(frames * W);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pos = Array.from({ length: players + 1 }, () => [0, 0, 17, 0, 0, 0, 4096, 85]);
  for (let f = 0; f < frames; f++) {
    data[f * W] = Math.max(0, 300 - Math.floor(f / 10));
    pos.forEach((p, e) => {
      p[0] = Math.max(-4000, Math.min(4000, p[0] + Math.round((rnd() - 0.5) * 300)));
      p[1] = Math.max(-5000, Math.min(5000, p[1] + Math.round((rnd() - 0.5) * 400)));
      p[2] = Math.max(17, Math.min(2000, p[2] + Math.round((rnd() - 0.45) * 80)));
      if (e) {
        const a = rnd() * Math.PI * 2;
        const b = (rnd() - 0.5) * 0.6;
        p.splice(3, 4, Math.round(Math.sin(b) * 4096), Math.round(Math.sin(b / 2) * 2048), Math.round(Math.sin(a / 2) * 3900), Math.round(Math.cos(a / 2) * 3900));
        p[7] = Math.floor(rnd() * 256);
      }
      data.set(p, f * W + 1 + e * C);
    });
  }
  const track = await lab.packTrack(data, W);
  assert.ok(track.length < LIMITS.trackChars, `track is ${track.length} characters`);
  assert.ok(track.length > 300000, 'big enough to be stored in pieces');

  const { server, base } = await startServer();
  const owner = client(base);
  try {
    assert.equal((await owner('POST', '/api/v1/users', { username: 'big_game', password: 'longenough1', email: 'big@example.com' })).status, 201);
    const upload = {
      title: '3v3', rate: 10, frames, channels: C, track,
      meta: { map: 'Stadium_P', teamSize: 3, score: [0, 0] },
      players: Array.from({ length: players }, (_, i) => ({ name: `p${i}`, team: i % 2 })),
      goals: [],
    };
    assert.equal((await owner('POST', '/api/v1/users/me/replays', { ...upload, channels: 5 })).status, 422, 'track length must match the channels');
    let r = await owner('POST', '/api/v1/users/me/replays', upload);
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 200));
    r = await owner('GET', `/api/v1/replays/${r.body.id}`);
    assert.equal(r.body.channels, 8);
    assert.equal(r.body.track, track, 'comes back whole');
    // Saving again with a shorter track drops the extra pieces.
    const small = fakeReplay(lab, { players, channels: C });
    const id = r.body.id;
    assert.equal((await owner('DELETE', `/api/v1/replays/${id}`)).status, 204);
    r = await owner('POST', '/api/v1/users/me/replays', { ...upload, frames: small.frames, track: await lab.packTrack(small.data, small.W) });
    assert.equal(r.status, 201);
    assert.deepEqual(Array.from(await lab.unpackTrack((await owner('GET', `/api/v1/replays/${r.body.id}`)).body.track, small.frames, small.W)), Array.from(small.data));
  } finally {
    server.close();
  }
});

test('Replay lab: YouTube links in every common shape', () => {
  const { youtubeId } = require('../lib/replays');
  const lab = loadReplayLab();
  for (const ok of ['dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?t=12', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=56s',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/live/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ']) {
    assert.equal(youtubeId(ok), 'dQw4w9WgXcQ', ok);
    assert.equal(lab.youtubeId(ok), 'dQw4w9WgXcQ', `browser: ${ok}`);
  }
  for (const bad of ['', 'https://vimeo.com/1234', 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=short', 'javascript:alert(1)']) {
    assert.equal(youtubeId(bad), null, bad);
    assert.equal(lab.youtubeId(bad), null, `browser: ${bad}`);
  }
});

test('Replay lab: the replay reader (WebAssembly) loads and refuses a file that isn\'t a replay', async () => {
  const wasm = fs.readFileSync(path.join(__dirname, '..', 'public', 'vendor', 'replay-reader.wasm'));
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const ex = instance.exports;
  for (const name of ['memory', 'alloc', 'parse', 'result_ptr', 'result_len']) assert.ok(ex[name], name);
  const junk = Buffer.from('this is not a rocket league replay file'.repeat(50));
  const ptr = ex.alloc(junk.length);
  new Uint8Array(ex.memory.buffer, ptr, junk.length).set(junk);
  assert.equal(ex.parse(ptr, junk.length), 1);
  assert.ok(ex.result_len() > 0, 'says why');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'vendor', 'replay-reader.LICENSE.txt'), 'utf8'), /boxcars[^]*Permission is hereby granted/);
});

test('Replay lab: the game link only controls saved replays and lets go when a match starts', () => {
  const lab = loadReplayLab();
  const ev = (Event, Data = {}) => ({ Event, Data });
  const update = (game) => ev('UpdateState', { Players: [{ Name: 'blue_guy', Shortcut: 1, TeamNum: 0 }], Game: game });
  const run = (msgs, start = lab.gameGateStart(0)) => msgs.reduce((s, [m, now]) => lab.gameGate(s, m, now), start);

  // Connected in the menus: nothing allowed but opening a replay, and that only after a moment.
  let s = lab.gameGateStart(0);
  assert.equal(lab.gameAllows(s, 'SetMatchPaused', 100), false);
  assert.equal(lab.gameAllows(s, 'LoadReplay', 500), false, 'not in the first moment (a match might be reporting)');
  assert.equal(lab.gameAllows(s, 'LoadReplay', 2000), true);
  assert.equal(lab.gameAllows(s, 'SomethingElse', 2000), false);

  // A saved replay opens and plays: replay commands allowed, opening another isn't.
  s = run([[ev('ReplayCreated', { FileName: 'ABC123' }), 2100], [update({ Elapsed: 12.5, TimeSeconds: 290, bReplay: true }), 2200]], s);
  assert.equal(s.replay, true);
  assert.equal(s.fileName, 'ABC123');
  assert.equal(s.elapsed, 12.5);
  for (const c of ['SeekReplay', 'SetGameSpeed', 'SetMatchPaused', 'ChangePOV', 'SetHUDVisibility']) assert.equal(lab.gameAllows(s, c, 2300), true, c);
  assert.equal(lab.gameAllows(s, 'LoadReplay', 2300), false);
  assert.equal(lab.gameAllows(s, 'Anything', 2300), false);
  assert.equal(JSON.stringify(s.players), JSON.stringify([{ name: 'blue_guy', shortcut: 1, team: 0 }]));

  // Leaving the replay switches the link off for good.
  s = lab.gameGate(s, ev('MatchDestroyed'), 3000);
  assert.equal(s.shutdown, 'left');
  assert.equal(lab.gameAllows(s, 'SetMatchPaused', 3000), false);
  assert.equal(lab.gameGate(s, ev('ReplayCreated', { FileName: 'X' }), 3100).replay, false, 'stays off until reconnected');

  // Connecting while a real match is running: off at the first report, and on match set-up events.
  for (const m of [update({ TimeSeconds: 200, bReplay: false }), update({ TimeSeconds: 200, bReplay: true }), ev('MatchCreated', { MatchGuid: 'G' }), ev('MatchInitialized'), ev('CountdownBegin'), ev('RoundStarted'), ev('PlayerJoined', { PlayerName: 'x' })]) {
    const r = lab.gameGate(lab.gameGateStart(0), m, 5000);
    assert.equal(r.shutdown, 'match', `${m.Event} ${JSON.stringify(m.Data.Game || {})}`);
    assert.equal(lab.gameAllows(r, 'SetMatchPaused', 5000), false);
  }

  // After the site asks the game to open a replay, loading messages don't trip it for a while…
  s = { ...lab.gameGateStart(0), loadingSince: 2000 };
  s = run([[ev('MatchCreated'), 2500], [update({ TimeSeconds: 300 }), 3000], [ev('ReplayCreated', { FileName: 'ABC123' }), 3500]], s);
  assert.equal(s.shutdown, null);
  assert.equal(s.replay, true);
  // …but not forever.
  s = run([[update({ TimeSeconds: 300 }), 2000 + 16000]], { ...lab.gameGateStart(0), loadingSince: 2000 });
  assert.equal(s.shutdown, 'match');

  // A replay that's open but not reporting a replay time yet: still locked.
  s = run([[ev('ReplayCreated', { FileName: 'A' }), 100], [update({ TimeSeconds: 300 }), 200]]);
  assert.equal(lab.gameAllows(s, 'SetMatchPaused', 300), false);
});

test('Replay lab: game clock ticks are found in the track to line up game and site time', () => {
  const lab = loadReplayLab();
  const W = 1;
  const clock = [300, 300, 300, 299, 299, 298, 298, 298, 297];
  const data = Int16Array.from(clock);
  const ticks = lab.clockTicks(data, W, 10, clock.length);
  assert.equal(ticks.get(299), 0.3);
  assert.equal(ticks.get(298), 0.5);
  assert.equal(ticks.get(297), 0.8);
  assert.equal(ticks.has(300), false, 'the starting value is not a tick');
});
