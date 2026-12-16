// Tiny JSON-file data store, used locally and by the single-server setup.
// lib/dynamo-store.js has the same methods for DynamoDB (used on AWS Lambda).
// Callers always `await` these methods, so either store works.

const fs = require('node:fs');
const path = require('node:path');

// Practice days use the server's local calendar date (YYYY-MM-DD).
function localDate(ms = Date.now()) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

class Store {
  constructor(file) {
    this.file = file;
    this.data = { users: {}, sessions: {}, progress: {}, practiceDays: {}, passwordResets: {} };
    if (fs.existsSync(file)) {
      this.data = { ...this.data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    }
    this.pruneSessions();
    this.pruneResets();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file); // atomic replace
  }

  // ----- users -----
  key(username) {
    return username.toLowerCase();
  }

  getUser(username) {
    return this.data.users[this.key(username)] || null;
  }

  // Refuses a taken username or email (409), like the DynamoDB store does.
  createUser(username, { salt, hash }, email = null) {
    if (this.getUser(username)) throw conflict('username_taken', 'That username is taken.');
    if (email && this.userByEmail(email)) throw conflict('email_taken', 'That email is already used by another account.');
    this.data.users[this.key(username)] = { username, email, salt, hash, createdAt: new Date().toISOString() };
    this.save();
  }

  // Emails are matched without regard to case or surrounding spaces.
  static emailKey(email) {
    return String(email || '').trim().toLowerCase();
  }

  userByEmail(email) {
    const k = Store.emailKey(email);
    if (!k) return null;
    return Object.values(this.data.users).find((u) => u.email && Store.emailKey(u.email) === k) || null;
  }

  setEmail(username, email) {
    this.getUser(username).email = email;
    this.save();
  }

  // The player's own profile (lib/player-profile.js checks it first).
  setProfile(username, profile) {
    Object.assign(this.getUser(username), { profile, profileUpdatedAt: new Date().toISOString() });
    this.save();
  }

  setPassword(username, { salt, hash }) {
    Object.assign(this.getUser(username), { salt, hash, passwordChangedAt: new Date().toISOString() });
    this.save();
  }

  // ----- sessions -----
  createSession(token, username, days) {
    this.data.sessions[token] = { username: this.getUser(username).username, expires: Date.now() + days * 86400000 };
    this.save();
  }

  userForSession(token) {
    const s = this.data.sessions[token];
    if (!s) return null;
    if (s.expires < Date.now()) {
      delete this.data.sessions[token];
      this.save();
      return null;
    }
    return s.username;
  }

  deleteSession(token) {
    delete this.data.sessions[token];
    this.save();
  }

  // Signs a user out everywhere, optionally keeping one session (the one making the change).
  deleteSessionsFor(username, keepToken = null) {
    const k = this.key(username);
    for (const [t, s] of Object.entries(this.data.sessions)) {
      if (this.key(s.username) === k && t !== keepToken) delete this.data.sessions[t];
    }
    this.save();
  }

  // ----- password resets -----
  // Only a SHA-256 hash of each reset token is stored, so a leaked data file
  // can't be used to reset anyone's password. A new request replaces older ones.
  createReset(username, tokenHash, minutes) {
    this.deleteResetsFor(username, false);
    this.data.passwordResets[tokenHash] = { username: this.getUser(username).username, expires: Date.now() + minutes * 60000 };
    this.save();
  }

  // Returns the username for a valid token and uses it up; null if unknown or expired.
  takeReset(tokenHash) {
    const r = this.data.passwordResets[tokenHash];
    if (!r) return null;
    delete this.data.passwordResets[tokenHash];
    this.save();
    return r.expires >= Date.now() && this.getUser(r.username) ? r.username : null;
  }

  deleteResetsFor(username, save = true) {
    const k = this.key(username);
    for (const [t, r] of Object.entries(this.data.passwordResets)) if (this.key(r.username) === k) delete this.data.passwordResets[t];
    if (save) this.save();
  }

  // Counts one use of something limited (like a question to the bot) and returns the
  // count so far. Counters expire after ttlSeconds; put the day in the key for daily limits.
  countHit(name, ttlSeconds) {
    const now = Date.now();
    const hits = (this.data.hits ||= {});
    for (const [k, h] of Object.entries(hits)) if (h.expires < now) delete hits[k];
    const h = (hits[name] ||= { count: 0, expires: now + ttlSeconds * 1000 });
    h.count++;
    this.save();
    return h.count;
  }

