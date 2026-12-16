// RL Reps — a minimal LMS for deliberate practice in video games.
// Zero dependencies: Node.js built-ins only. Run with `node server.js`.
//
// createApp() returns the request handler, plus an http.Server for running it
// directly. lambda.js runs the same handler as an AWS Lambda function.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { loadCourses } = require('./lib/courses');
const { Store } = require('./lib/store');
const { createApiV1 } = require('./lib/api-v1');
const { createMailer } = require('./lib/mailer');
const { pageFor, renderPage, sitemapXml, robotsTxt, llmsTxt } = require('./lib/pages');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const COURSES_DIR = process.env.COURSES_DIR || path.join(ROOT, 'courses');
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data', 'db.json');
const SESSION_DAYS = 30;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

// store: where accounts and progress live. Defaults to the JSON file (DATA_FILE);
// pass a DynamoStore (lib/dynamo-store.js) to use DynamoDB instead.
function createApp({ coursesDir = COURSES_DIR, dataFile = DATA_FILE, mailer = createMailer(), store = new Store(dataFile), chat, discord } = {}) {
  const courses = loadCourses(coursesDir);

  // ---------- helpers ----------
  function send(res, status, body, headers = {}) {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(status, {
      'Content-Type': isJson ? MIME['.json'] : headers['Content-Type'] || 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  }

  // limit: most bodies are small; a Replay lab upload is a few hundred KB (lib/replays.js).
  function readJson(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(Object.assign(new Error('Request body too large'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  function parseCookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }

  // COOKIE_SECURE=true when served over HTTPS (e.g. behind CloudFront), so the
  // session cookie is never sent over plain HTTP.
  const secureCookie = process.env.COOKIE_SECURE === 'true';
  function sessionCookie(token, maxAgeSeconds) {
    return `rlreps_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secureCookie ? '; Secure' : ''}`;
  }

  function sessionToken(req) {
    return parseCookies(req).rlreps_session || null;
  }

  async function currentUser(req) {
    const token = sessionToken(req);
    return token ? store.userForSession(token) : null;
  }

  function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return { salt, hash };
  }

  function verifyPassword(password, salt, hash) {
    const candidate = crypto.scryptSync(password, salt, 64);
    const stored = Buffer.from(hash, 'hex');
    return stored.length === candidate.length && crypto.timingSafeEqual(stored, candidate);
  }

  // Creates a session and returns the Set-Cookie value for it.
  async function newSession(username) {
    const token = crypto.randomBytes(32).toString('hex');
    await store.createSession(token, username, SESSION_DAYS);
    return sessionCookie(token, SESSION_DAYS * 86400);
  }

  // Ends a session and returns the Set-Cookie value that clears it.
  async function endSession(token) {
    if (token) await store.deleteSession(token);
    return sessionCookie('', 0);
  }

  async function startSession(res, username, status, body) {
    send(res, status, body, { 'Set-Cookie': await newSession(username) });
  }

  // The site's own address, used in emailed links. Set PUBLIC_URL in production so a
  // forged Host header can't make reset emails point somewhere else.
  function publicUrl(req) {
    if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
    return `http://${req.headers.host || `localhost:${PORT}`}`;
  }

  const handleApiV1 = createApiV1({
    courses, store, readJson, currentUser, sessionToken, hashPassword, verifyPassword, newSession, endSession, mailer, publicUrl, chat, discord,
  });

  // done: { unitId: completedAt } for this course.
  function courseSummary(course, done = {}) {
    const completed = course.units.filter((u) => done[u.id]).length;
    return {
      id: course.id,
      title: course.title,
      game: course.game,
      summary: course.summary,
      level: course.level,
      section: course.section,
      estimatedMinutes: course.estimatedMinutes,
      unitCount: course.units.length,
      completedCount: completed,
    };
  }

  // ---------- API (old, unversioned) ----------
  // Kept so open browser tabs on the previous front end keep working.
  // Replaced by /api/v1 (lib/api-v1.js); remove in a later release.
  async function handleApi(req, res, url) {
    res.setHeader('Deprecation', 'true');
    res.setHeader('Link', '</api/v1>; rel="successor-version"');
    const user = await currentUser(req);
    const all = user ? await store.allProgress(user) : {};
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
    const route = `${req.method} /${parts.slice(1).join('/')}`;

    // Signing up here is closed: it couldn't take an email. Use POST /api/v1/users.
    if (route === 'POST /register') {
      return send(res, 410, { error: 'Sign up at /api/v1/users. An email is now required.' });
    }

    if (route === 'POST /login') {
      const { username, password } = await readJson(req);
      const name = String(username || '').trim();
      const record = await store.getUser(name);
      if (!record || typeof password !== 'string' || !verifyPassword(password, record.salt, record.hash)) {
        return send(res, 401, { error: 'Wrong username or password.' });
      }
      return startSession(res, record.username, 200, { username: record.username });
    }

    if (route === 'POST /logout') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': await endSession(sessionToken(req)) });
    }

    if (route === 'GET /me') {
      if (!user) return send(res, 200, { user: null });
      return send(res, 200, {
        user: { username: user },
        streak: await store.streak(user),
        resume: await store.lastActivity(user, courses),
      });
    }

    if (route === 'GET /courses') {
      return send(res, 200, { courses: courses.list.map((c) => courseSummary(c, all[c.id])) });
    }

    if (req.method === 'GET' && parts[1] === 'courses' && parts.length === 3) {
      const course = courses.byId[parts[2]];
      if (!course) return send(res, 404, { error: 'Course not found.' });
      const done = all[course.id] || {};
      return send(res, 200, {
        ...courseSummary(course, done),
        description: course.description,
        units: course.units.map((u) => ({ ...u, completedAt: done[u.id] || null })),
      });
    }

    if (route === 'POST /progress') {
      if (!user) return send(res, 401, { error: 'Log in to save progress.' });
      const { courseId, unitId, completed } = await readJson(req);
      const course = courses.byId[courseId];
      if (!course || !course.units.some((u) => u.id === unitId)) {
        return send(res, 404, { error: 'Unknown course or unit.' });
      }
      await store.setProgress(user, courseId, unitId, completed !== false);
      return send(res, 200, {
        completedCount: Object.keys((await store.allProgress(user))[courseId] || {}).length,
        streak: await store.streak(user),
      });
    }

    return send(res, 404, { error: 'Not found.' });
  }

  // ---------- course media (pictures & clips) ----------
  // /media/<courseId>/<path inside that course folder>
  function serveMedia(req, res, url) {
    const [, , courseId, ...rest] = url.pathname.split('/').map((p) => decodeURIComponent(p));
    if (!courses.byId[courseId] || !rest.length) return send(res, 404, 'Not found');
    const base = path.resolve(coursesDir, courseId);
    const file = path.resolve(base, ...rest);
    const type = MIME[path.extname(file).toLowerCase()];
    if (!file.startsWith(base + path.sep) || !type || type.startsWith('text/') || type.startsWith('application/')) {
      return send(res, 404, 'Not found');
    }
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, data, {
        'Content-Type': type,
        'Cache-Control': 'no-cache',
        // SVGs can't run scripts or load anything external, even if opened directly.
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'",
      });
    });
  }

  // ---------- API docs (Swagger UI) ----------
  // The page loads Swagger UI from jsDelivr (pinned version + integrity hash)
  // and reads the spec from /api/v1/openapi.json.
  function serveApiDocs(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    fs.readFile(path.join(PUBLIC_DIR, 'api-docs.html'), (err, html) =>
      err ? send(res, 404, 'Not found') : send(res, 200, html, { 'Content-Type': MIME['.html'] }),
    );
  }

  // ---------- static files ----------
  // A page of the site (/, /course/<id>, /course/<id>/<unit>, /login …): index.html
  // with that page's title, description and text filled in (lib/pages.js).
  function servePage(req, res, pathname) {
    fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8', (err, template) => {
      if (err) return send(res, 404, 'Not found');
      const page = pageFor(pathname, courses);
      send(res, page.status, renderPage(template, page), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    });
  }

  function serveStatic(req, res, url) {
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad request'); }
    if (rel === '/sitemap.xml') return send(res, 200, sitemapXml(courses), { 'Content-Type': 'application/xml; charset=utf-8' });
    if (rel === '/robots.txt') return send(res, 200, robotsTxt());
    if (rel === '/llms.txt') return send(res, 200, llmsTxt(courses));
    // Addresses without a file extension are pages of the app.
    if (!path.extname(rel) || rel === '/index.html') return servePage(req, res, rel === '/index.html' ? '/' : url.pathname);
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      // no-cache: browsers check back each time, so a deploy's new JS/CSS is picked up without a hard reload.
      send(res, 200, data, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    });
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/docs' || url.pathname === '/api/docs/') return serveApiDocs(req, res);
      if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) return await handleApiV1(req, res, url);
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
      if (url.pathname.startsWith('/media/')) return serveMedia(req, res, url);
      return serveStatic(req, res, url);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'Server error.' : err.message });
    }
  }

  const server = http.createServer(handleRequest);
  return { server, store, courses, handleRequest };
}

if (require.main === module) {
  const { server, courses, store } = createApp();
  server.listen(PORT, () => {
    console.log(`RL Reps running at http://localhost:${PORT}`);
    console.log(`Loaded ${courses.list.length} course(s) from ${path.relative(ROOT, COURSES_DIR) || '.'}/`);
  });
  // One-time move to AWS Amplify: copy this server's accounts into DynamoDB.
  // Uses the server's own AWS permissions; the JSON file is left untouched.
  if (process.env.MIGRATE_TO_TABLE) {
    const { DynamoStore } = require('./lib/dynamo-store');
    new DynamoStore({ table: process.env.MIGRATE_TO_TABLE })
      .importFrom(store.data)
      .then((counts) => console.log(`Copied accounts into DynamoDB table ${process.env.MIGRATE_TO_TABLE}:`, JSON.stringify(counts)))
      .catch((err) => console.error(`Copying accounts into DynamoDB failed: ${err.message}`));
  }
}

module.exports = { createApp };
