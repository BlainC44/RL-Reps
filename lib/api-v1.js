// REST API, version 1. Every URL names a resource; the HTTP method is the action.
//
//   GET    /api/v1                                        start page: links to everything below
//   POST   /api/v1/users                                  sign up (also signs in)
//   GET    /api/v1/users/me                               who's signed in, email, streak, where to resume
//   PATCH  /api/v1/users/me                               change your email (needs your current password)
//   PUT    /api/v1/users/me/password                      change your password (needs your current password)
//   GET    /api/v1/users/me/streak
//   GET    /api/v1/users/me/progress                      every completed lesson
//   PUT    /api/v1/users/me/progress/:courseId/:unitId    mark a lesson done
//   DELETE /api/v1/users/me/progress/:courseId/:unitId    undo that
//   POST   /api/v1/sessions                               sign in
//   DELETE /api/v1/sessions/current                       sign out
//   POST   /api/v1/password-resets                        "forgot password": email a one-time reset link
//   POST   /api/v1/password-resets/confirm                set a new password with that link's token
//   GET    /api/v1/courses                                all courses
//   GET    /api/v1/courses/:courseId                      one course with its lessons
//   GET    /api/v1/courses/:courseId/units                its lessons
//   GET    /api/v1/courses/:courseId/units/:unitId        one lesson
//   GET    /api/v1/packs?q=saves&tier=beginner            training packs (the pack finder): search by skill, filter by category/tier/featured
//   GET    /api/v1/packs/:code                            one pack
//   GET    /api/v1/search?q=air+roll                      search courses, lessons and packs
//   POST   /api/v1/assistant/questions                    ask the question bot (AI model); limited per visitor per day
//   POST   /api/v1/ad-inquiries                           "advertise with us" message, emailed to the site owner
//   Messages, profiles, blocks, reports and Discord links: see the list at the top of lib/messaging.js.
//   GET    /api/v1/course-templates                       the "Make a course" guide's starting points and questions
//   GET    /api/v1/users/me/courses                       courses you made
//   POST   /api/v1/users/me/courses                       make one from a template: { template, answers }
//   GET    /api/v1/member-courses/:id                     a member-made course (anyone with the link; the maker also gets the Markdown)
//   PUT    /api/v1/member-courses/:id                     save it (maker only)
//   DELETE /api/v1/member-courses/:id                     delete it (maker only)
//   Replay lab (uploaded replays, notes and drawings): see the list at the top of lib/replays.js.
//
// Lists (courses, packs, search results) are paged: ?page=2&perPage=12. Each list
// comes with a "pagination" object (page, perPage, total, totalPages, links) and
// a Link header with first/prev/next/last URLs.
//   GET    /api/v1/openapi.json                           this list as an OpenAPI spec (lib/openapi.js)
//
// Interactive docs (Swagger UI): /api/docs
// Opened in a browser, any GET shows a styled, clickable page (lib/api-browser.js);
// apps get plain JSON. ?format=json forces JSON.
//
// Errors always look like { "error": { "code": "not_found", "message": "..." } }.
// GET responses carry an ETag; send it back in If-None-Match to get a 304.

const crypto = require('node:crypto');
const { spec } = require('./openapi');
const { wantsHtml, renderApiPage, PAGE_CSP } = require('./api-browser');
const { createSearch } = require('./search');
const { createAssistant } = require('./assistant');
const { ClaudeError } = require('./claude');
const { BedrockError } = require('./bedrock');
const memberCourses = require('./member-courses');
const { messagingRoutes } = require('./messaging');
const { replayRoutes } = require('./replays');
const { CATEGORIES } = require('./courses');

const USERNAME = /^[a-zA-Z0-9_-]{3,24}$/;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const RESET_MINUTES = 60;
const BASE = '/api/v1';
const MAX_PER_PAGE = 100;
const SEARCH_TYPES = ['courses', 'lessons', 'packs'];
// Question bot limits (per UTC day). Each question costs a little (Bedrock or the Claude API).
const BOT_VISITOR_DAILY_LIMIT = Number(process.env.BOT_VISITOR_DAILY_LIMIT) || 20;
const BOT_DAILY_LIMIT = Number(process.env.BOT_DAILY_LIMIT) || 300;
// New member-made courses per account per UTC day (on top of LIMITS.courses in total).
const MEMBER_COURSE_DAILY_LIMIT = 20;
// Advertiser messages are emailed to ADS_INBOX (an env setting, so the owner's address isn't in the code).
const AD_INQUIRY_DAILY_LIMIT = 5; // per IP address

// Pack difficulties are written many ways (ranks, "Pro pack", "Beginner-friendly").
// The pack finder groups them into four tiers; null when a pack has none.
const PACK_TIERS = ['beginner', 'intermediate', 'advanced', 'expert'];
function packTier(difficulty) {
  const d = String(difficulty || '').toLowerCase();
  if (!d) return null;
  if (/grand champ|supersonic|ssl|expert/.test(d)) return 'expert';
  if (/diamond|champion|advanced/.test(d)) return 'advanced';
  if (/gold|platinum|intermediate/.test(d)) return 'intermediate';
  if (/bronze|silver|beginner|novice|rookie|easy/.test(d)) return 'beginner';
  return null;
}

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const notFound = (what) => new ApiError(404, 'not_found', `${what} not found.`);
const invalid = (message) => new ApiError(422, 'invalid_input', message);