  // Messages from would-be advertisers (the #/advertise form). Kept so none are lost
  // even when they can't be emailed.
  saveAdInquiry(inquiry) {
    (this.data.adInquiries ||= []).push(inquiry);
    this.save();
  }

  // ----- member-made courses (lib/member-courses.js) -----
  getMemberCourse(id) {
    const c = (this.data.memberCourses || {})[id];
    return c ? structuredClone(c) : null;
  }

  // Newest-edited first.
  listMemberCourses(username) {
    const k = this.key(username);
    return Object.values(this.data.memberCourses || {})
      .filter((c) => this.key(c.owner) === k)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map((c) => structuredClone(c));
  }

  saveMemberCourse(course) {
    (this.data.memberCourses ||= {})[course.id] = structuredClone(course);
    this.save();
  }

  deleteMemberCourse(id) {
    if (this.data.memberCourses) delete this.data.memberCourses[id];
    this.save();
  }

  // ----- Replay lab (lib/replays.js) -----
  // A replay holds its whole track (a few hundred KB at most); notes are kept apart.
  getReplay(id) {
    const r = (this.data.replays || {})[id];
    return r ? structuredClone(r) : null;
  }

  // Newest first, without the track.
  listReplays(username) {
    const k = this.key(username);
    return Object.values(this.data.replays || {})
      .filter((r) => this.key(r.owner) === k)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map(({ track, ...r }) => structuredClone(r));
  }

  saveReplay(replay) {
    (this.data.replays ||= {})[replay.id] = structuredClone(replay);
    this.save();
  }

  deleteReplay(id) {
    if (this.data.replays) delete this.data.replays[id];
    if (this.data.replayNotes) delete this.data.replayNotes[id];
    this.save();
  }

  getReplayNotes(id) {
    const n = (this.data.replayNotes || {})[id];
    return n ? structuredClone(n) : null;
  }

  saveReplayNotes(id, doc) {
    (this.data.replayNotes ||= {})[id] = structuredClone(doc);
    this.save();
  }

  // ----- messages between members (lib/api-v1.js, /users/me/conversations) -----
  // A conversation between two members is keyed by both names, lowercased and sorted:
  // "ann|bob". It holds its status (pending until the other person accepts),
  // who asked, per-person unread counts and a preview of the last message.
  getConversation(key) {
    const c = (this.data.conversations || {})[key];
    return c ? structuredClone(c) : null;
  }

  // Every conversation this member is in, newest activity first.
  listConversations(username) {
    const k = this.key(username);
    return Object.values(this.data.conversations || {})
      .filter((c) => c.members.includes(k))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map((c) => structuredClone(c));
  }

  saveConversation(conv) {
    (this.data.conversations ||= {})[conv.key] = structuredClone(conv);
    this.save();
  }

  deleteConversation(key) {
    if (this.data.conversations) delete this.data.conversations[key];
    if (this.data.messages) delete this.data.messages[key];
    this.save();
  }

  // Someone left a group: listing goes by members, so nothing else to do here.
  unlinkConversation() {}

  addMessage(key, message) {
    ((this.data.messages ||= {})[key] ||= []).push(structuredClone(message));
    this.save();
  }

  // Oldest first.
  listMessages(key) {
    return structuredClone((this.data.messages || {})[key] || []);
  }

  // ----- blocks and reports -----
  setBlock(username, other, blocked) {
    const k = this.key(username);
    const list = new Set((this.data.blocks ||= {})[k] || []);
    if (blocked) list.add(this.key(other));
    else list.delete(this.key(other));
    this.data.blocks[k] = [...list];
    this.save();
  }

  // Lowercased names this member has blocked.
  listBlocks(username) {
    return [...((this.data.blocks || {})[this.key(username)] || [])];
  }

  saveReport(report) {
    (this.data.reports ||= []).push(report);
    this.save();
  }

  // ----- Discord links -----
  // discord: { id, username, globalName, linkedAt }. One Discord account per member;
  // linking an account that another member already linked is refused (409).
  getDiscord(username) {
    const d = (this.data.discord || {})[this.key(username)];
    return d ? { ...d } : null;
  }

