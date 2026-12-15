// Messages between members, public profiles, blocks, reports and Discord links.
// Routes are added to the v1 API (lib/api-v1.js):
//
//   GET    /api/v1/users/:username                          a member's public profile (name, Discord, joined)
//   GET    /api/v1/users/me/conversations                   your chats and message requests
//   POST   /api/v1/users/me/conversations                   start one: { to, text, pack } (a message request)
//   GET    /api/v1/users/me/conversations/:username         one chat and its messages (marks it read); ?after= for new ones
//   PATCH  /api/v1/users/me/conversations/:username         accept a request: { status: "accepted" }
//   DELETE /api/v1/users/me/conversations/:username         decline or cancel a request
//   POST   /api/v1/users/me/conversations/:username/messages  send { text, pack: { code } }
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

const crypto = require('node:crypto');

const PACK_CODE = /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/;
const LIMITS = { text: 1000, packName: 60, reportDetails: 1000, messagesShown: 200 };
const DAILY = { messages: Number(process.env.MESSAGE_DAILY_LIMIT) || 400, requests: Number(process.env.MESSAGE_REQUEST_DAILY_LIMIT) || 20, reports: 10 };
const REPORT_REASONS = { spam: 'Spam', harassment: 'Harassment or bullying', inappropriate: 'Inappropriate content', scam: 'Scam or phishing', other: 'Something else' };
const STATE_COOKIE = 'rlreps_discord_state';

const convKey = (a, b) => [a.toLowerCase(), b.toLowerCase()].sort().join('|');

function messagingRoutes({ store, readJson, requireUser, ApiError, invalid, notFound, packs, BASE, mailer, clientIp, discord }) {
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

  async function profileOf(record) {
    const d = await store.getDiscord(record.username);
    return {
      username: record.username,
      memberSince: record.createdAt ? record.createdAt.slice(0, 10) : null,
      discord: d ? { username: d.username, globalName: d.globalName || null, verified: true } : null,
      page: `/u/${record.username}`,
      href: `${BASE}/users/${record.username}`,
    };
  }

  // A conversation as one member sees it.
  function convView(c, me) {
    const k = lower(me);
    const other = c.members.find((m) => m !== k) || k;
    const status = c.status === 'accepted' ? 'accepted' : c.requestedBy === k ? 'request-sent' : 'request-received';
    return {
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
    const message = { id: crypto.randomUUID(), from: me, ...msg, createdAt: new Date().toISOString() };
    await store.addMessage(conv.key, message);
    const k = lower(me);
    for (const m of conv.members) if (m !== k) conv.unread[m] = (conv.unread[m] || 0) + 1;
    conv.last = { from: me, text: message.text.slice(0, 120), pack: message.pack ? message.pack.code : null, at: message.createdAt };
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
        await countOrRefuse(`dmreq:${lower(me)}:${day()}`, DAILY.requests, 'That\'s a lot of new message requests for one day. Try again tomorrow.');
        await countOrRefuse(`dm:${lower(me)}:${day()}`, DAILY.messages, 'You\'ve sent a lot of messages today. Try again tomorrow.');
        const now = new Date().toISOString();
        const conv = {
          key,
          members: [lower(me), lower(other.username)].sort(),
          names: { [lower(me)]: me, [lower(other.username)]: other.username },
          status: 'pending',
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
    ['/users/:username', {
      async GET(ctx) {
        const record = await findUser(ctx.params.username);
        const body = await profileOf(record);
        if (ctx.user && lower(ctx.user) !== lower(record.username)) {
          const conv = await store.getConversation(convKey(ctx.user, record.username));
          body.conversation = conv ? convView(conv, ctx.user).status : null;
          body.youBlocked = (await store.listBlocks(ctx.user)).includes(lower(record.username));
        }
        return { body };
      },
    }],
  ];

  return { routes, unreadFor, discordReady, REPORT_REASONS };
}

module.exports = { messagingRoutes, convKey, REPORT_REASONS };
