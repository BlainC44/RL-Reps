// Messages between members, public profiles, blocks, reports and Discord links.
// Routes are added to the v1 API (lib/api-v1.js):
//
//   GET    /api/v1/users/:username                          a member's public profile (their profile choices, practice stats, Discord, joined)
//   GET    /api/v1/profile-options                          the choices a profile can hold (ranks, goals, playstyle…)
//   GET    /api/v1/users/me/profile                         your profile choices
//   PUT    /api/v1/users/me/profile                         save them (lib/player-profile.js checks every field)
//   GET    /api/v1/users/me/conversations                   your chats and message requests
//   POST   /api/v1/users/me/conversations                   start one: { to, text, pack } (a message request)
//   GET    /api/v1/users/me/conversations/:username         one chat and its messages (marks it read); ?after= for new ones
//   PATCH  /api/v1/users/me/conversations/:username         accept a request: { status: "accepted" }
//   DELETE /api/v1/users/me/conversations/:username         decline or cancel a request
//   POST   /api/v1/users/me/conversations/:username/messages  send { text, pack: { code } }
//   GET    /api/v1/users/me/notifications                   small and cheap, checked every few seconds: unread counts,
//                                                           friend requests waiting, and a stamp that changes when anything does
//   GET    /api/v1/users/me/friends                         your friends, and friend requests both ways
//   PUT    /api/v1/users/me/friends/:username               send a friend request (or accept theirs)
//   DELETE /api/v1/users/me/friends/:username               unfriend, decline or cancel
//   GET    /api/v1/players?q=                               find a player by their exact RL Reps or Discord username
//   POST   /api/v1/users/me/groups                          start a group chat with friends: { name, members, text }
//   GET    /api/v1/users/me/groups/:groupId                 one group chat and its messages; ?after= for new ones
//   PATCH  /api/v1/users/me/groups/:groupId                 { name } rename, { add: [names] } add friends, { remove: [names] } (creator)
//   DELETE /api/v1/users/me/groups/:groupId                 leave the group
//   POST   /api/v1/users/me/groups/:groupId/messages        send { text, pack }
//   GET    /api/v1/users/me/blocks                          who you blocked
//   PUT    /api/v1/users/me/blocks/:username                block someone
//   DELETE /api/v1/users/me/blocks/:username                unblock
//   POST   /api/v1/reports                                  report a member (saved and emailed to the site owner)
//   GET    /api/v1/discord/connect                          go to Discord to connect your account (redirect)
//   GET    /api/v1/discord/callback                         Discord sends you back here (redirect to /account)
//   DELETE /api/v1/users/me/discord                         disconnect Discord
//
// Message requests: anyone signed in can send one first message. Nothing more can be
// sent until the other person accepts. Blocking stops messages both ways.
// Friends skip the request: a chat between friends opens straight away. Group chats
// are made of friends: you can only add people who are your friends (up to 10 in a group).

const crypto = require('node:crypto');

const PACK_CODE = /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/;
const LIMITS = { text: 1000, packName: 60, reportDetails: 1000, messagesShown: 200, groupName: 40, groupSize: 10, friends: 300 };
const DAILY = { messages: Number(process.env.MESSAGE_DAILY_LIMIT) || 400, requests: Number(process.env.MESSAGE_REQUEST_DAILY_LIMIT) || 20, reports: 10, friendRequests: 50, searches: 200, groups: 10 };
const GROUP_ID = /^[A-Za-z0-9_-]{10,16}$/;
const REPORT_REASONS = { spam: 'Spam', harassment: 'Harassment or bullying', inappropriate: 'Inappropriate content', scam: 'Scam or phishing', other: 'Something else' };
const STATE_COOKIE = 'rlreps_discord_state';

const convKey = (a, b) => [a.toLowerCase(), b.toLowerCase()].sort().join('|');