function createApiV1({ courses, store, readJson, currentUser, sessionToken, hashPassword, verifyPassword, newSession, endSession, mailer, publicUrl, chat, discord = {} }) {
  // chat: optional model client (tests pass a fake); otherwise the model BOT_MODEL names (lib/assistant.js).
  const assistant = createAssistant({ courses, ...(chat ? { chat } : {}) });
  // Training packs, once each, with every lesson that uses them. A pack used in
  // several lessons keeps the first non-blank creator/difficulty it was given.
  const packs = new Map();
  for (const c of courses.list) {
    for (const u of c.units) {
      for (const p of u.packs || []) {
        const pack = packs.get(p.code) || { code: p.code, name: p.name, creator: null, difficulty: null, featured: false, usedIn: [] };
        pack.creator ||= p.creator;
        pack.difficulty ||= p.difficulty;
        pack.featured ||= p.featured;
        pack.usedIn.push({
          courseId: c.id, courseTitle: c.title, unitId: u.id, unitTitle: u.title, category: c.category, categoryLabel: c.categoryLabel,
          why: p.why, href: `${BASE}/courses/${c.id}/units/${u.id}`,
        });
        packs.set(p.code, pack);
      }
    }
  }
  for (const pack of packs.values()) {
    pack.categories = [...new Set(pack.usedIn.map((x) => x.category))];
    pack.tier = packTier(pack.difficulty);
  }

  const search = createSearch(courses, packs);

  // ---------- progress ----------
  // Every completed lesson for the signed-in user, fetched once per request:
  // { courseId: { unitId: completedAt } }. Empty when signed out.
  async function progressOf(ctx) {
    if (!ctx.user) return {};
    ctx.progressCache ||= store.allProgress(ctx.user);
    return ctx.progressCache;
  }

  // ---------- shapes ----------
  // done: { unitId: completedAt } for this course.
  function courseSummary(course, done = {}) {
    return {
      id: course.id,
      title: course.title,
      game: course.game,
      summary: course.summary,
      level: course.level,
      section: course.section,
      category: course.category,
      categoryLabel: course.categoryLabel,
      cover: course.cover,
      estimatedMinutes: course.estimatedMinutes,
      unitCount: course.units.length,
      completedCount: course.units.filter((u) => done[u.id]).length,
      href: `${BASE}/courses/${course.id}`,
    };
  }

  function unitView(course, unit, done) {
    return {
      ...unit,
      courseId: course.id,
      completedAt: done[unit.id] || null,
      href: `${BASE}/courses/${course.id}/units/${unit.id}`,
    };
  }

  function findCourse(id) {
    const course = courses.byId[id];
    if (!course) throw notFound('Course');
    return course;
  }

  function findUnit(course, unitId) {
    const unit = course.units.find((u) => u.id === unitId);
    if (!unit) throw notFound('Lesson');
    return unit;
  }

  // ---------- paging ----------
  function intParam(url, name, fallback, min, max) {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw invalid(`"${name}" must be a whole number from ${min} to ${max}.`);
    return n;
  }

  function pageParams(url, defaultPerPage) {
    return {
      page: intParam(url, 'page', 1, 1, 100000),
      perPage: intParam(url, 'perPage', defaultPerPage, 1, MAX_PER_PAGE),
    };
  }

  // One page of a list, plus where the other pages are. Pages past the end are empty.
  function paginate(url, list, { page, perPage }, extra = {}) {
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const link = (n) => {
      const u = new URL(url.pathname + url.search, 'http://x');
      u.searchParams.delete('format');
      for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
      u.searchParams.set('page', n);
      u.searchParams.set('perPage', perPage);
      return `${u.pathname}${u.search}`;
    };
    return {
      items: list.slice((page - 1) * perPage, page * perPage),
      pagination: {
        page,
        perPage,
        total,
        totalPages,
        links: {
          first: link(1),
          prev: page > 1 ? link(Math.min(page - 1, totalPages)) : null,
          next: page < totalPages ? link(page + 1) : null,
          last: link(totalPages),
        },
      },
    };
  }

  function linkHeader(pagination) {
    return Object.entries(pagination.links)
      .filter(([, href]) => href)
      .map(([rel, href]) => `<${href}>; rel="${rel}"`)
      .join(', ');
  }

  function requireUser(ctx) {
    if (!ctx.user) throw new ApiError(401, 'unauthorized', 'Log in first.');
    return ctx.user;
  }

  async function progressFor(user, courseId, unitId) {
    const done = (await store.allProgress(user))[courseId] || {};
    return {
      courseId,
      unitId,
      completedAt: done[unitId] || null,
      courseCompletedCount: Object.keys(done).length,
      streak: await store.streak(user),
      href: `${BASE}/users/me/progress/${courseId}/${unitId}`,
    };
  }

  // ---------- member-made courses ----------
  const sameUser = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();

  async function findMemberCourse(id) {
    const course = memberCourses.isId(id) ? await store.getMemberCourse(id) : null;
    if (!course) throw notFound('Course');
    return course;
  }

  // Short form, for lists.
  function memberCourseSummary(c) {
    return {
      id: c.id,
      owner: c.owner,
      template: c.template,
      title: c.title,
      summary: c.summary,
      category: c.category,
      categoryLabel: CATEGORIES[c.category],
      level: c.level || null,
      unitCount: c.units.length,
      estimatedMinutes: c.units.reduce((n, u) => n + (u.minutes || 0), 0) || null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      page: `/made/${c.id}`,
      href: `${BASE}/member-courses/${c.id}`,
    };
  }

  // Lessons rendered to HTML. The maker also gets each lesson's Markdown (body) to edit.
  function memberCourseView(c, user) {
    const mine = sameUser(c.owner, user);
    return {
      ...memberCourseSummary(c),
      mine,
      units: c.units.map((u, i) => ({
        number: i + 1,
        title: u.title,
        type: u.type,
        minutes: u.minutes,
        reps: u.reps,
        ...memberCourses.renderUnit(u),
        ...(mine ? { body: u.body } : {}),
      })),
    };
  }

  function checkMemberCourse(input) {
    try {
      return memberCourses.checkCourse(input || {});
    } catch (err) {
      if (err instanceof memberCourses.MemberCourseError) throw invalid(err.message);
      throw err;
    }
  }

  // ---------- account helpers ----------
  async function checkEmail(raw, currentUsername = null) {
    const email = String(raw || '').trim();
    if (!email) throw invalid('Enter your email address.');
    if (email.length > 254 || !EMAIL.test(email)) throw invalid('That doesn\'t look like an email address.');
    const owner = await store.userByEmail(email);
    if (owner && (!currentUsername || owner.username.toLowerCase() !== currentUsername.toLowerCase())) {
      throw new ApiError(409, 'email_taken', 'That email is already used by another account.');
    }
    return email;
  }

  function checkNewPassword(pw) {
    if (typeof pw !== 'string' || pw.length < 8) throw invalid('Password must be at least 8 characters.');
    if (pw.length > 200) throw invalid('Password must be 200 characters or fewer.');
    return pw;
  }

  async function requireCurrentPassword(username, pw) {
    const record = await store.getUser(username);
    if (typeof pw !== 'string' || !verifyPassword(pw, record.salt, record.hash)) {
      throw new ApiError(403, 'wrong_password', 'Your current password isn\'t right.');
    }
  }

  async function meBody(user) {
    const [record, streak, resume, unreadMessages, d, friendRequests] = await Promise.all([
      store.getUser(user), store.streak(user), store.lastActivity(user, courses), messaging.unreadFor(user), store.getDiscord(user), messaging.friendRequestsFor(user),
    ]);
    return {
      username: user,
      email: record.email || null,
      streak,
      resume,
      unreadMessages,
      friendRequests,
      discord: d ? { username: d.username, globalName: d.globalName || null, verified: true } : null,
      discordAvailable: messaging.discordReady(),
      links: { progress: `${BASE}/users/me/progress`, streak: `${BASE}/users/me/streak`, password: `${BASE}/users/me/password`, conversations: `${BASE}/users/me/conversations`, friends: `${BASE}/users/me/friends` },
    };
  }

  // Simple in-memory limits for reset emails: per caller and per account.
  const resetHits = new Map(); // key → [timestamps]
  function tooMany(key, max, windowMs) {
    const now = Date.now();
    const recent = (resetHits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return true;
    recent.push(now);
    resetHits.set(key, recent);
    return false;
  }

  function clientIp(req) {
    return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  }

  async function credentials(req) {
    const { username, password } = await readJson(req);
    return { name: String(username || '').trim(), password };
  }

  // Messages between members, profiles, blocks, reports, Discord (lib/messaging.js).
  // Discord settings come from the environment unless given (tests pass their own).
  const messaging = messagingRoutes({
    store, readJson, requireUser, ApiError, invalid, notFound, packs, BASE, mailer, clientIp, courses,
    discord: {
      clientId: process.env.DISCORD_CLIENT_ID,
      clientSecret: process.env.DISCORD_CLIENT_SECRET,
      redirectUri: process.env.DISCORD_REDIRECT_URI || (process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL.replace(/\/$/, '')}/api/v1/discord/callback` : ''),
      ...discord,
    },
  });

  // The Replay lab: uploaded replays with notes and drawings (lib/replays.js).
  const replays = replayRoutes({ store, readJson, requireUser, ApiError, invalid, notFound, BASE });

  // ---------- routes ----------
  // Each entry: path pattern (":name" = parameter) → { METHOD: handler(ctx) }.
  // A handler returns { status, body, headers } (body omitted for 204).
  const routes = [
    ['/', {
      GET(ctx) {
        return {
          body: {
            name: 'RL Reps API',
            version: '1',
            signedIn: Boolean(ctx.user),
            links: {
              courses: `${BASE}/courses`,
              packs: `${BASE}/packs`,
              search: `${BASE}/search?q=`,
              assistant: `${BASE}/assistant/questions`,
              adInquiries: `${BASE}/ad-inquiries`,
              courseTemplates: `${BASE}/course-templates`,
              myCourses: `${BASE}/users/me/courses`,
              me: `${BASE}/users/me`,
              progress: `${BASE}/users/me/progress`,
              session: `${BASE}/sessions/current`,
              openapi: `${BASE}/openapi.json`,
              docs: '/api/docs',
            },
          },
        };
      },
    }],
    ['/users', {
      async POST(ctx) {
        const { username, password, email: rawEmail } = await readJson(ctx.req);
        const name = String(username || '').trim();
        if (!USERNAME.test(name)) throw invalid('Username must be 3–24 letters, numbers, _ or -.');
        checkNewPassword(password);
        if (await store.getUser(name)) throw new ApiError(409, 'username_taken', 'That username is taken.');
        const email = await checkEmail(rawEmail);
        // createUser refuses (409) if someone took the name or email a moment ago.
        await store.createUser(name, hashPassword(password), email);
        return {
          status: 201,
          body: { username: name, href: `${BASE}/users/me` },
          headers: { Location: `${BASE}/users/me`, 'Set-Cookie': await newSession(name) },
        };
      },
    }],
    ['/users/me', {
      async GET(ctx) {
        return { body: await meBody(requireUser(ctx)) };
      },
      // Change your email. Needs your current password, so someone at an unlocked
      // computer can't point your account's resets at their own inbox.
      async PATCH(ctx) {
        const user = requireUser(ctx);
        const { email, currentPassword } = await readJson(ctx.req);
        await requireCurrentPassword(user, currentPassword);
        await store.setEmail(user, await checkEmail(email, user));
        return { body: await meBody(user) };
      },
    }],
    ['/users/me/password', {
      // Change your password. Signs you out on every other device.
      async PUT(ctx) {
        const user = requireUser(ctx);
        const { currentPassword, newPassword } = await readJson(ctx.req);
        await requireCurrentPassword(user, currentPassword);
        await store.setPassword(user, hashPassword(checkNewPassword(newPassword)));
        await store.deleteSessionsFor(user, sessionToken(ctx.req));
        await store.deleteResetsFor(user);
        return { status: 204 };
      },
    }],
    ['/password-resets', {
      // "Forgot password": always answers the same way whether or not the account
      // exists, so it can't be used to find out who has an account.
      async POST(ctx) {
        if (!mailer.configured) {
          throw new ApiError(503, 'email_unavailable', 'Password reset by email isn\'t switched on yet. Please contact the site owner.');
        }
        const { account } = await readJson(ctx.req);
        const who = String(account || '').trim();
        if (!who) throw invalid('Enter your email or username.');
        if (tooMany(`ip:${clientIp(ctx.req)}`, 10, 15 * 60000)) {
          throw new ApiError(429, 'too_many_requests', 'Too many reset requests. Please wait a few minutes and try again.');
        }
        const record = who.includes('@') ? await store.userByEmail(who) : await store.getUser(who);
        if (record && record.email && !tooMany(`user:${record.username.toLowerCase()}`, 3, 60 * 60000)) {
          const token = crypto.randomBytes(32).toString('base64url');
          await store.createReset(record.username, crypto.createHash('sha256').update(token).digest('hex'), RESET_MINUTES);
          const link = `${publicUrl(ctx.req)}/reset-password?token=${token}`;
          // A failed send is logged but not shown: the answer must look the same either way.
          await mailer.send({
            to: record.email,
            subject: 'Reset your RL Reps password',
            text: [
              `Hi ${record.username},`,
              '',
              'Someone (hopefully you) asked to reset your RL Reps password. Open this link to choose a new one:',
              '',
              link,
              '',
              `The link works once and expires in ${RESET_MINUTES} minutes.`,
              "If you didn't ask for this, ignore this email. Your password won't change.",
            ].join('\n'),
          }).catch((err) => console.error(`Password reset email to ${record.username} failed: ${err.message}`));
        }
        return {
          status: 202,
          body: { message: 'If that account has an email address, a reset link is on its way. It expires in 60 minutes.' },
        };
      },
    }],
    ['/password-resets/confirm', {
      // Use a reset link's token to set a new password. Signs you out everywhere
      // else and signs you in here.
      async POST(ctx) {
        const { token, password } = await readJson(ctx.req);
        checkNewPassword(password);
        const hash = crypto.createHash('sha256').update(String(token || '')).digest('hex');
        const user = token ? await store.takeReset(hash) : null;
        if (!user) throw new ApiError(400, 'invalid_token', 'This reset link has expired or was already used. Ask for a new one.');
        await store.setPassword(user, hashPassword(password));
        await store.deleteSessionsFor(user);
        await store.deleteResetsFor(user);
        return {
          body: { username: user, href: `${BASE}/users/me` },
          headers: { 'Set-Cookie': await newSession(user) },
        };
      },
    }],
    ['/users/me/streak', {
      async GET(ctx) {
        return { body: await store.streak(requireUser(ctx)) };
      },
    }],
    ['/users/me/progress', {
      async GET(ctx) {
        requireUser(ctx);
        const all = await progressOf(ctx);
        return {
          body: {
            courses: courses.list.map((c) => {
              const done = all[c.id] || {};
              return {
                courseId: c.id,
                unitCount: c.units.length,
                completedCount: c.units.filter((u) => done[u.id]).length,
                completedUnits: c.units.filter((u) => done[u.id]).map((u) => ({ unitId: u.id, completedAt: done[u.id] })),
              };
            }),
          },
        };
      },
    }],
    ['/users/me/progress/:courseId/:unitId', {
      async GET(ctx) {
        const user = requireUser(ctx);
        const course = findCourse(ctx.params.courseId);
        findUnit(course, ctx.params.unitId);
        const body = await progressFor(user, course.id, ctx.params.unitId);
        if (!body.completedAt) throw notFound('Progress for this lesson');
        return { body };
      },
      // Idempotent: marking a lesson done twice keeps the first completion time.
      async PUT(ctx) {
        const user = requireUser(ctx);
        const course = findCourse(ctx.params.courseId);
        const unit = findUnit(course, ctx.params.unitId);
        const already = Boolean(((await store.allProgress(user))[course.id] || {})[unit.id]);
        if (!already) await store.setProgress(user, course.id, unit.id, true);
        const body = await progressFor(user, course.id, unit.id);
        return already ? { body } : { status: 201, body, headers: { Location: body.href } };
      },
      async DELETE(ctx) {
        const user = requireUser(ctx);
        const course = findCourse(ctx.params.courseId);
        const unit = findUnit(course, ctx.params.unitId);
        await store.setProgress(user, course.id, unit.id, false);
        return { status: 204 };
      },
    }],
    ['/sessions', {
      async POST(ctx) {
        const { name, password } = await credentials(ctx.req);
        const record = await store.getUser(name);
        if (!record || typeof password !== 'string' || !verifyPassword(password, record.salt, record.hash)) {
          throw new ApiError(401, 'wrong_credentials', 'Wrong username or password.');
        }
        return {
          status: 201,
          body: { username: record.username, href: `${BASE}/sessions/current` },
          headers: { Location: `${BASE}/sessions/current`, 'Set-Cookie': await newSession(record.username) },
        };
      },
    }],
    ['/sessions/current', {
      GET(ctx) {
        return { body: { username: requireUser(ctx), href: `${BASE}/sessions/current` } };
      },
      async DELETE(ctx) {
        const token = sessionToken(ctx.req);
        return { status: 204, headers: { 'Set-Cookie': await endSession(token) } };
      },
    }],
    ['/courses', {
      async GET(ctx) {
        const { items, pagination } = paginate(ctx.url, courses.list, pageParams(ctx.url, 20));
        const all = await progressOf(ctx);
        return {
          body: { courses: items.map((c) => courseSummary(c, all[c.id])), pagination },
          headers: { Link: linkHeader(pagination) },
        };
      },
    }],
    ['/courses/:courseId', {
      async GET(ctx) {
        const course = findCourse(ctx.params.courseId);
        const done = (await progressOf(ctx))[course.id] || {};
        return {
          body: {
            ...courseSummary(course, done),
            description: course.description,
            units: course.units.map((u) => unitView(course, u, done)),
          },
        };
      },
    }],
    ['/courses/:courseId/units', {
      async GET(ctx) {
        const course = findCourse(ctx.params.courseId);
        const done = (await progressOf(ctx))[course.id] || {};
        return { body: { units: course.units.map((u) => unitView(course, u, done)) } };
      },
    }],
    ['/courses/:courseId/units/:unitId', {
      async GET(ctx) {
        const course = findCourse(ctx.params.courseId);
        const unit = findUnit(course, ctx.params.unitId);
        const done = (await progressOf(ctx))[course.id] || {};
        const i = course.units.indexOf(unit);
        const link = (u) => (u ? `${BASE}/courses/${course.id}/units/${u.id}` : null);
        return {
          body: {
            ...unitView(course, unit, done),
            links: { course: `${BASE}/courses/${course.id}`, previous: link(course.units[i - 1]), next: link(course.units[i + 1]) },
          },
        };
      },
    }],
    ['/packs', {
      // The pack finder. Optional filters: q (what you want to train, searched across
      // pack names, creators, and the courses and lessons that use each pack),
      // category, tier and featured=true. Without q, packs come in course order.
      GET(ctx) {
        const sp = ctx.url.searchParams;
        const q = String(sp.get('q') || '').trim();
        if (q.length > 100) throw invalid('Search for 100 characters or fewer.');
        const category = sp.get('category') || null;
        if (category && !CATEGORIES[category]) throw invalid(`"category" must be one of: ${Object.keys(CATEGORIES).join(', ')}.`);
        const tier = sp.get('tier') || null;
        if (tier && !PACK_TIERS.includes(tier)) throw invalid(`"tier" must be one of: ${PACK_TIERS.join(', ')}.`);
        const featured = sp.get('featured');
        if (featured && !['true', 'false'].includes(featured)) throw invalid('"featured" must be true or false.');
        const paging = pageParams(ctx.url, 20);
        let list = q ? search(q).packs.map((r) => r.d.pack) : [...packs.values()];
        list = list.filter((p) => (!category || p.categories.includes(category))
          && (!tier || p.tier === tier)
          && (featured !== 'true' || p.featured));
        const { items, pagination } = paginate(ctx.url, list, paging);
        return {
          body: { query: q, filters: { category, tier, featured: featured === 'true' }, packs: items.map((p) => ({ ...p, href: `${BASE}/packs/${p.code}` })), pagination },
          headers: { Link: linkHeader(pagination) },
        };
      },
    }],
    ['/search', {
      // Results come in three groups. Without "type", each group's first page is returned;
      // with type=courses|lessons|packs, only that group, at the requested page.
      async GET(ctx) {
        const all = await progressOf(ctx);
        const q = String(ctx.url.searchParams.get('q') || '').trim();
        if (q.length > 100) throw invalid('Search for 100 characters or fewer.');
        const type = ctx.url.searchParams.get('type') || null;
        if (type && !SEARCH_TYPES.includes(type)) throw invalid(`"type" must be one of: ${SEARCH_TYPES.join(', ')}.`);
        // "limit" is the older name for perPage.
        if (!ctx.url.searchParams.has('perPage') && ctx.url.searchParams.has('limit')) {
          ctx.url.searchParams.set('perPage', ctx.url.searchParams.get('limit'));
        }
        const paging = pageParams(ctx.url, 10);
        if (!type && paging.page !== 1) throw invalid('Add "type" (courses, lessons or packs) to get a later page.');
        const r = search(q);
        const round = (n) => Math.round(n * 10) / 10;
        const shape = {
          courses: ({ d, score }) => ({ ...courseSummary(d.course, all[d.course.id]), score: round(score) }),
          lessons: ({ d, hits, score }) => ({
            courseId: d.course.id,
            courseTitle: d.course.title,
            courseCategory: d.course.category,
            unitId: d.unit.id,
            title: d.unit.title,
            type: d.unit.type,
            snippet: r.snippet(d.text, hits),
            score: round(score),
            href: `${BASE}/courses/${d.course.id}/units/${d.unit.id}`,
          }),
          packs: ({ d, score }) => ({
            ...d.pack,
            score: round(score),
            href: `${BASE}/packs/${d.pack.code}`,
          }),
        };
        const body = { query: q, terms: r.terms, type, total: SEARCH_TYPES.reduce((n, t) => n + r[t].length, 0) };
        for (const t of type ? [type] : SEARCH_TYPES) {
          const { items, pagination } = paginate(ctx.url, r[t], paging, { type: t });
          body[t] = { total: r[t].length, items: items.map(shape[t]), pagination };
        }
        return { body };
      },
    }],
    ['/assistant/questions', {
      // Ask the question bot. Send { question, history? } where history is the earlier
      // messages of this chat ([{ role: "user"|"assistant", content }]) for follow-ups.
      async POST(ctx) {
        if (!assistant.configured) {
          throw new ApiError(503, 'assistant_unavailable', 'The question bot isn\'t switched on yet. Try the search box instead.');
        }
        const { question, history } = await readJson(ctx.req);
        const checked = assistant.checkQuestion(question, history);
        if (checked.error) throw invalid(checked.error);
        const day = new Date().toISOString().slice(0, 10);
        const visitor = ctx.user ? `user:${ctx.user.toLowerCase()}` : `ip:${clientIp(ctx.req)}`;
        const twoDays = 2 * 86400;
        const mine = await store.countHit(`ask:${visitor}:${day}`, twoDays);
        if (mine > BOT_VISITOR_DAILY_LIMIT) {
          throw new ApiError(429, 'too_many_requests', `That's the ${BOT_VISITOR_DAILY_LIMIT}-question limit for today. Come back tomorrow, and get some reps in meanwhile!`);
        }
        const everyone = await store.countHit(`ask:all:${day}`, twoDays);
        if (everyone > BOT_DAILY_LIMIT) {
          throw new ApiError(429, 'too_many_requests', 'The question bot is very busy today. Please try again tomorrow, or use the search box.');
        }
        let result;
        try {
          result = await assistant.ask(checked.messages);
        } catch (err) {
          console.error(`Question bot failed: ${err instanceof ClaudeError || err instanceof BedrockError ? `${err.status} ${err.type}: ` : ''}${err.message}`);
          throw new ApiError(502, 'assistant_error', 'The question bot couldn\'t answer just now. Please try again in a minute.');
        }
        const u = result.usage || {};
        // Claude and Bedrock name the token counts differently.
        console.log(`Question bot (${assistant.model}): in ${u.input_tokens ?? u.inputTokens ?? 0} (cache read ${u.cache_read_input_tokens ?? u.cacheReadInputTokens ?? 0}, write ${u.cache_creation_input_tokens ?? u.cacheWriteInputTokens ?? 0}), out ${u.output_tokens ?? u.outputTokens ?? 0}`);
        return {
          body: {
            answer: result.answer,
            lessons: result.lessons.map((l) => ({ ...l, href: `${BASE}/courses/${l.courseId}/units/${l.unitId}` })),
            remainingToday: Math.max(0, BOT_VISITOR_DAILY_LIMIT - mine),
          },
        };
      },
    }],
    ['/ad-inquiries', {
      // "Advertise on RL Reps" form. Saved first (so nothing is lost), then emailed to
      // ADS_INBOX with Reply-To set to the sender. "website" is a honeypot field people
      // never see; bots that fill it in get the normal answer and nothing is kept.
      async POST(ctx) {
        const b = await readJson(ctx.req);
        const field = (v, max) => String(v ?? '').trim().slice(0, max + 1);
        const name = field(b.name, 100);
        const email = field(b.email, 254);
        const company = field(b.company, 100);
        const message = field(b.message, 2000);
        const done = { status: 202, body: { message: 'Thanks! Your message was sent. We\'ll reply by email.' } };
        if (!name) throw invalid('Enter your name.');
        if (name.length > 100 || company.length > 100) throw invalid('Keep your name and company under 100 characters.');
        if (!EMAIL.test(email) || email.length > 254) throw invalid('Enter a valid email address so we can reply.');
        if (message.length < 10) throw invalid('Tell us a bit about what you\'d like to advertise (at least 10 characters).');
        if (message.length > 2000) throw invalid('Keep your message under 2000 characters.');
        if (String(b.website || '').trim()) return done;
        const day = new Date().toISOString().slice(0, 10);
        if (await store.countHit(`adinq:ip:${clientIp(ctx.req)}:${day}`, 2 * 86400) > AD_INQUIRY_DAILY_LIMIT) {
          throw new ApiError(429, 'too_many_requests', 'You\'ve sent several messages today. We\'ll get back to you soon.');
        }
        const inquiry = { id: crypto.randomUUID(), name, email, company: company || null, message, createdAt: new Date().toISOString() };
        await store.saveAdInquiry(inquiry);
        const inbox = process.env.ADS_INBOX || '';
        if (inbox && mailer.configured) {
          await mailer.send({
            to: inbox,
            replyTo: email,
            subject: `RL Reps ad inquiry from ${name}${company ? ` (${company})` : ''}`,
            text: [
              'Someone wants to advertise on RL Reps. Reply to this email to answer them.',
              '',
              `Name: ${name}`,
              `Email: ${email}`,
              `Company: ${company || '-'}`,
              '',
              message,
            ].join('\n'),
          }).catch((err) => console.error(`Ad inquiry ${inquiry.id} saved but not emailed: ${err.message}`));
        } else {
          console.log(`Ad inquiry ${inquiry.id} saved (not emailed: ${inbox ? 'email is off' : 'ADS_INBOX is not set'}).`);
        }
        return done;
      },
    }],
    ['/course-templates', {
      GET() {
        return { body: { templates: memberCourses.TEMPLATES, limits: memberCourses.LIMITS, levels: memberCourses.LEVELS } };
      },
    }],
    ['/users/me/courses', {
      async GET(ctx) {
        const user = requireUser(ctx);
        const list = await store.listMemberCourses(user);
        const { items, pagination } = paginate(ctx.url, list, pageParams(ctx.url, 25));
        return {
          body: { courses: items.map(memberCourseSummary), pagination },
          headers: { Link: linkHeader(pagination) },
        };
      },
      // Makes a course from one of the guide's templates and the answers to its questions.
      async POST(ctx) {
        const user = requireUser(ctx);
        const { template, answers } = await readJson(ctx.req);
        let draft;
        try {
          draft = memberCourses.buildFromTemplate(String(template || ''), answers && typeof answers === 'object' ? answers : {});
        } catch (err) {
          if (err instanceof memberCourses.MemberCourseError) throw invalid(err.message);
          throw err;
        }
        if ((await store.listMemberCourses(user)).length >= memberCourses.LIMITS.courses) {
          throw new ApiError(409, 'too_many_courses', `You can have up to ${memberCourses.LIMITS.courses} courses. Delete one to make another.`);
        }
        const day = new Date().toISOString().slice(0, 10);
        if (await store.countHit(`mcourse:${user.toLowerCase()}:${day}`, 2 * 86400) > MEMBER_COURSE_DAILY_LIMIT) {
          throw new ApiError(429, 'too_many_requests', 'That\'s a lot of new courses for one day. Try again tomorrow.');
        }
        const now = new Date().toISOString();
        const course = { id: memberCourses.newId(), owner: user, template: draft.template, ...checkMemberCourse(draft), createdAt: now, updatedAt: now };
        await store.saveMemberCourse(course);
        const href = `${BASE}/member-courses/${course.id}`;
        return { status: 201, body: memberCourseView(course, user), headers: { Location: href } };
      },
    }],
    ['/member-courses/:memberCourseId', {
      // Anyone with the link can read it: ids are random and these courses aren't listed anywhere.
      async GET(ctx) {
        return { body: memberCourseView(await findMemberCourse(ctx.params.memberCourseId), ctx.user) };
      },
      // Saves the whole course: { title, summary, category, level, units: [{ title, type, minutes, reps, body }] }.
      async PUT(ctx) {
        const user = requireUser(ctx);
        const course = await findMemberCourse(ctx.params.memberCourseId);
        if (!sameUser(course.owner, user)) throw new ApiError(403, 'forbidden', 'Only the person who made this course can change it.');
        const saved = { ...course, ...checkMemberCourse(await readJson(ctx.req)), updatedAt: new Date().toISOString() };
        await store.saveMemberCourse(saved);
        return { body: memberCourseView(saved, user) };
      },
      async DELETE(ctx) {
        const user = requireUser(ctx);
        const course = await findMemberCourse(ctx.params.memberCourseId);
        if (!sameUser(course.owner, user)) throw new ApiError(403, 'forbidden', 'Only the person who made this course can delete it.');
        await store.deleteMemberCourse(course.id);
        return { status: 204 };
      },
    }],
    ...messaging.routes,
    ...replays.routes,
    ['/openapi.json', {
      GET() {
        return { body: spec };
      },
    }],
    ['/packs/:code', {
      GET(ctx) {
        const pack = packs.get(String(ctx.params.code).toUpperCase());
        if (!pack) throw notFound('Training pack');
        return { body: { ...pack, href: `${BASE}/packs/${pack.code}` } };
      },
    }],
  ].map(([pattern, handlers]) => {
    const names = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)'))}/?$`);
    if (handlers.GET) handlers.HEAD = handlers.GET;
    return { pattern, re, names, handlers, allow: Object.keys(handlers).join(', ') };
  });

  // ---------- responses ----------
  function write(req, res, status, body, headers = {}) {
    const base = { 'X-Content-Type-Options': 'nosniff', Vary: 'Accept, Cookie', ...headers };
    const url = req.apiUrl;
    if (status >= 300 && status < 400 && status !== 304) {
      // Redirects (Discord sign-in) go straight through, even for browsers.
      res.writeHead(status, { ...base, ...headers });
      return res.end();
    }
    if (url && wantsHtml(req, url)) {
      // Behind CloudFront the origin is plain HTTP, so trust COOKIE_SECURE (set in production) over the socket.
      const proto = process.env.COOKIE_SECURE === 'true'
        ? 'https'
        : String(req.headers['x-forwarded-proto'] || 'http').split(',')[0];
      const origin = req.headers.host ? `${proto}://${req.headers.host}` : '';
      const html = renderApiPage({ req, url, status, body, headers: { ...headers, origin }, user: req.apiUser || null });
      res.writeHead(status, { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': PAGE_CSP });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
    if (body === undefined) {
      res.writeHead(status, base);
      return res.end();
    }
    const json = JSON.stringify(body);
    if (status === 200 && (req.method === 'GET' || req.method === 'HEAD')) {
      // Responses can depend on who's signed in, so only the browser may cache them,
      // and it must check back (ETag) before reusing one.
      const etag = `W/"${crypto.createHash('sha1').update(json).digest('base64url')}"`;
      Object.assign(base, { ETag: etag, 'Cache-Control': 'private, no-cache' });
      const inm = req.headers['if-none-match'];
      if (inm && inm.split(',').some((t) => t.trim() === etag)) {
        res.writeHead(304, base);
        return res.end();
      }
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...base });
    res.end(req.method === 'HEAD' ? undefined : json);
  }

  function sendError(req, res, err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    const code = err.code || { 400: 'bad_request', 413: 'too_large' }[status] || 'server_error';
    const message = status === 500 ? 'Server error.' : err.message;
    write(req, res, status, { error: { code, message } }, err.headers);
  }

  async function handle(req, res, url) {
    req.apiUrl = url;
    try {
      const rel = url.pathname.slice(BASE.length) || '/';
      let match = null;
      let params = {};
      for (const r of routes) {
        const m = rel.match(r.re);
        if (m) {
          match = r;
          try {
            params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
          } catch {
            throw new ApiError(400, 'bad_request', 'Malformed URL.');
          }
          break;
        }
      }
      if (!match) throw notFound('Endpoint');
      const handler = match.handlers[req.method];
      if (!handler) {
        throw Object.assign(new ApiError(405, 'method_not_allowed', `Use ${match.allow} on this URL.`), { headers: { Allow: match.allow } });
      }
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'];
        const type = String(req.headers['content-type'] || '');
        if (hasBody && !/^application\/json\b/i.test(type)) {
          throw new ApiError(415, 'unsupported_media_type', 'Send the request body as application/json.');
        }
      }
      req.apiUser = await currentUser(req);
      const result = await handler({ req, url, params, user: req.apiUser });
      write(req, res, result.status || 200, result.body, result.headers);
    } catch (err) {
      if (!res.headersSent) sendError(req, res, err);
      else res.end();
    }
  }

  // For tests: every route and its methods.
  handle.routes = routes.map((r) => ({ pattern: r.pattern, methods: Object.keys(r.handlers).filter((m) => m !== 'HEAD') }));
  return handle;
}

module.exports = { createApiV1, ApiError };
