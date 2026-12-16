// Accounts, sessions, progress and reset links in one DynamoDB table.
// Same methods as lib/store.js (the JSON file store); every method is async.
//
// Table: partition key "pk" (string), sort key "sk" (string), TTL attribute "ttl".
//
//   pk                      sk                          what
//   USER#<name>             PROFILE                     username, email, salt, hash, createdAt, profileJson (the player's own profile as JSON), profileUpdatedAt
//   EMAIL#<email>           EMAIL                       username   (keeps emails unique)
//   SESSION#<token>         SESSION                     username, expires, ttl
//   USER#<name>             SESSION#<token>             ttl        (to sign a user out everywhere)
//   USER#<name>             PROGRESS#<course>#<unit>    courseId, unitId, completedAt
//   USER#<name>             DAY#<yyyy-mm-dd>            a day with practice (for streaks)
//   RESET#<sha256>          RESET                       username, expires, ttl
//   USER#<name>             RESET#<sha256>              ttl
//   HIT#<name>              HIT                         n, ttl     (usage counters, e.g. bot questions per day)
//   ADINQ#<createdAt>#<id>  ADINQ                       name, email, company, message, createdAt, ttl (advertiser messages, kept 2 years)
//   MCOURSE#<id>            MCOURSE                     owner, updatedAt, data (the whole member-made course as JSON)
//   USER#<name>             MCOURSE#<id>                updatedAt  (to list a member's own courses)
//   REPLAY#<id>             REPLAY                      owner, data (a Replay lab replay as JSON, without its track)
//   REPLAY#<id>             TRACK#<n>                   part (the track in 300 KB pieces: an item holds 400 KB at most)
//   REPLAY#<id>             NOTES                       data (its notes and drawings as JSON)
//   USER#<name>             REPLAY#<id>                 data (the replay without its track, to list a member's replays)
//   CONV#<a|b>              CONV                        data (the conversation as JSON: members, status, unread, last message)
//   USER#<name>             CONV#<a|b>                  updatedAt  (to list a member's conversations)
//   CONV#<a|b>              MSG#<createdAt>#<id>        data (one message as JSON)
//   USER#<name>             BLOCK#<other>               (this member blocked <other>)
//   REPORT#<createdAt>#<id> REPORT                      data (a member's report about another), ttl (2 years)
//   USER#<name>             DISCORD                     id, username, globalName, linkedAt (their verified Discord account)
//   DISCORD#<discordId>     DISCORD                     owner (keeps one RL Reps account per Discord account)
//   DISCORDNAME#<name>      DISCORDNAME                 owner (find a member by their Discord username)
//   FRIEND#<a|b>            FRIEND                      data (the friendship as JSON: members, status, who asked)
//   USER#<name>             FRIEND#<a|b>                (to list a member's friends and requests)
//
// <name> and <email> are lowercased, matching the file store's rules.

const { createDynamo, marshal, unmarshal } = require('./dynamo');
const { localDate, streakFrom, lastActivityFrom, conflict } = require('./store');

const key = (username) => String(username).toLowerCase();
const emailKey = (email) => String(email || '').trim().toLowerCase();
const REPLAY_PART = 300000; // characters of a replay's track per DynamoDB item
const ttlFrom = (expiresMs) => Math.ceil(expiresMs / 1000) + 86400; // DynamoDB removes it a day after expiry

class DynamoStore {
  constructor({ table = process.env.TABLE_NAME, ...clientOptions } = {}) {
    if (!table) throw new Error('DynamoStore needs a table name (TABLE_NAME).');
    this.table = table;
    this.db = createDynamo(clientOptions);
  }

  // ----- low-level helpers -----
  async get(pk, sk) {
    const r = await this.db.call('GetItem', { TableName: this.table, Key: marshal({ pk, sk }), ConsistentRead: true });
    return unmarshal(r.Item);
  }

  put(item, condition) {
    return this.db.call('PutItem', { TableName: this.table, Item: marshal(item), ...(condition ? { ConditionExpression: condition } : {}) });
  }

  del(pk, sk) {
    return this.db.call('DeleteItem', { TableName: this.table, Key: marshal({ pk, sk }) });
  }

  query(pk, prefix) {
    return this.db.queryAll({
      TableName: this.table,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
      ExpressionAttributeValues: marshal({ ':pk': pk, ':p': prefix }),
      ConsistentRead: true,
    });
  }

  transact(items) {
    return this.db.call('TransactWriteItems', { TransactItems: items });
  }