  setDiscord(username, discord) {
    const k = this.key(username);
    const all = (this.data.discord ||= {});
    if (discord) {
      const owner = Object.entries(all).find(([name, d]) => d.id === discord.id && name !== k);
      if (owner) throw conflict('discord_taken', 'That Discord account is already connected to another RL Reps account.');
      all[k] = { ...discord };
    } else {
      delete all[k];
    }
    this.save();
  }

  // The member whose verified Discord account has this Discord username (any case), or null.
  findByDiscordName(discordName) {
    const n = String(discordName).toLowerCase();
    const hit = Object.entries(this.data.discord || {}).find(([, d]) => d.username.toLowerCase() === n);
    return hit ? hit[0] : null;
  }

  // ----- friends -----
  // A friendship between two members is keyed like a conversation ("ann|bob"):
  // { key, members, names, status: 'pending' | 'accepted', requestedBy, createdAt, acceptedAt }.
  getFriendship(key) {
    const f = (this.data.friends || {})[key];
    return f ? structuredClone(f) : null;
  }

  listFriendships(username) {
    const k = this.key(username);
    return Object.values(this.data.friends || {}).filter((f) => f.members.includes(k)).map((f) => structuredClone(f));
  }

  saveFriendship(f) {
    (this.data.friends ||= {})[f.key] = structuredClone(f);
    this.save();
  }

  deleteFriendship(key) {
    if (this.data.friends) delete this.data.friends[key];
    this.save();
  }

  pruneResets() {
    const now = Date.now();
    for (const [t, r] of Object.entries(this.data.passwordResets)) if (r.expires < now) delete this.data.passwordResets[t];
  }

  pruneSessions() {
    const now = Date.now();
    for (const [t, s] of Object.entries(this.data.sessions)) if (s.expires < now) delete this.data.sessions[t];
  }

  // ----- progress -----
  completedUnits(username, courseId) {
    return this.data.progress[this.key(username)]?.[courseId] || {};
  }

  // Every completed lesson: { courseId: { unitId: completedAt } } (a copy).
  allProgress(username) {
    const p = this.data.progress[this.key(username)] || {};
    return Object.fromEntries(Object.entries(p).map(([c, units]) => [c, { ...units }]));
  }

  setProgress(username, courseId, unitId, completed) {
    const k = this.key(username);
    const userProgress = (this.data.progress[k] ||= {});
    const course = (userProgress[courseId] ||= {});
    if (completed) {
      course[unitId] = new Date().toISOString();
      const days = (this.data.practiceDays[k] ||= []);
      const today = localDate();
      if (!days.includes(today)) days.push(today);
    } else {
      delete course[unitId];
    }
    this.save();
  }

  streak(username) {
    return streakFrom(this.data.practiceDays[this.key(username)] || []);
  }

  lastActivity(username, courses) {
    return lastActivityFrom(this.data.progress[this.key(username)] || {}, courses);
  }
}

// ----- shared by both stores -----

// Consecutive practice days ending today (or yesterday, so a streak
// isn't shown as broken before the user has practiced today).
function streakFrom(practiceDays) {
  const days = new Set(practiceDays);
  const cursor = new Date();
  if (!days.has(localDate(cursor))) cursor.setDate(cursor.getDate() - 1);
  let count = 0;
  while (days.has(localDate(cursor))) {
    count++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { days: count, practicedToday: days.has(localDate()) };
}

// The most recently touched course with its next unfinished unit.
// userProgress: { courseId: { unitId: completedAt } }
function lastActivityFrom(userProgress, courses) {
  let best = null;
  for (const [courseId, units] of Object.entries(userProgress)) {
    const course = courses.byId[courseId];
    if (!course) continue;
    for (const ts of Object.values(units)) if (!best || ts > best.ts) best = { ts, course };
  }
  if (!best) return null;
  const done = userProgress[best.course.id];
  const next = best.course.units.find((u) => !done[u.id]);
  return {
    courseId: best.course.id,
    courseTitle: best.course.title,
    nextUnitId: next ? next.id : null,
    nextUnitTitle: next ? next.title : null,
    finished: !next,
  };
}

const conflict = (code, message) => Object.assign(new Error(message), { status: 409, code });

module.exports = { Store, localDate, streakFrom, lastActivityFrom, conflict };