const { cleanProfile, profileOptions, rankTier, OPTIONS } = require('./player-profile');
const OPTION_LABEL = Object.fromEntries(Object.entries(OPTIONS).map(([k, o]) => [k, o.label]));
function messagingRoutes({ store, readJson, requireUser, ApiError, invalid, notFound, packs, BASE, mailer, clientIp, discord, courses }) {
  const day = () => new Date().toISOString().slice(0, 10);
  const lower = (s) => String(s).toLowerCase();
  const cantMessage = () => new ApiError(403, 'cant_message', 'You can\'t message this player.');

  async function findUser(name) {
    const record = /^[a-zA-Z0-9_-]{3,24}$/.test(String(name)) ? await store.getUser(name) : null;
    if (!record) throw notFound('Player');
    return record;
  }

  async function blockedEitherWay(a, b) {
    const [ab, ba] = await Promise.all([store.listBlocks(a), store.listBlocks(b)]);
    return ab.includes(lower(b)) || ba.includes(lower(a));
  }

  // A message's text and/or training pack, checked.
  function checkMessage(body) {
    const text = String(body.text ?? '').replace(/\r\n?/g, '\n').trim();
    if (text.length > LIMITS.text) throw invalid(`Keep messages to ${LIMITS.text} characters.`);
    let pack = null;
    if (body.pack) {
      const code = String(body.pack.code || '').trim().toUpperCase();
      if (!PACK_CODE.test(code)) throw invalid('A training pack code looks like 0A40-E21D-61C1-49C6.');
      const known = packs.get(code);
      const name = String(body.pack.name || '').trim().slice(0, LIMITS.packName);
      pack = known
        ? { code, name: known.name, creator: known.creator, difficulty: known.difficulty, onSite: true }
        : { code, name: name || 'Training pack', creator: null, difficulty: null, onSite: false };
    }
    if (!text && !pack) throw invalid('Write a message or attach a training pack.');
    return { text, pack };
  }

  async function countOrRefuse(name, limit, message) {
    if (await store.countHit(name, 2 * 86400) > limit) throw new ApiError(429, 'too_many_requests', message);
  }

  // What anyone sees on a player's page: their own profile choices, plus
  // practice stats from the site (lessons done, courses finished, streak).
  async function statsOf(username) {
    const [progress, streak] = await Promise.all([store.allProgress(username), store.streak(username)]);
    let lessonsDone = 0;
    let coursesFinished = 0;
    for (const [courseId, units] of Object.entries(progress)) {
      const course = courses && courses.byId[courseId];
      if (!course) continue;
      const done = course.units.filter((u) => units[u.id]).length;
      lessonsDone += done;
      if (done === course.units.length) coursesFinished += 1;
    }
    return { lessonsDone, coursesFinished, streak: streak.days };
  }

  async function profileOf(record) {
    const [d, stats] = await Promise.all([store.getDiscord(record.username), statsOf(record.username)]);
    const profile = Object.fromEntries(Object.entries(record.profile || {}).filter(([k]) => OPTIONS[k]));
    return {
      username: record.username,
      memberSince: record.createdAt ? record.createdAt.slice(0, 10) : null,
      profile: { ...profile, rankTier: profile.rank ? rankTier(profile.rank) : null },
      stats,
      discord: d ? { username: d.username, globalName: d.globalName || null, verified: true } : null,
      page: `/u/${record.username}`,
      href: `${BASE}/users/${record.username}`,
    };
  }

  // A conversation as one member sees it.
  function convView(c, me) {
    const k = lower(me);
    if (c.kind === 'group') {
      return {
        kind: 'group',
        id: c.id,
        name: c.name,
        members: c.members.map((m) => c.names[m]),
        createdBy: c.names[c.createdBy] || c.createdBy,
        status: 'accepted',
        unread: c.unread[k] || 0,
        last: c.last,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        page: `/messages/g/${c.id}`,
        href: `${BASE}/users/me/groups/${c.id}`,
      };
    }
    const other = c.members.find((m) => m !== k) || k;
    const status = c.status === 'accepted' ? 'accepted' : c.requestedBy === k ? 'request-sent' : 'request-received';
    return {
      kind: 'direct',
      with: c.names[other],
      status,
      unread: c.unread[k] || 0,
      last: c.last,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      page: `/messages/${c.names[other]}`,
      href: `${BASE}/users/me/conversations/${c.names[other]}`,
    };
  }

  async function myConversation(me, otherName) {
    const other = await findUser(otherName);
    const conv = await store.getConversation(convKey(me, other.username));
    if (!conv) throw notFound('Conversation');
    return { other, conv };
  }

  async function addMessage(conv, me, msg) {
    // Each message in a chat is at least 1 ms after the one before it. DynamoDB sorts
    // messages by time (then a random id), and new ones are fetched with ?after=<time>,
    // so two in the same millisecond (a group's "started" note and its first message)
    // would come back in random order, or the second could be missed.
    let at = Date.now();
    const prev = Date.parse(conv.updatedAt || '');
    if (Number.isFinite(prev) && at <= prev) at = prev + 1;
    const message = { id: crypto.randomUUID(), from: me, ...msg, createdAt: new Date(at).toISOString() };
    await store.addMessage(conv.key, message);
    const k = lower(me);
    for (const m of conv.members) if (m !== k) conv.unread[m] = (conv.unread[m] || 0) + 1;
    conv.last = { from: me, text: message.text.slice(0, 120), pack: message.pack ? message.pack.code : null, system: Boolean(message.system), at: message.createdAt };
    conv.updatedAt = message.createdAt;
    await store.saveConversation(conv);
    return message;
  }

  // Unread messages and waiting requests, for the badge in the site header.
  async function unreadFor(me) {
    const k = lower(me);
    const list = await store.listConversations(me);
    return list.reduce((n, c) => n + (c.status === 'accepted' || c.requestedBy !== k ? c.unread[k] || 0 : 0), 0);
  }

  // ---------- friends ----------
  // 'friends', 'request-sent', 'request-received' or null.
  async function friendshipStatus(me, other) {
    const f = await store.getFriendship(convKey(me, other));
    if (!f) return null;
    if (f.status === 'accepted') return 'friends';
    return f.requestedBy === lower(me) ? 'request-sent' : 'request-received';
  }

  async function areFriends(a, b) {
    return (await friendshipStatus(a, b)) === 'friends';
  }

  // A player as seen in your friends list or a search: profile + friendship.
  async function playerCard(record, me) {
    const card = await profileOf(record);
    if (me && lower(me) !== lower(record.username)) {
      card.friendship = await friendshipStatus(me, record.username);
      const conv = await store.getConversation(convKey(me, record.username));
      card.conversation = conv ? convView(conv, me).status : null;
    }
    return card;
  }

  // When two players become friends, a waiting message request between them opens.
  async function openPendingChat(a, b) {
    const conv = await store.getConversation(convKey(a, b));
    if (conv && conv.status === 'pending') {
      conv.status = 'accepted';
      await store.saveConversation(conv);
    }
  }

  // ---------- groups ----------
  async function myGroup(me, id) {
    const conv = GROUP_ID.test(String(id)) ? await store.getConversation(`group:${id}`) : null;
    if (!conv || conv.kind !== 'group' || !conv.members.includes(lower(me))) throw notFound('Group chat');
    return conv;
  }

  // Checks that every name is a friend of `me` who hasn't blocked them (or been blocked).
  async function friendsToAdd(me, names) {
    if (!Array.isArray(names)) throw invalid('"members" must be a list of usernames.');
    const records = [];
    for (const name of [...new Set(names.map((n) => String(n).trim().toLowerCase()))].filter(Boolean)) {
      if (name === lower(me)) continue;
      const record = await findUser(name);
      if (!(await areFriends(me, record.username))) throw invalid(`You can only add friends to a group. ${record.username} isn't your friend yet.`);
      if (await blockedEitherWay(me, record.username)) throw invalid(`You can't add ${record.username}.`);
      records.push(record);
    }
    return records;
  }

  const systemNote = (conv, me, text) => addMessage(conv, me, { text, pack: null, system: true });

  async function groupBody(conv, me, after) {
    let messages = await store.listMessages(conv.key);
    if (after) messages = messages.filter((m) => m.createdAt > after);
    messages = messages.slice(-LIMITS.messagesShown);
    // Messages from players you blocked are hidden (you can still leave the group).
    const blocked = new Set(await store.listBlocks(me));
    messages = messages.map((m) => (!m.system && blocked.has(lower(m.from)) ? { ...m, text: '', pack: null, hidden: true } : m));
    const members = await Promise.all(conv.members.map(async (m) => {
      const record = await store.getUser(m);
      return record ? profileOf(record) : { username: conv.names[m] || m, discord: null, page: `/u/${conv.names[m] || m}` };
    }));
    return { conversation: convView(conv, me), members, messages };
  }

  // ---------- Discord ----------
  const discordReady = () => Boolean(discord.clientId && discord.clientSecret && discord.redirectUri);
  const cookieOf = (req, name) => {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return null;
  };
  const stateCookie = (value, maxAge) => `${STATE_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api/v1/discord; Max-Age=${maxAge}${process.env.COOKIE_SECURE === 'true' ? '; Secure' : ''}`;
  const redirect = (to, headers = {}) => ({ status: 302, headers: { Location: to, 'Cache-Control': 'no-store', ...headers } });

  async function discordProfile(code) {
    const f = discord.fetch || fetch;
    const tokenRes = await f('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: discord.redirectUri, client_id: discord.clientId, client_secret: discord.clientSecret }).toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenRes.ok) throw new Error(`Discord token exchange failed (${tokenRes.status})`);
    const { access_token: token } = await tokenRes.json();
    const meRes = await f('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    if (!meRes.ok) throw new Error(`Discord profile lookup failed (${meRes.status})`);
    const u = await meRes.json();
    if (!u.id || !u.username) throw new Error('Discord profile had no id');
    return { id: String(u.id), username: String(u.username), globalName: u.global_name ? String(u.global_name) : null, linkedAt: new Date().toISOString() };
  }

  const routes = [
    ['/users/me/conversations', {
      async GET(ctx) {
        const me = requireUser(ctx);
        const list = (await store.listConversations(me)).map((c) => convView(c, me));
        return {
          body: {
            conversations: list,
            unread: list.reduce((n, c) => n + (c.status !== 'request-sent' ? c.unread : 0), 0),
            requests: list.filter((c) => c.status === 'request-received').length,
          },
        };
      },
      // Starts a chat with a message request. If you already have one with them, 409.
      async POST(ctx) {
        const me = requireUser(ctx);
        const body = await readJson(ctx.req);
        const other = await findUser(String(body.to || '').trim());
        if (lower(other.username) === lower(me)) throw invalid('You can\'t message yourself.');
        const msg = checkMessage(body);
        if (await blockedEitherWay(me, other.username)) throw cantMessage();
        const key = convKey(me, other.username);
        const existing = await store.getConversation(key);
        if (existing) {
          throw Object.assign(new ApiError(409, 'conversation_exists', 'You already have a chat with this player.'), { headers: { Location: `${BASE}/users/me/conversations/${other.username}` } });
        }
        await countOrRefuse(`dm:${lower(me)}:${day()}`, DAILY.messages, 'You\'ve sent a lot of messages today. Try again tomorrow.');
        const friends = await areFriends(me, other.username);
        if (!friends) await countOrRefuse(`dmreq:${lower(me)}:${day()}`, DAILY.requests, 'That\'s a lot of new message requests for one day. Try again tomorrow.');
        const now = new Date().toISOString();
        const conv = {
          key,
          kind: 'direct',
          members: [lower(me), lower(other.username)].sort(),
          names: { [lower(me)]: me, [lower(other.username)]: other.username },
          status: friends ? 'accepted' : 'pending',
          requestedBy: lower(me),
          unread: {},
          last: null,
          createdAt: now,
          updatedAt: now,
        };
        const message = await addMessage(conv, me, msg);
        const href = `${BASE}/users/me/conversations/${other.username}`;
        return { status: 201, body: { conversation: convView(conv, me), messages: [message] }, headers: { Location: href } };
      },
    }],
    ['/users/me/conversations/:username', {
      // The chat and its newest messages. Opening it marks it read.
      // ?after=<createdAt> returns only messages after that time (for checking for new ones).
      async GET(ctx) {
        const me = requireUser(ctx);
        const { other, conv } = await myConversation(me, ctx.params.username);
        const after = ctx.url.searchParams.get('after');
        let messages = await store.listMessages(conv.key);
        if (after) messages = messages.filter((m) => m.createdAt > after);
        messages = messages.slice(-LIMITS.messagesShown);
        if (conv.unread[lower(me)]) {
          conv.unread[lower(me)] = 0;
          await store.saveConversation(conv);
        }
        const blocked = (await store.listBlocks(me)).includes(lower(other.username));
        return { body: { conversation: convView(conv, me), with: await profileOf(other), youBlocked: blocked, messages } };
      },
      // Accept a message request sent to you.
      async PATCH(ctx) {
        const me = requireUser(ctx);
        const { status } = await readJson(ctx.req);
        if (status !== 'accepted') throw invalid('Send { "status": "accepted" } to accept the request.');
        const { conv } = await myConversation(me, ctx.params.username);
        if (conv.status === 'pending') {
          if (conv.requestedBy === lower(me)) throw new ApiError(409, 'waiting', 'Only the person you messaged can accept.');
          conv.status = 'accepted';
          conv.updatedAt = new Date().toISOString();
          await store.saveConversation(conv);
        }
        return { body: { conversation: convView(conv, me) } };
      },
      // Decline a request sent to you, or take back one you sent.
      async DELETE(ctx) {
        const me = requireUser(ctx);
        const { conv } = await myConversation(me, ctx.params.username);
        if (conv.status !== 'pending') throw new ApiError(409, 'already_accepted', 'This chat was accepted. Block the player instead if you want them gone.');
        await store.deleteConversation(conv.key);
        return { status: 204 };
      },
    }],
    ['/users/me/conversations/:username/messages', {
      async POST(ctx) {
        const me = requireUser(ctx);
        const { other, conv } = await myConversation(me, ctx.params.username);
        const msg = checkMessage(await readJson(ctx.req));
        if (await blockedEitherWay(me, other.username)) throw cantMessage();
        if (conv.status === 'pending') {
          if (conv.requestedBy === lower(me)) throw new ApiError(403, 'waiting', 'Wait for them to accept your message request.');
          throw new ApiError(409, 'accept_first', 'Accept the message request first.');
        }
        await countOrRefuse(`dm:${lower(me)}:${day()}`, DAILY.messages, 'You\'ve sent a lot of messages today. Try again tomorrow.');
        const message = await addMessage(conv, me, msg);
        return { status: 201, body: message, headers: { Location: `${BASE}/users/me/conversations/${other.username}` } };
      },
    }],
    ['/users/me/notifications', {
      // The page checks this every few seconds, so it only reads your chat list
      // and friendships. `stamp` changes whenever a chat, request or friendship does.
      async GET(ctx) {
        const me = requireUser(ctx);
        const k = lower(me);
        const [convs, friendships] = await Promise.all([store.listConversations(me), store.listFriendships(me)]);
        const unreadMessages = convs.reduce((n, c) => n + (c.status === 'accepted' || c.requestedBy !== k ? c.unread[k] || 0 : 0), 0);
        const incoming = friendships
          .filter((f) => f.status === 'pending' && f.requestedBy !== k)
          .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
          .map((f) => ({ username: f.names[f.members.find((m) => m !== k)], at: f.createdAt }));
        const times = [...convs.map((c) => c.updatedAt), ...friendships.map((f) => f.acceptedAt || f.createdAt)].filter(Boolean).sort();
        const unreadTotal = convs.reduce((n, c) => n + (c.unread[k] || 0), 0);
        const stamp = [times.at(-1) || '', convs.length, friendships.length, friendships.filter((f) => f.status === 'accepted').length, unreadTotal].join('|');
        return { body: { unreadMessages, friendRequests: incoming.length, incoming: incoming.slice(0, 5), stamp }, headers: { 'Cache-Control': 'no-store' } };
      },
    }],
    ['/users/me/friends', {
      async GET(ctx) {
        const me = requireUser(ctx);
        const k = lower(me);
        const list = await store.listFriendships(me);
        const out = { friends: [], incoming: [], outgoing: [] };
        for (const f of list) {
          const otherKey = f.members.find((m) => m !== k);
          const record = await store.getUser(otherKey);
          if (!record) continue;
          const card = { ...(await profileOf(record)), since: f.acceptedAt || f.createdAt };
          if (f.status === 'accepted') out.friends.push(card);
          else (f.requestedBy === k ? out.outgoing : out.incoming).push(card);
        }
        out.friends.sort((a, b) => a.username.localeCompare(b.username, undefined, { sensitivity: 'base' }));
        // People you've chatted with who aren't friends yet (handy to add).
        const known = new Set(list.map((f) => f.members.find((m) => m !== k)));
        const suggestions = [];
        for (const c of await store.listConversations(me)) {
          if (c.kind === 'group' || c.status !== 'accepted') continue;
          const o = c.members.find((m) => m !== k);
          if (o && !known.has(o)) { known.add(o); suggestions.push({ username: c.names[o], page: `/u/${c.names[o]}` }); }
        }
        return { body: { ...out, suggestions: suggestions.slice(0, 10) } };
      },
    }],
    ['/users/me/friends/:username', {
      // Send a friend request, or accept the one they sent you.
      async PUT(ctx) {
        const me = requireUser(ctx);
        const other = await findUser(ctx.params.username);
        if (lower(other.username) === lower(me)) throw invalid('You can\'t add yourself.');
        if (await blockedEitherWay(me, other.username)) throw new ApiError(403, 'cant_add', 'You can\'t add this player.');
        const key = convKey(me, other.username);
        const f = await store.getFriendship(key);
        const now = new Date().toISOString();
        if (f && (f.status === 'accepted' || f.requestedBy === lower(me))) {
          return { body: { friendship: f.status === 'accepted' ? 'friends' : 'request-sent' } };
        }
        if (f) { // they asked first: accept
          f.status = 'accepted';
          f.acceptedAt = now;
          await store.saveFriendship(f);
          await openPendingChat(me, other.username);
          return { body: { friendship: 'friends' } };
        }
        const mine = (await store.listFriendships(me)).filter((x) => x.status === 'accepted').length;
        if (mine >= LIMITS.friends) throw new ApiError(409, 'too_many_friends', `You can have up to ${LIMITS.friends} friends.`);
        await countOrRefuse(`friendreq:${lower(me)}:${day()}`, DAILY.friendRequests, 'That\'s a lot of friend requests for one day. Try again tomorrow.');
        await store.saveFriendship({
          key, members: [lower(me), lower(other.username)].sort(), names: { [lower(me)]: me, [lower(other.username)]: other.username },
          status: 'pending', requestedBy: lower(me), createdAt: now, acceptedAt: null,
        });
        return { status: 201, body: { friendship: 'request-sent' }, headers: { Location: `${BASE}/users/me/friends` } };
      },
      // Unfriend, decline their request, or take back yours.
      async DELETE(ctx) {
        const me = requireUser(ctx);
        const other = await findUser(ctx.params.username);
        await store.deleteFriendship(convKey(me, other.username));
        return { status: 204 };
      },
    }],
    ['/players', {
      // Find a player by their exact RL Reps username or their Discord username.
      // Signed in only, and exact (no browsing the member list).
      async GET(ctx) {
        const me = requireUser(ctx);
        const q = String(ctx.url.searchParams.get('q') || '').trim().replace(/^@/, '');
        if (q.length < 2 || q.length > 40) throw invalid('Type a username (2 to 40 characters).');
        await countOrRefuse(`search:${lower(me)}:${day()}`, DAILY.searches, 'That\'s a lot of searches for one day. Try again tomorrow.');
        const names = new Set();
        if (/^[a-zA-Z0-9_-]{3,24}$/.test(q) && await store.getUser(q)) names.add(lower(q));
        const viaDiscord = await store.findByDiscordName(q);
        if (viaDiscord) names.add(viaDiscord);
        const players = [];
        for (const n of names) {
          const record = await store.getUser(n);
          if (!record) continue;
          if ((await store.listBlocks(record.username)).includes(lower(me))) continue; // they blocked you
          players.push({ ...(await playerCard(record, me)), you: lower(n) === lower(me), matchedBy: lower(n) === lower(q) ? 'username' : 'discord' });
        }
        return { body: { query: q, players } };
      },
    }],
    ['/users/me/groups', {
      // Start a group chat with some of your friends.
      async POST(ctx) {
        const me = requireUser(ctx);
        const b = await readJson(ctx.req);
        const others = await friendsToAdd(me, b.members || []);
        if (others.length < 2) throw invalid('Pick at least 2 friends for a group chat. For one friend, just message them.');
        if (others.length + 1 > LIMITS.groupSize) throw invalid(`A group can have up to ${LIMITS.groupSize} players.`);
        const name = String(b.name || '').trim().slice(0, LIMITS.groupName) || [me, ...others.map((o) => o.username)].join(', ').slice(0, LIMITS.groupName);
        const first = b.text || b.pack ? checkMessage(b) : null;
        await countOrRefuse(`groups:${lower(me)}:${day()}`, DAILY.groups, 'That\'s a lot of new groups for one day. Try again tomorrow.');
        const id = crypto.randomBytes(9).toString('base64url');
        const now = new Date().toISOString();
        const all = [{ username: me }, ...others];
        const conv = {
          key: `group:${id}`, kind: 'group', id, name, createdBy: lower(me),
          members: all.map((r) => lower(r.username)).sort(),
          names: Object.fromEntries(all.map((r) => [lower(r.username), r.username])),
          status: 'accepted', unread: {}, last: null, createdAt: now, updatedAt: now,
        };
        await systemNote(conv, me, `${me} started the group`);
        const messages = [];
        if (first) messages.push(await addMessage(conv, me, first));
        return { status: 201, body: { conversation: convView(conv, me), messages }, headers: { Location: `${BASE}/users/me/groups/${id}` } };
      },
    }],
    ['/users/me/groups/:groupId', {
      async GET(ctx) {
        const me = requireUser(ctx);
        const conv = await myGroup(me, ctx.params.groupId);
        if (conv.unread[lower(me)]) {
          conv.unread[lower(me)] = 0;
          await store.saveConversation(conv);
        }
        return { body: await groupBody(conv, me, ctx.url.searchParams.get('after')) };
      },
      // Rename, add friends, or (the creator) remove players.
      async PATCH(ctx) {
        const me = requireUser(ctx);
        const conv = await myGroup(me, ctx.params.groupId);
        const b = await readJson(ctx.req);
        if (b.name != null) {
          const name = String(b.name).trim().slice(0, LIMITS.groupName);
          if (!name) throw invalid('Give the group a name.');
          if (name !== conv.name) {
            conv.name = name;
            await systemNote(conv, me, `${me} named the group "${name}"`);
          }
        }
        if (b.add) {
          const add = (await friendsToAdd(me, b.add)).filter((r) => !conv.members.includes(lower(r.username)));
          if (conv.members.length + add.length > LIMITS.groupSize) throw invalid(`A group can have up to ${LIMITS.groupSize} players.`);
          for (const r of add) {
            conv.members.push(lower(r.username));
            conv.members.sort();
            conv.names[lower(r.username)] = r.username;
            await systemNote(conv, me, `${me} added ${r.username}`);
          }
        }
        if (b.remove) {
          if (conv.createdBy !== lower(me)) throw new ApiError(403, 'not_creator', 'Only the player who started the group can remove people.');
          for (const n of [].concat(b.remove).map(lower)) {
            if (n === lower(me) || !conv.members.includes(n)) continue;
            conv.members = conv.members.filter((m) => m !== n);
            await store.unlinkConversation(conv.key, n);
            await systemNote(conv, me, `${me} removed ${conv.names[n]}`);
          }
        }
        return { body: await groupBody(conv, me) };
      },
      // Leave the group. The last one out deletes it.
      async DELETE(ctx) {
        const me = requireUser(ctx);
        const conv = await myGroup(me, ctx.params.groupId);
        conv.members = conv.members.filter((m) => m !== lower(me));
        if (!conv.members.length) {
          await store.deleteConversation(conv.key);
        } else {
          delete conv.unread[lower(me)];
          await store.unlinkConversation(conv.key, me);
          await systemNote(conv, me, `${me} left the group`);
        }
        return { status: 204 };
      },
    }],
    ['/users/me/groups/:groupId/messages', {
      async POST(ctx) {
        const me = requireUser(ctx);
        const conv = await myGroup(me, ctx.params.groupId);
        const msg = checkMessage(await readJson(ctx.req));
        await countOrRefuse(`dm:${lower(me)}:${day()}`, DAILY.messages, 'You\'ve sent a lot of messages today. Try again tomorrow.');
        const message = await addMessage(conv, me, msg);
        return { status: 201, body: message, headers: { Location: `${BASE}/users/me/groups/${conv.id}` } };
      },
    }],
    ['/users/me/blocks', {
      async GET(ctx) {
        const me = requireUser(ctx);
        const names = await store.listBlocks(me);
        const records = await Promise.all(names.map((n) => store.getUser(n)));
        return { body: { blocked: records.filter(Boolean).map((r) => ({ username: r.username, href: `${BASE}/users/me/blocks/${r.username}` })) } };
      },
    }],
    ['/users/me/blocks/:username', {
      async PUT(ctx) {
        const me = requireUser(ctx);
        const other = await findUser(ctx.params.username);
        if (lower(other.username) === lower(me)) throw invalid('You can\'t block yourself.');
        await store.setBlock(me, other.username, true);
        await store.deleteFriendship(convKey(me, other.username)); // blocking ends a friendship or request
        return { status: 204 };
      },
      async DELETE(ctx) {
        const me = requireUser(ctx);
        const other = await findUser(ctx.params.username);
        await store.setBlock(me, other.username, false);
        return { status: 204 };
      },
    }],
    ['/reports', {
      // Report a member. Saved (with the chat's latest messages if you say so) and
      // emailed to the site owner (REPORTS_INBOX, or ADS_INBOX).
      async POST(ctx) {
        const me = requireUser(ctx);
        const b = await readJson(ctx.req);
        const other = await findUser(String(b.username || '').trim());
        const reason = String(b.reason || '');
        if (!REPORT_REASONS[reason]) throw invalid(`"reason" must be one of: ${Object.keys(REPORT_REASONS).join(', ')}.`);
        const details = String(b.details || '').trim();
        if (details.length > LIMITS.reportDetails) throw invalid(`Keep the details to ${LIMITS.reportDetails} characters.`);
        await countOrRefuse(`report:${lower(me)}:${day()}`, DAILY.reports, 'You\'ve sent several reports today. We\'ll look at them soon.');
        const conv = await store.getConversation(convKey(me, other.username));
        const messages = b.includeMessages && conv ? (await store.listMessages(conv.key)).slice(-30) : [];
        const report = { id: crypto.randomUUID(), from: me, about: other.username, reason, details, messages, ip: clientIp(ctx.req), createdAt: new Date().toISOString() };
        await store.saveReport(report);
        const inbox = process.env.REPORTS_INBOX || process.env.ADS_INBOX || '';
        if (inbox && mailer.configured) {
          await mailer.send({
            to: inbox,
            subject: `RL Reps report: ${me} reported ${other.username} (${REPORT_REASONS[reason]})`,
            text: [
              `${me} reported ${other.username}.`,
              `Reason: ${REPORT_REASONS[reason]}`,
              `Details: ${details || '-'}`,
              '',
              messages.length ? 'Latest messages:' : 'No messages attached.',
              ...messages.map((m) => `[${m.createdAt}] ${m.from}: ${m.text}${m.pack ? ` [pack ${m.pack.code}]` : ''}`),
              '',
              `Report id: ${report.id}`,
            ].join('\n'),
          }).catch((err) => console.error(`Report ${report.id} saved but not emailed: ${err.message}`));
        } else {
          console.log(`Report ${report.id} saved (not emailed: ${inbox ? 'email is off' : 'no REPORTS_INBOX or ADS_INBOX'}).`);
        }
        return { status: 202, body: { message: 'Thanks. Your report was sent to the site owner.' } };
      },
    }],
    ['/users/me/discord', {
      async DELETE(ctx) {
        await store.setDiscord(requireUser(ctx), null);
        return { status: 204 };
      },
    }],
    ['/discord/connect', {
      // Sends you to Discord to approve sharing your Discord name (scope "identify" only).
      GET(ctx) {
        if (!ctx.user) return redirect('/login');
        if (!discordReady()) throw new ApiError(503, 'discord_unavailable', 'Connecting Discord isn\'t switched on yet.');
        const state = crypto.randomBytes(24).toString('base64url');
        const url = new URL('https://discord.com/oauth2/authorize');
        url.search = new URLSearchParams({ response_type: 'code', client_id: discord.clientId, scope: 'identify', redirect_uri: discord.redirectUri, state }).toString();
        return redirect(url.toString(), { 'Set-Cookie': stateCookie(state, 600) });
      },
    }],
    ['/discord/callback', {
      // Discord sends people back here. The state must match the cookie set above,
      // so nobody can link their Discord to someone else's account with a crafted link.
      async GET(ctx) {
        const done = (result) => redirect(`/account?discord=${result}`, { 'Set-Cookie': stateCookie('', 0) });
        if (!ctx.user) return redirect('/login');
        if (!discordReady()) return done('off');
        const sp = ctx.url.searchParams;
        const state = sp.get('state') || '';
        const expected = cookieOf(ctx.req, STATE_COOKIE) || '';
        if (!state || state.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected))) return done('error');
        if (sp.get('error') || !sp.get('code')) return done('cancelled');
        try {
          await store.setDiscord(ctx.user, await discordProfile(sp.get('code')));
        } catch (err) {
          if (err.code === 'discord_taken') return done('taken');
          console.error(`Discord link failed for ${ctx.user}: ${err.message}`);
          return done('error');
        }
        return done('linked');
      },
    }],
    // Last, so /users/me/... routes above win.
    // ----- your profile -----
    ['/profile-options', {
      GET() {
        return { body: profileOptions() };
      },
    }],
    ['/users/me/profile', {
      async GET(ctx) {
        const record = await store.getUser(requireUser(ctx));
        return { body: { profile: Object.fromEntries(Object.entries(record.profile || {}).filter(([k]) => OPTIONS[k])) } };
      },
      async PUT(ctx) {
        const me = requireUser(ctx);
        const { profile, problems } = cleanProfile(await readJson(ctx.req));
        if (problems) throw invalid(problems.map((x) => `${OPTION_LABEL[x.field] || x.field}: ${x.message}`).join(' '));
        await store.setProfile(me, profile);
        return { body: { profile, page: `/u/${me}` } };
      },
    }],
    ['/users/:username', {
      async GET(ctx) {
        const record = await findUser(ctx.params.username);
        const body = await profileOf(record);
        if (ctx.user && lower(ctx.user) !== lower(record.username)) {
          const conv = await store.getConversation(convKey(ctx.user, record.username));
          body.conversation = conv ? convView(conv, ctx.user).status : null;
          body.friendship = await friendshipStatus(ctx.user, record.username);
          body.youBlocked = (await store.listBlocks(ctx.user)).includes(lower(record.username));
        }
        return { body };
      },
    }],
  ];

  async function friendRequestsFor(me) {
    return (await store.listFriendships(me)).filter((f) => f.status === 'pending' && f.requestedBy !== lower(me)).length;
  }

  return { routes, unreadFor, friendRequestsFor, discordReady, REPORT_REASONS };
}

module.exports = { messagingRoutes, convKey, REPORT_REASONS };