  // ----- users -----
  async getUser(username) {
    const u = await this.get(`USER#${key(username)}`, 'PROFILE');
    if (!u) return null;
    const { pk, sk, profileJson, ...user } = u;
    return { email: null, ...user, profile: profileJson ? JSON.parse(profileJson) : null };
  }

  async userByEmail(email) {
    const k = emailKey(email);
    if (!k) return null;
    const e = await this.get(`EMAIL#${k}`, 'EMAIL');
    return e ? this.getUser(e.username) : null;
  }

  // Refuses a taken username or email (409), even if two sign-ups race.
  async createUser(username, { salt, hash }, email = null) {
    const items = [{
      Put: {
        TableName: this.table,
        Item: marshal({ pk: `USER#${key(username)}`, sk: 'PROFILE', username, email, salt, hash, createdAt: new Date().toISOString() }),
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    }];
    if (email) {
      items.push({
        Put: {
          TableName: this.table,
          Item: marshal({ pk: `EMAIL#${emailKey(email)}`, sk: 'EMAIL', username }),
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      });
    }
    try {
      await this.transact(items);
    } catch (err) {
      const reasons = (err.data && err.data.CancellationReasons) || [];
      if (reasons[0] && reasons[0].Code === 'ConditionalCheckFailed') throw conflict('username_taken', 'That username is taken.');
      if (reasons[1] && reasons[1].Code === 'ConditionalCheckFailed') throw conflict('email_taken', 'That email is already used by another account.');
      throw err;
    }
  }

  // The player's own profile (lib/player-profile.js checks it first), kept as JSON text.
  async setProfile(username, profile) {
    await this.db.call('UpdateItem', {
      TableName: this.table,
      Key: marshal({ pk: `USER#${key(username)}`, sk: 'PROFILE' }),
      UpdateExpression: 'SET profileJson = :p, profileUpdatedAt = :u',
      ExpressionAttributeValues: marshal({ ':p': JSON.stringify(profile), ':u': new Date().toISOString() }),
    });
  }

  async setEmail(username, email) {
    const user = await this.getUser(username);
    const items = [
      {
        Put: {
          TableName: this.table,
          Item: marshal({ pk: `EMAIL#${emailKey(email)}`, sk: 'EMAIL', username: user.username }),
          ConditionExpression: 'attribute_not_exists(pk) OR username = :u',
          ExpressionAttributeValues: marshal({ ':u': user.username }),
        },
      },
      {
        Update: {
          TableName: this.table,
          Key: marshal({ pk: `USER#${key(username)}`, sk: 'PROFILE' }),
          UpdateExpression: 'SET email = :e',
          ExpressionAttributeValues: marshal({ ':e': email }),
        },
      },
    ];
    if (user.email && emailKey(user.email) !== emailKey(email)) {
      items.push({ Delete: { TableName: this.table, Key: marshal({ pk: `EMAIL#${emailKey(user.email)}`, sk: 'EMAIL' }) } });
    }
    try {
      await this.transact(items);
    } catch (err) {
      const reasons = (err.data && err.data.CancellationReasons) || [];
      if (reasons[0] && reasons[0].Code === 'ConditionalCheckFailed') throw conflict('email_taken', 'That email is already used by another account.');
      throw err;
    }
  }

  async setPassword(username, { salt, hash }) {
    await this.db.call('UpdateItem', {
      TableName: this.table,
      Key: marshal({ pk: `USER#${key(username)}`, sk: 'PROFILE' }),
      UpdateExpression: 'SET salt = :s, hash = :h, passwordChangedAt = :t',
      ExpressionAttributeValues: marshal({ ':s': salt, ':h': hash, ':t': new Date().toISOString() }),
    });
  }

  // ----- sessions -----
  async createSession(token, username, days) {
    const user = await this.getUser(username);
    const expires = Date.now() + days * 86400000;
    await this.transact([
      { Put: { TableName: this.table, Item: marshal({ pk: `SESSION#${token}`, sk: 'SESSION', username: user.username, expires, ttl: ttlFrom(expires) }) } },
      { Put: { TableName: this.table, Item: marshal({ pk: `USER#${key(username)}`, sk: `SESSION#${token}`, ttl: ttlFrom(expires) }) } },
    ]);
  }

  async userForSession(token) {
    const s = await this.get(`SESSION#${token}`, 'SESSION');
    if (!s) return null;
    if (s.expires < Date.now()) {
      await this.deleteSession(token);
      return null;
    }
    return s.username;
  }

  async deleteSession(token) {
    const s = await this.get(`SESSION#${token}`, 'SESSION');
    await this.del(`SESSION#${token}`, 'SESSION');
    if (s) await this.del(`USER#${key(s.username)}`, `SESSION#${token}`);
  }

  // Signs a user out everywhere, optionally keeping one session (the one making the change).
  async deleteSessionsFor(username, keepToken = null) {
    const rows = await this.query(`USER#${key(username)}`, 'SESSION#');
    for (const row of rows) {
      const token = row.sk.slice('SESSION#'.length);
      if (token === keepToken) continue;
      await this.del(`SESSION#${token}`, 'SESSION');
      await this.del(row.pk, row.sk);
    }
  }

  // ----- password resets -----
  // A new request replaces older ones. Only the token's SHA-256 is stored.
  async createReset(username, tokenHash, minutes) {
    const user = await this.getUser(username);
    await this.deleteResetsFor(username);
    const expires = Date.now() + minutes * 60000;
    await this.transact([
      { Put: { TableName: this.table, Item: marshal({ pk: `RESET#${tokenHash}`, sk: 'RESET', username: user.username, expires, ttl: ttlFrom(expires) }) } },
      { Put: { TableName: this.table, Item: marshal({ pk: `USER#${key(username)}`, sk: `RESET#${tokenHash}`, ttl: ttlFrom(expires) }) } },
    ]);
  }

  // Returns the username for a valid token and uses it up; null if unknown or expired.
  // The delete returns the old item, so a token can't be used twice even at the same moment.
  async takeReset(tokenHash) {
    const r = await this.db.call('DeleteItem', {
      TableName: this.table,
      Key: marshal({ pk: `RESET#${tokenHash}`, sk: 'RESET' }),
      ReturnValues: 'ALL_OLD',
    });
    const reset = unmarshal(r.Attributes);
    if (!reset) return null;
    await this.del(`USER#${key(reset.username)}`, `RESET#${tokenHash}`);
    return reset.expires >= Date.now() && (await this.getUser(reset.username)) ? reset.username : null;
  }

  // Counts one use of something limited and returns the count so far (see lib/store.js).
  async countHit(name, ttlSeconds) {
    const r = await this.db.call('UpdateItem', {
      TableName: this.table,
      Key: marshal({ pk: `HIT#${name}`, sk: 'HIT' }),
      UpdateExpression: 'ADD #n :one SET #t = if_not_exists(#t, :ttl)', // "ttl" is a reserved word
      ExpressionAttributeNames: { '#n': 'n', '#t': 'ttl' },
      ExpressionAttributeValues: marshal({ ':one': 1, ':ttl': Math.ceil(Date.now() / 1000) + ttlSeconds }),
      ReturnValues: 'UPDATED_NEW',
    });
    return Number(unmarshal(r.Attributes).n);
  }

  async saveAdInquiry(inquiry) {
    await this.put({ pk: `ADINQ#${inquiry.createdAt}#${inquiry.id}`, sk: 'ADINQ', ...inquiry, ttl: Math.ceil(Date.now() / 1000) + 2 * 365 * 86400 });
  }

  // ----- member-made courses (lib/member-courses.js) -----
  async getMemberCourse(id) {
    const item = await this.get(`MCOURSE#${id}`, 'MCOURSE');
    return item ? JSON.parse(item.data) : null;
  }

  // Newest-edited first.
  async listMemberCourses(username) {
    const rows = await this.query(`USER#${key(username)}`, 'MCOURSE#');
    const list = await Promise.all(rows.map((r) => this.getMemberCourse(r.sk.slice('MCOURSE#'.length))));
    return list.filter(Boolean).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  async saveMemberCourse(course) {
    await this.transact([
      { Put: { TableName: this.table, Item: marshal({ pk: `MCOURSE#${course.id}`, sk: 'MCOURSE', owner: course.owner, updatedAt: course.updatedAt, data: JSON.stringify(course) }) } },
      { Put: { TableName: this.table, Item: marshal({ pk: `USER#${key(course.owner)}`, sk: `MCOURSE#${course.id}`, updatedAt: course.updatedAt }) } },
    ]);
  }

  async deleteMemberCourse(id) {
    const course = await this.getMemberCourse(id);
    if (!course) return;
    await this.transact([
      { Delete: { TableName: this.table, Key: marshal({ pk: `MCOURSE#${id}`, sk: 'MCOURSE' }) } },
      { Delete: { TableName: this.table, Key: marshal({ pk: `USER#${key(course.owner)}`, sk: `MCOURSE#${id}` }) } },
    ]);
  }

  // ----- Replay lab (lib/replays.js) -----
  async getReplay(id) {
    const item = await this.get(`REPLAY#${id}`, 'REPLAY');
    if (!item) return null;
    const { trackParts, ...replay } = JSON.parse(item.data);
    if (trackParts) {
      const parts = await this.query(`REPLAY#${id}`, 'TRACK#');
      replay.track = parts.sort((a, b) => Number(a.sk.slice(6)) - Number(b.sk.slice(6))).map((p) => p.part).join('');
    }
    return replay;
  }

  // Newest first, without the track (read from the small list rows).
  async listReplays(username) {
    const rows = await this.query(`USER#${key(username)}`, 'REPLAY#');
    return rows.map((r) => JSON.parse(r.data)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async saveReplay(replay) {
    const { track, ...listed } = replay;
    const parts = [];
    for (let i = 0; i < track.length; i += REPLAY_PART) parts.push(track.slice(i, i + REPLAY_PART));
    const old = await this.get(`REPLAY#${replay.id}`, 'REPLAY');
    const oldParts = old ? JSON.parse(old.data).trackParts || 0 : 0;
    const put = (item) => ({ Put: { TableName: this.table, Item: marshal(item) } });
    await this.transact([
      put({ pk: `REPLAY#${replay.id}`, sk: 'REPLAY', owner: replay.owner, data: JSON.stringify({ ...listed, trackParts: parts.length }) }),
      put({ pk: `USER#${key(replay.owner)}`, sk: `REPLAY#${replay.id}`, data: JSON.stringify(listed) }),
      ...parts.map((part, i) => put({ pk: `REPLAY#${replay.id}`, sk: `TRACK#${i}`, part })),
      ...Array.from({ length: Math.max(0, oldParts - parts.length) }, (_, k) => ({ Delete: { TableName: this.table, Key: marshal({ pk: `REPLAY#${replay.id}`, sk: `TRACK#${parts.length + k}` }) } })),
    ]);
  }

  async deleteReplay(id) {
    const replay = await this.getReplay(id);
    if (!replay) return;
    const parts = Math.ceil(replay.track.length / REPLAY_PART);
    await this.transact([
      { Delete: { TableName: this.table, Key: marshal({ pk: `REPLAY#${id}`, sk: 'REPLAY' }) } },
      { Delete: { TableName: this.table, Key: marshal({ pk: `REPLAY#${id}`, sk: 'NOTES' }) } },
      ...Array.from({ length: parts }, (_, i) => ({ Delete: { TableName: this.table, Key: marshal({ pk: `REPLAY#${id}`, sk: `TRACK#${i}` }) } })),
      { Delete: { TableName: this.table, Key: marshal({ pk: `USER#${key(replay.owner)}`, sk: `REPLAY#${id}` }) } },
    ]);
  }

  async getReplayNotes(id) {
    const item = await this.get(`REPLAY#${id}`, 'NOTES');
    return item ? JSON.parse(item.data) : null;
  }

  async saveReplayNotes(id, doc) {
    await this.put({ pk: `REPLAY#${id}`, sk: 'NOTES', data: JSON.stringify(doc) });
  }

  // ----- messages between members -----
  async getConversation(convKey) {
    const item = await this.get(`CONV#${convKey}`, 'CONV');
    return item ? JSON.parse(item.data) : null;
  }

  async listConversations(username) {
    const rows = await this.query(`USER#${key(username)}`, 'CONV#');
    const list = await Promise.all(rows.map((r) => this.getConversation(r.sk.slice('CONV#'.length))));
    return list.filter(Boolean).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  async saveConversation(conv) {
    await this.transact([
      { Put: { TableName: this.table, Item: marshal({ pk: `CONV#${conv.key}`, sk: 'CONV', data: JSON.stringify(conv) }) } },
      ...conv.members.map((m) => ({ Put: { TableName: this.table, Item: marshal({ pk: `USER#${m}`, sk: `CONV#${conv.key}`, updatedAt: conv.updatedAt }) } })),
    ]);
  }

  async deleteConversation(convKey) {
    const conv = await this.getConversation(convKey);
    for (const row of await this.query(`CONV#${convKey}`, 'MSG#')) await this.del(row.pk, row.sk);
    await this.del(`CONV#${convKey}`, 'CONV');
    for (const m of conv ? conv.members : []) await this.del(`USER#${m}`, `CONV#${convKey}`);
  }

  // Someone left a group: drop it from their list.
  async unlinkConversation(convKey, username) {
    await this.del(`USER#${key(username)}`, `CONV#${convKey}`);
  }

  async addMessage(convKey, message) {
    await this.put({ pk: `CONV#${convKey}`, sk: `MSG#${message.createdAt}#${message.id}`, data: JSON.stringify(message) });
  }

  async listMessages(convKey) {
    return (await this.query(`CONV#${convKey}`, 'MSG#')).map((r) => JSON.parse(r.data));
  }

  // ----- blocks and reports -----
  async setBlock(username, other, blocked) {
    const pk = `USER#${key(username)}`;
    const sk = `BLOCK#${key(other)}`;
    if (blocked) await this.put({ pk, sk });
    else await this.del(pk, sk);
  }

  async listBlocks(username) {
    return (await this.query(`USER#${key(username)}`, 'BLOCK#')).map((r) => r.sk.slice('BLOCK#'.length));
  }

  async saveReport(report) {
    await this.put({ pk: `REPORT#${report.createdAt}#${report.id}`, sk: 'REPORT', data: JSON.stringify(report), ttl: Math.ceil(Date.now() / 1000) + 2 * 365 * 86400 });
  }

  // ----- Discord links -----
  async getDiscord(username) {
    const item = await this.get(`USER#${key(username)}`, 'DISCORD');
    return item ? { id: item.id, username: item.username, globalName: item.globalName, linkedAt: item.linkedAt } : null;
  }

  async setDiscord(username, discord) {
    const k = key(username);
    const old = await this.getDiscord(username);
    if (!discord) {
      if (old) await this.transact([
        { Delete: { TableName: this.table, Key: marshal({ pk: `USER#${k}`, sk: 'DISCORD' }) } },
        { Delete: { TableName: this.table, Key: marshal({ pk: `DISCORD#${old.id}`, sk: 'DISCORD' }) } },
        { Delete: { TableName: this.table, Key: marshal({ pk: `DISCORDNAME#${old.username.toLowerCase()}`, sk: 'DISCORDNAME' }) } },
      ]);
      return;
    }
    const ops = [
      { Put: { TableName: this.table, Item: marshal({ pk: `DISCORD#${discord.id}`, sk: 'DISCORD', owner: k }), ConditionExpression: 'attribute_not_exists(pk) OR #owner = :o', ExpressionAttributeNames: { '#owner': 'owner' }, ExpressionAttributeValues: marshal({ ':o': k }) } },
      { Put: { TableName: this.table, Item: marshal({ pk: `USER#${k}`, sk: 'DISCORD', ...discord }) } },
      { Put: { TableName: this.table, Item: marshal({ pk: `DISCORDNAME#${discord.username.toLowerCase()}`, sk: 'DISCORDNAME', owner: k }) } },
    ];
    if (old && old.id !== discord.id) ops.push({ Delete: { TableName: this.table, Key: marshal({ pk: `DISCORD#${old.id}`, sk: 'DISCORD' }) } });
    if (old && old.username.toLowerCase() !== discord.username.toLowerCase()) ops.push({ Delete: { TableName: this.table, Key: marshal({ pk: `DISCORDNAME#${old.username.toLowerCase()}`, sk: 'DISCORDNAME' }) } });
    try {
      await this.transact(ops);
    } catch (err) {
      if (err.type === 'TransactionCanceledException') throw conflict('discord_taken', 'That Discord account is already connected to another RL Reps account.');
      throw err;
    }
  }

  async findByDiscordName(discordName) {
    const item = await this.get(`DISCORDNAME#${String(discordName).toLowerCase()}`, 'DISCORDNAME');
    return item ? item.owner : null;
  }

  // ----- friends -----
  async getFriendship(fkey) {
    const item = await this.get(`FRIEND#${fkey}`, 'FRIEND');
    return item ? JSON.parse(item.data) : null;
  }

  async listFriendships(username) {
    const rows = await this.query(`USER#${key(username)}`, 'FRIEND#');
    return (await Promise.all(rows.map((r) => this.getFriendship(r.sk.slice('FRIEND#'.length))))).filter(Boolean);
  }

  async saveFriendship(f) {
    await this.transact([
      { Put: { TableName: this.table, Item: marshal({ pk: `FRIEND#${f.key}`, sk: 'FRIEND', data: JSON.stringify(f) }) } },
      ...f.members.map((m) => ({ Put: { TableName: this.table, Item: marshal({ pk: `USER#${m}`, sk: `FRIEND#${f.key}` }) } })),
    ]);
  }

  async deleteFriendship(fkey) {
    const f = await this.getFriendship(fkey);
    await this.transact([
      { Delete: { TableName: this.table, Key: marshal({ pk: `FRIEND#${fkey}`, sk: 'FRIEND' }) } },
      ...(f ? f.members : []).map((m) => ({ Delete: { TableName: this.table, Key: marshal({ pk: `USER#${m}`, sk: `FRIEND#${fkey}` }) } })),
    ]);
  }

  async deleteResetsFor(username) {
    const rows = await this.query(`USER#${key(username)}`, 'RESET#');
    for (const row of rows) {
      await this.del(`RESET#${row.sk.slice('RESET#'.length)}`, 'RESET');
      await this.del(row.pk, row.sk);
    }
  }

  // ----- progress -----
  async allProgress(username) {
    const rows = await this.query(`USER#${key(username)}`, 'PROGRESS#');
    const out = {};
    for (const r of rows) (out[r.courseId] ||= {})[r.unitId] = r.completedAt;
    return out;
  }

  async completedUnits(username, courseId) {
    return (await this.allProgress(username))[courseId] || {};
  }

  async setProgress(username, courseId, unitId, completed) {
    const pk = `USER#${key(username)}`;
    const sk = `PROGRESS#${courseId}#${unitId}`;
    if (!completed) return this.del(pk, sk);
    const today = localDate();
    await this.transact([
      { Put: { TableName: this.table, Item: marshal({ pk, sk, courseId, unitId, completedAt: new Date().toISOString() }) } },
      { Put: { TableName: this.table, Item: marshal({ pk, sk: `DAY#${today}`, day: today }) } },
    ]);
  }

  async streak(username) {
    const rows = await this.query(`USER#${key(username)}`, 'DAY#');
    return streakFrom(rows.map((r) => r.sk.slice('DAY#'.length)));
  }

  async lastActivity(username, courses) {
    return lastActivityFrom(await this.allProgress(username), courses);
  }

  // ----- moving existing accounts in -----
  // Copies everything from a JSON file store's data (lib/store.js format).
  // Expired sessions and reset links are skipped. Safe to run twice.
  async importFrom(data) {
    const counts = { users: 0, sessions: 0, progress: 0, days: 0, skipped: 0 };
    const now = Date.now();
    const put = (item) => this.put(item);
    for (const u of Object.values(data.users || {})) {
      await put({ pk: `USER#${key(u.username)}`, sk: 'PROFILE', username: u.username, email: u.email || null, salt: u.salt, hash: u.hash, createdAt: u.createdAt, passwordChangedAt: u.passwordChangedAt });
      if (u.email) await put({ pk: `EMAIL#${emailKey(u.email)}`, sk: 'EMAIL', username: u.username });
      counts.users++;
    }
    for (const [token, s] of Object.entries(data.sessions || {})) {
      if (s.expires < now) { counts.skipped++; continue; }
      await put({ pk: `SESSION#${token}`, sk: 'SESSION', username: s.username, expires: s.expires, ttl: ttlFrom(s.expires) });
      await put({ pk: `USER#${key(s.username)}`, sk: `SESSION#${token}`, ttl: ttlFrom(s.expires) });
      counts.sessions++;
    }
    for (const [k, courses] of Object.entries(data.progress || {})) {
      for (const [courseId, units] of Object.entries(courses)) {
        for (const [unitId, completedAt] of Object.entries(units)) {
          await put({ pk: `USER#${k}`, sk: `PROGRESS#${courseId}#${unitId}`, courseId, unitId, completedAt });
          counts.progress++;
        }
      }
    }
    for (const [k, days] of Object.entries(data.practiceDays || {})) {
      for (const day of days) {
        await put({ pk: `USER#${k}`, sk: `DAY#${day}`, day });
        counts.days++;
      }
    }
    for (const [hash, r] of Object.entries(data.passwordResets || {})) {
      if (r.expires < now) { counts.skipped++; continue; }
      await put({ pk: `RESET#${hash}`, sk: 'RESET', username: r.username, expires: r.expires, ttl: ttlFrom(r.expires) });
      await put({ pk: `USER#${key(r.username)}`, sk: `RESET#${hash}`, ttl: ttlFrom(r.expires) });
    }
    return counts;
  }
}

module.exports = { DynamoStore };
