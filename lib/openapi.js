// OpenAPI 3.0 description of the REST API in lib/api-v1.js.
// Served at /api/v1/openapi.json and shown with Swagger UI at /api/docs.
// A test checks that every route here exists in api-v1.js and the other way round.

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema, description) => ({ description, content: { 'application/json': { schema } } });
const err = (description) => json(ref('Error'), description);
const param = (name, description, example) => ({ name, in: 'path', required: true, description, schema: { type: 'string', example } });

const courseId = param('courseId', 'Course id, as in `/courses`.', 'air-dribbling');
const unitId = param('unitId', 'Lesson id, as in the course\'s `units`.', 'carry-the-ball');
const signedIn = [{ cookieAuth: [] }];
const usernameParam = param('username', 'A member\'s username (any case).', 'blain');
const groupParam = param('groupId', 'The group chat\'s id, as in its page `/messages/g/{id}`.', 'k3J9xQ2mP0aZ');
const optionalSignIn = [{}, { cookieAuth: [] }];

const credentials = {
  required: true,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['username', 'password'],
        properties: {
          username: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,24}$', example: 'rookie_rick' },
          password: { type: 'string', format: 'password', minLength: 8 },
        },
      },
    },
  },
};

const pageParam = { name: 'page', in: 'query', description: 'Which page, starting at 1. Pages past the end are empty.', schema: { type: 'integer', minimum: 1, default: 1 } };
const perPageParam = (def) => ({ name: 'perPage', in: 'query', description: 'Items per page.', schema: { type: 'integer', minimum: 1, maximum: 100, default: def } });
const linkHeader = { Link: { description: 'first, prev, next and last page URLs (RFC 8288).', schema: { type: 'string' } } };
const badPage = { description: '`page` or `perPage` is out of range.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };

const notModified = { description: 'Not modified: the `If-None-Match` ETag still matches.' };
const etagHeader = { ETag: { description: 'Send back in `If-None-Match` to get a 304 when nothing changed.', schema: { type: 'string' } } };
const ok = (schema, description) => ({ ...json(schema, description), headers: etagHeader });

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'RL Reps API',
    version: '1.0.0',
    description: [
      'REST API for [RL Reps](https://rlreps.net): Rocket League courses, lessons, training packs and your practice progress.',
      '',
      '**Signing in:** `POST /sessions` (or `POST /users` to sign up) sets an HttpOnly `rlreps_session` cookie.',
      'On this page the browser sends it automatically, so after signing in, the endpoints marked with a lock work in **Try it out**.',
      '',
      '**Lists are paged:** add `?page=2&perPage=12`. Each list comes with a `pagination` object and a `Link` header pointing to the other pages.',
      '',
      '**Errors** always look like `{ "error": { "code": "not_found", "message": "Course not found." } }`.',
    ].join('\n'),
    license: { name: 'MIT', url: 'https://github.com/BlainC44/RL-Reps/blob/main/LICENSE' },
  },
  servers: [{ url: '/api/v1' }],
  tags: [
    { name: 'Courses', description: 'Courses and their lessons. Signed in, they include your progress.' },
    { name: 'Search', description: 'Find courses, lessons and training packs by keyword.' },
    { name: 'Advertising', description: 'Messages from people who want to advertise on the site.' },
    { name: 'Question bot', description: 'Ask questions about Rocket League practice; answered by an AI model (Amazon Nova Micro) using the site\'s courses.' },
    { name: 'Training packs', description: 'Rocket League custom training packs used in the lessons.' },
    { name: 'Messages', description: 'Chats between members. The first message to someone is a request: nothing more can be sent until they accept. Blocking stops messages both ways. Messages can carry a training pack.' },
    { name: 'Friends', description: 'Friend requests, your friends list, and finding players by their exact RL Reps or Discord username. Friends can message without a request and start group chats.' },
    { name: 'Profiles', description: 'Members\' public profiles, and connecting a Discord account (verified by signing in with Discord).' },
    { name: 'Member courses', description: 'Courses members make with the "Make a course" guide. Private to their maker, who can share them by link; not listed or searchable.' },
    { name: 'Replay lab', description: 'Members\' own Rocket League replays, read in the browser from their .replay file, with notes and drawings pinned to moments in the game. Private to the uploader, who can share them by link.' },
    { name: 'Account', description: 'Sign up, sign in, sign out, account settings and password resets.' },
    { name: 'Progress', description: 'Your completed lessons and practice streak. Needs sign-in.' },
  ],
  paths: {
    '/': {
      get: {
        tags: ['Courses'],
        summary: 'API start page',
        description: 'Links to every part of the API. Open any GET URL in a browser to see a clickable page; apps get JSON.',
        security: optionalSignIn,
        responses: {
          200: ok({
            type: 'object',
            properties: {
              name: { type: 'string' },
              version: { type: 'string' },
              signedIn: { type: 'boolean' },
              links: { type: 'object', additionalProperties: { type: 'string' } },
            },
          }, 'Links to everything.'),
          304: notModified,
        },
      },
    },
    '/courses': {
      get: {
        tags: ['Courses'],
        summary: 'List courses',
        security: optionalSignIn,
        parameters: [pageParam, perPageParam(20)],
        responses: {
          200: { ...ok({ type: 'object', properties: { courses: { type: 'array', items: ref('CourseSummary') }, pagination: ref('Pagination') } }, 'One page of courses, in site order.'), headers: { ...etagHeader, ...linkHeader } },
          304: notModified,
          422: badPage,
        },
      },
    },
    '/courses/{courseId}': {
      get: {
        tags: ['Courses'],
        summary: 'Get one course with its lessons',
        security: optionalSignIn,
        parameters: [courseId],
        responses: { 200: ok(ref('Course'), 'The course.'), 304: notModified, 404: err('No such course.') },
      },
    },
    '/courses/{courseId}/units': {
      get: {
        tags: ['Courses'],
        summary: 'List a course\'s lessons',
        security: optionalSignIn,
        parameters: [courseId],
        responses: {
          200: ok({ type: 'object', properties: { units: { type: 'array', items: ref('Unit') } } }, 'The lessons, in order.'),
          304: notModified,
          404: err('No such course.'),
        },
      },
    },
    '/courses/{courseId}/units/{unitId}': {
      get: {
        tags: ['Courses'],
        summary: 'Get one lesson',
        security: optionalSignIn,
        parameters: [courseId, unitId],
        responses: {
          200: ok({
            allOf: [ref('Unit'), {
              type: 'object',
              properties: {
                links: {
                  type: 'object',
                  properties: {
                    course: { type: 'string' },
                    previous: { type: 'string', nullable: true },
                    next: { type: 'string', nullable: true },
                  },
                },
              },
            }],
          }, 'The lesson, with links to its course and the lessons around it.'),
          304: notModified,
          404: err('No such course or lesson.'),
        },
      },
    },
    '/packs': {
      get: {
        tags: ['Training packs'],
        summary: 'Find training packs (the pack finder)',
        description: 'Every training pack used in a lesson. Search by what you want to train (`q` matches pack names, creators, and the courses and lessons that use each pack, e.g. "saves" or "flip reset") and narrow with filters. Without `q`, packs come in course order; with it, best match first.',
        security: [],
        parameters: [
          { name: 'q', in: 'query', description: 'What you want to train.', schema: { type: 'string', maxLength: 100, example: 'air dribble' } },
          { name: 'category', in: 'query', description: 'Only packs used in courses of this category.', schema: { type: 'string', enum: ['defense', 'offense', 'boost-recovery', 'aerial'] } },
          { name: 'tier', in: 'query', description: 'Difficulty tier (packs with no difficulty are left out).', schema: { type: 'string', enum: ['beginner', 'intermediate', 'advanced', 'expert'] } },
          { name: 'featured', in: 'query', description: '`true`: only packs featured by Psyonix.', schema: { type: 'string', enum: ['true', 'false'] } },
          pageParam, perPageParam(20),
        ],
        responses: {
          200: { ...ok({ type: 'object', properties: { query: { type: 'string' }, filters: { type: 'object', properties: { category: { type: 'string', nullable: true }, tier: { type: 'string', nullable: true }, featured: { type: 'boolean' } } }, packs: { type: 'array', items: ref('Pack') }, pagination: ref('Pagination') } }, 'One page of packs; each pack once, with the lessons that use it.'), headers: { ...etagHeader, ...linkHeader } },
          304: notModified,
          422: err('`page`/`perPage` out of range, or an unknown filter value.'),
        },
      },
    },
    '/packs/{code}': {
      get: {
        tags: ['Training packs'],
        summary: 'Get one training pack',
        security: [],
        parameters: [param('code', 'The in-game pack code. Case doesn\'t matter.', 'D74D-FB19-06F3-CC67')],
        responses: { 200: ok(ref('Pack'), 'The pack.'), 304: notModified, 404: err('No such pack.') },
      },
    },
    '/search': {
      get: {
        tags: ['Search'],
        summary: 'Search courses, lessons and training packs',
        description: [
          'Every word must match somewhere. Word starts count (`aer` finds *aerial*), small typos are forgiven (`dribbel`),',
          'words typed together match (`powershot` finds *Power Shooting*), and course initials work (`far` finds *Free Air Roll*).',
          'Titles rank above summaries, which rank above lesson text. An empty `q` returns no results.',
          'Without `type`, you get the first page of each group; with `type`, just that group at `page`.',
        ].join(' '),
        security: optionalSignIn,
        parameters: [
          { name: 'q', in: 'query', required: true, description: 'What to look for.', schema: { type: 'string', maxLength: 100, example: 'air roll' } },
          { name: 'type', in: 'query', description: 'Only this group of results. Needed for any page after the first.', schema: { type: 'string', enum: ['courses', 'lessons', 'packs'] } },
          pageParam,
          perPageParam(10),
        ],
        responses: {
          200: ok({
            type: 'object',
            properties: {
              query: { type: 'string' },
              terms: { type: 'array', items: { type: 'string' }, description: 'The words searched for, normalized.' },
              type: { type: 'string', nullable: true },
              total: { type: 'integer' },
              courses: { type: 'object', properties: { total: { type: 'integer' }, pagination: ref('Pagination'), items: { type: 'array', items: { allOf: [ref('CourseSummary'), { type: 'object', properties: { score: { type: 'number' } } }] } } } },
              lessons: {
                type: 'object',
                properties: {
                  total: { type: 'integer' },
                  pagination: ref('Pagination'),
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        courseId: { type: 'string' },
                        courseTitle: { type: 'string' },
                        courseCategory: { type: 'string', enum: ['defense', 'offense', 'boost-recovery', 'aerial'] },
                        unitId: { type: 'string' },
                        title: { type: 'string' },
                        type: { type: 'string', enum: ['text', 'video', 'drill'] },
                        snippet: { type: 'string', description: 'Plain text around the first match.' },
                        score: { type: 'number' },
                        href: { type: 'string' },
                      },
                    },
                  },
                },
              },
              packs: { type: 'object', properties: { total: { type: 'integer' }, pagination: ref('Pagination'), items: { type: 'array', items: { allOf: [ref('Pack'), { type: 'object', properties: { score: { type: 'number' } } }] } } } },
            },
          }, 'Matches, best first, grouped by kind.'),
          304: notModified,
          422: err('The search is over 100 characters, `type` is unknown, a later page was asked for without `type`, or `page`/`perPage` is out of range.'),
        },
      },
    },
    '/users': {
      post: {
        tags: ['Account'],
        summary: 'Sign up',
        description: 'Creates an account and signs you in (sets the session cookie). The email is only used for password resets.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['username', 'password', 'email'],
                properties: {
                  username: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,24}$', example: 'rookie_rick' },
                  password: { type: 'string', format: 'password', minLength: 8, maxLength: 200 },
                  email: { type: 'string', format: 'email', maxLength: 254, example: 'rick@example.com' },
                },
              },
            },
          },
        },
        responses: {
          201: { ...json(ref('SignedIn'), 'Account created and signed in.'), headers: { Location: { schema: { type: 'string' } }, 'Set-Cookie': { schema: { type: 'string' } } } },
          409: err('That username or email is already used (both ignore case).'),
          415: err('The body wasn\'t sent as application/json.'),
          422: err('Username or password doesn\'t meet the rules.'),
        },
      },
    },
    '/sessions': {
      post: {
        tags: ['Account'],
        summary: 'Sign in',
        description: 'Checks your username and password and sets the session cookie (valid 30 days).',
        security: [],
        requestBody: credentials,
        responses: {
          201: { ...json(ref('SignedIn'), 'Signed in.'), headers: { Location: { schema: { type: 'string' } }, 'Set-Cookie': { schema: { type: 'string' } } } },
          401: err('Wrong username or password.'),
          415: err('The body wasn\'t sent as application/json.'),
        },
      },
    },
    '/sessions/current': {
      get: {
        tags: ['Account'],
        summary: 'Check who is signed in',
        security: signedIn,
        responses: { 200: ok(ref('SignedIn'), 'You\'re signed in.'), 304: notModified, 401: err('Not signed in.') },
      },
      delete: {
        tags: ['Account'],
        summary: 'Sign out',
        security: optionalSignIn,
        responses: { 204: { description: 'Signed out; the session cookie is cleared.' } },
      },
    },
    '/users/me': {
      get: {
        tags: ['Progress'],
        summary: 'Get your profile, streak and where to resume',
        security: signedIn,
        responses: { 200: ok(ref('Me'), 'You.'), 304: notModified, 401: err('Not signed in.') },
      },
      patch: {
        tags: ['Account'],
        summary: 'Change your email',
        description: 'Needs your current password, so someone at an unlocked computer can\'t redirect your password resets.',
        security: signedIn,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'currentPassword'],
                properties: { email: { type: 'string', format: 'email', maxLength: 254 }, currentPassword: { type: 'string', format: 'password' } },
              },
            },
          },
        },
        responses: {
          200: json(ref('Me'), 'Saved. Your updated profile.'),
          401: err('Not signed in.'),
          403: err('The current password is wrong.'),
          409: err('Another account already uses that email.'),
          422: err('That isn\'t a valid email address.'),
        },
      },
    },
    '/users/me/password': {
      put: {
        tags: ['Account'],
        summary: 'Change your password',
        description: 'Signs you out on every other device; this one stays signed in.',
        security: signedIn,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['currentPassword', 'newPassword'],
                properties: { currentPassword: { type: 'string', format: 'password' }, newPassword: { type: 'string', format: 'password', minLength: 8, maxLength: 200 } },
              },
            },
          },
        },
        responses: {
          204: { description: 'Password changed.' },
          401: err('Not signed in.'),
          403: err('The current password is wrong.'),
          422: err('The new password is too short or too long.'),
        },
      },
    },
    '/course-templates': {
      get: {
        tags: ['Member courses'],
        summary: 'The "Make a course" guide\'s starting points',
        description: 'Each template has a few questions (short text or clickable choices). Send its id and the answers to `POST /users/me/courses`.',
        responses: {
          200: ok({ type: 'object', properties: { templates: { type: 'array', items: ref('CourseTemplate') }, limits: { type: 'object', additionalProperties: { type: 'integer' } }, levels: { type: 'array', items: { type: 'string' } } } }, 'Templates.'),
          304: notModified,
        },
      },
    },
    '/users/me/courses': {
      get: {
        tags: ['Member courses'],
        summary: 'Courses you made',
        description: 'Newest edited first.',
        security: signedIn,
        parameters: [pageParam, perPageParam(25)],
        responses: {
          200: { ...json({ type: 'object', properties: { courses: { type: 'array', items: ref('MemberCourseSummary') }, pagination: ref('Pagination') } }, 'Your courses.'), headers: { ...etagHeader, ...linkHeader } },
          304: notModified,
          401: err('Not signed in.'),
          422: badPage,
        },
      },
      post: {
        tags: ['Member courses'],
        summary: 'Make a course from a template',
        description: 'Builds a ready-made outline from the template and your answers. Edit it afterwards with `PUT /member-courses/{memberCourseId}`.',
        security: signedIn,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['template', 'answers'],
                properties: {
                  template: { type: 'string', enum: ['mechanic', 'playlist', 'routine'], example: 'mechanic' },
                  answers: { type: 'object', additionalProperties: { type: 'string' }, example: { name: 'Ceiling shots', category: 'aerial', level: 'Intermediate', drills: '2' } },
                },
              },
            },
          },
        },
        responses: {
          201: { ...json(ref('MemberCourse'), 'Made.'), headers: { Location: { schema: { type: 'string' } } } },
          401: err('Not signed in.'),
          409: err('You already have the most courses allowed.'),
          422: err('Unknown template or a missing answer.'),
          429: err('Too many new courses today.'),
        },
      },
    },
    '/profile-options': {
      get: {
        tags: ['Profiles'],
        summary: 'What a profile can hold',
        description: 'Every profile field with its label, kind (`one` choice, `many` choices up to `max`, `flag`, or `text` up to `max` characters) and the allowed choices. The profile editor is built from this.',
        responses: { 200: json({ type: 'object', properties: { fields: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string', enum: ['one', 'many', 'flag', 'text'] }, choices: { type: 'array', items: { type: 'string' } }, max: { type: 'integer' } } } } } }, 'The fields.') },
      },
    },
    '/users/me/profile': {
      get: {
        tags: ['Profiles'],
        summary: 'Your profile choices',
        security: signedIn,
        responses: { 200: json({ type: 'object', properties: { profile: ref('PlayerProfile') } }, 'Your profile (empty if not set up).'), 401: err('Not signed in.') },
      },
      put: {
        tags: ['Profiles'],
        summary: 'Save your profile',
        description: 'Replaces your whole profile. Every field is optional; choices must come from `GET /profile-options`.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: ref('PlayerProfile') } } },
        responses: { 200: json({ type: 'object', properties: { profile: ref('PlayerProfile'), page: { type: 'string' } } }, 'Saved.'), 401: err('Not signed in.'), 415: err('Not JSON.'), 422: err('A choice that isn\'t listed, too many goals, or a bio over 200 characters.') },
      },
    },
    '/users/{username}': {
      parameters: [usernameParam],
      get: {
        tags: ['Profiles'],
        summary: 'A member\'s public profile',
        description: 'Name, their own profile choices (rank, goals, playstyle…), practice stats, when they joined and their Discord name if they connected it. Never their email. Signed in, it also says whether you have a chat with them (`conversation`) and whether you blocked them.',
        security: optionalSignIn,
        responses: { 200: json(ref('Profile'), 'The profile.'), 404: err('No such player.') },
      },
    },
    '/users/me/conversations': {
      get: {
        tags: ['Messages'],
        summary: 'Your chats and message requests',
        description: 'Newest activity first. `unread` counts new messages (and requests waiting for you); `requests` counts requests waiting for you.',
        security: signedIn,
        responses: {
          200: json({ type: 'object', properties: { conversations: { type: 'array', items: ref('Conversation') }, unread: { type: 'integer' }, requests: { type: 'integer' } } }, 'Your chats.'),
          401: err('Not signed in.'),
        },
      },
      post: {
        tags: ['Messages'],
        summary: 'Send someone a message request',
        description: 'Starts a chat with one message (text and/or a training pack). They must accept before you can send more.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: { allOf: [ref('MessageInput'), { type: 'object', required: ['to'], properties: { to: { type: 'string', description: 'Their username.' } } }] } } } },
        responses: {
          201: { ...json({ type: 'object', properties: { conversation: ref('Conversation'), messages: { type: 'array', items: ref('Message') } } }, 'Request sent.'), headers: { Location: { description: 'The new chat.', schema: { type: 'string' } } } },
          401: err('Not signed in.'),
          403: err('One of you blocked the other.'),
          404: err('No such player.'),
          409: err('You already have a chat with them (`Location` points to it).'),
          422: err('No text or pack, the text is too long, a bad pack code, or it\'s you.'),
          429: err('Too many new requests or messages today.'),
        },
      },
    },
    '/users/me/conversations/{username}': {
      parameters: [usernameParam],
      get: {
        tags: ['Messages'],
        summary: 'One chat and its messages',
        description: 'Up to the latest 200 messages, oldest first. Opening it marks it read. `?after=` (a message\'s `createdAt`) returns only newer ones, for checking for new messages.',
        security: signedIn,
        parameters: [{ name: 'after', in: 'query', description: 'Only messages sent after this time.', schema: { type: 'string', format: 'date-time' } }],
        responses: {
          200: json({ type: 'object', properties: { conversation: ref('Conversation'), with: ref('Profile'), youBlocked: { type: 'boolean' }, messages: { type: 'array', items: ref('Message') } } }, 'The chat.'),
          401: err('Not signed in.'),
          404: err('No such player, or no chat with them.'),
        },
      },
      patch: {
        tags: ['Messages'],
        summary: 'Accept a message request',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['accepted'] } } } } } },
        responses: {
          200: json({ type: 'object', properties: { conversation: ref('Conversation') } }, 'Accepted (or already was).'),
          401: err('Not signed in.'),
          404: err('No such chat.'),
          409: err('You sent this request: only they can accept it.'),
          422: err('`status` isn\'t "accepted".'),
        },
      },
      delete: {
        tags: ['Messages'],
        summary: 'Decline or take back a message request',
        security: signedIn,
        responses: {
          204: { description: 'Removed.' },
          401: err('Not signed in.'),
          404: err('No such chat.'),
          409: err('The chat was already accepted: block the player instead.'),
        },
      },
    },
    '/users/me/conversations/{username}/messages': {
      parameters: [usernameParam],
      post: {
        tags: ['Messages'],
        summary: 'Send a message',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: ref('MessageInput') } } },
        responses: {
          201: json(ref('Message'), 'Sent.'),
          401: err('Not signed in.'),
          403: err('One of you blocked the other, or they haven\'t accepted your request yet.'),
          404: err('No such chat.'),
          409: err('Accept their request first.'),
          422: err('No text or pack, the text is too long, or a bad pack code.'),
          429: err('Too many messages today.'),
        },
      },
    },
    '/users/me/notifications': {
      get: {
        tags: ['Friends'],
        summary: 'What\'s new (checked every few seconds)',
        description: 'Small and cheap, so pages can check it every few seconds: unread messages, friend requests waiting (the newest 5 names), and `stamp`, which changes whenever a chat, request or friendship does.',
        security: signedIn,
        responses: {
          200: json({ type: 'object', properties: {
            unreadMessages: { type: 'integer' }, friendRequests: { type: 'integer' },
            incoming: { type: 'array', items: { type: 'object', properties: { username: { type: 'string' }, at: { type: 'string', format: 'date-time' } } } },
            stamp: { type: 'string' },
          } }, 'Counts and a change stamp.'),
          401: err('Not signed in.'),
        },
      },
    },
    '/users/me/friends': {
      get: {
        tags: ['Friends'],
        summary: 'Your friends and friend requests',
        description: '`friends`, `incoming` (requests waiting for you), `outgoing` (requests you sent), and `suggestions`: people you have chatted with who aren\'t friends yet.',
        security: signedIn,
        responses: {
          200: json({ type: 'object', properties: {
            friends: { type: 'array', items: ref('Profile') }, incoming: { type: 'array', items: ref('Profile') }, outgoing: { type: 'array', items: ref('Profile') },
            suggestions: { type: 'array', items: { type: 'object', properties: { username: { type: 'string' }, page: { type: 'string' } } } },
          } }, 'Your friends.'),
          401: err('Not signed in.'),
        },
      },
    },
    '/users/me/friends/{username}': {
      parameters: [usernameParam],
      put: {
        tags: ['Friends'],
        summary: 'Send a friend request, or accept theirs',
        description: 'If they already asked you, this accepts and you become friends (and a waiting message request between you opens). Friends can message each other without a request and add each other to group chats.',
        security: signedIn,
        responses: {
          200: json({ type: 'object', properties: { friendship: { type: 'string', enum: ['friends', 'request-sent'] } } }, 'Now friends, or already asked.'),
          201: json({ type: 'object', properties: { friendship: { type: 'string', enum: ['request-sent'] } } }, 'Request sent.'),
          401: err('Not signed in.'),
          403: err('One of you blocked the other.'),
          404: err('No such player.'),
          409: err('You have the most friends allowed.'),
          422: err('That\'s you.'),
          429: err('Too many friend requests today.'),
        },
      },
      delete: {
        tags: ['Friends'],
        summary: 'Unfriend, decline or take back a request',
        security: signedIn,
        responses: { 204: { description: 'Done.' }, 401: err('Not signed in.'), 404: err('No such player.') },
      },
    },
    '/players': {
      get: {
        tags: ['Friends'],
        summary: 'Find a player',
        description: 'By their exact RL Reps username (any case) or their exact Discord username (if they connected Discord). Exact only, so the member list can\'t be browsed. Players who blocked you are left out.',
        security: signedIn,
        parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 40 }, example: 'blainc44' }],
        responses: {
          200: json({ type: 'object', properties: { query: { type: 'string' }, players: { type: 'array', items: { allOf: [ref('Profile'), { type: 'object', properties: { friendship: { type: 'string', nullable: true }, you: { type: 'boolean' }, matchedBy: { type: 'string', enum: ['username', 'discord'] } } }] } } } }, 'Matches (0, 1 or 2).'),
          401: err('Not signed in.'),
          422: err('`q` is under 2 or over 40 characters.'),
          429: err('Too many searches today.'),
        },
      },
    },
    '/users/me/groups': {
      post: {
        tags: ['Messages'],
        summary: 'Start a group chat',
        description: 'With 2 to 9 of your friends (10 players at most). Optionally with a first message.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: { allOf: [ref('MessageInput'), { type: 'object', required: ['members'], properties: { name: { type: 'string', maxLength: 40 }, members: { type: 'array', items: { type: 'string' } } } }] } } } },
        responses: {
          201: json({ type: 'object', properties: { conversation: ref('Conversation'), messages: { type: 'array', items: ref('Message') } } }, 'Group started.'),
          401: err('Not signed in.'),
          404: err('No such player.'),
          422: err('Fewer than 2 friends, too many, or someone who isn\'t your friend.'),
          429: err('Too many new groups today.'),
        },
      },
    },
    '/users/me/groups/{groupId}': {
      parameters: [groupParam],
      get: {
        tags: ['Messages'],
        summary: 'A group chat and its messages',
        description: 'Opening it marks it read. `?after=` returns only newer messages. Messages from players you blocked come back with `hidden: true` and no text.',
        security: signedIn,
        parameters: [{ name: 'after', in: 'query', schema: { type: 'string', format: 'date-time' } }],
        responses: { 200: json(ref('GroupChat'), 'The group.'), 401: err('Not signed in.'), 404: err('No such group, or you aren\'t in it.') },
      },
      patch: {
        tags: ['Messages'],
        summary: 'Rename, add friends, or remove players',
        description: 'Anyone in the group can rename it or add their own friends. Only the player who started it can remove people.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string', maxLength: 40 }, add: { type: 'array', items: { type: 'string' } }, remove: { type: 'array', items: { type: 'string' } } } } } } },
        responses: {
          200: json(ref('GroupChat'), 'Updated.'),
          401: err('Not signed in.'),
          403: err('Only the creator can remove players.'),
          404: err('No such group.'),
          422: err('Empty name, someone who isn\'t your friend, or the group would be over 10.'),
        },
      },
      delete: {
        tags: ['Messages'],
        summary: 'Leave a group chat',
        security: signedIn,
        responses: { 204: { description: 'You left. The last one out deletes the group.' }, 401: err('Not signed in.'), 404: err('No such group.') },
      },
    },
    '/users/me/groups/{groupId}/messages': {
      parameters: [groupParam],
      post: {
        tags: ['Messages'],
        summary: 'Send a message to a group',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: ref('MessageInput') } } },
        responses: { 201: json(ref('Message'), 'Sent.'), 401: err('Not signed in.'), 404: err('No such group.'), 422: err('No text or pack, too long, or a bad pack code.'), 429: err('Too many messages today.') },
      },
    },
    '/users/me/blocks': {
      get: {
        tags: ['Messages'],
        summary: 'Players you blocked',
        security: signedIn,
        responses: { 200: json({ type: 'object', properties: { blocked: { type: 'array', items: { type: 'object', properties: { username: { type: 'string' }, href: { type: 'string' } } } } } }, 'Blocked players.'), 401: err('Not signed in.') },
      },
    },
    '/users/me/blocks/{username}': {
      parameters: [usernameParam],
      put: {
        tags: ['Messages'],
        summary: 'Block a player',
        description: 'Neither of you can message the other until you unblock them.',
        security: signedIn,
        responses: { 204: { description: 'Blocked.' }, 401: err('Not signed in.'), 404: err('No such player.'), 422: err('That\'s you.') },
      },
      delete: {
        tags: ['Messages'],
        summary: 'Unblock a player',
        security: signedIn,
        responses: { 204: { description: 'Unblocked.' }, 401: err('Not signed in.'), 404: err('No such player.') },
      },
    },
    '/reports': {
      post: {
        tags: ['Messages'],
        summary: 'Report a player',
        description: 'Saved and emailed to the site owner, with your latest messages with them if `includeMessages` is true.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['username', 'reason'], properties: {
          username: { type: 'string' },
          reason: { type: 'string', enum: ['spam', 'harassment', 'inappropriate', 'scam', 'other'] },
          details: { type: 'string', maxLength: 1000 },
          includeMessages: { type: 'boolean' },
        } } } } },
        responses: {
          202: json({ type: 'object', properties: { message: { type: 'string' } } }, 'Report received.'),
          401: err('Not signed in.'),
          404: err('No such player.'),
          422: err('Unknown reason or details too long.'),
          429: err('Too many reports today.'),
        },
      },
    },
    '/users/me/discord': {
      delete: {
        tags: ['Profiles'],
        summary: 'Disconnect your Discord account',
        security: signedIn,
        responses: { 204: { description: 'Disconnected.' }, 401: err('Not signed in.') },
      },
    },
    '/discord/connect': {
      get: {
        tags: ['Profiles'],
        summary: 'Connect your Discord account (opens Discord)',
        description: 'For browsers: redirects to Discord to approve sharing your Discord name (scope `identify` only). Discord then returns you to `/discord/callback`.',
        security: optionalSignIn,
        responses: { 302: { description: 'To Discord (or to /login when signed out).' }, 503: err('Connecting Discord isn\'t switched on.') },
      },
    },
    '/discord/callback': {
      get: {
        tags: ['Profiles'],
        summary: 'Where Discord sends you back',
        description: 'Checks the one-time `state`, then saves your Discord name and redirects to `/account?discord=linked|cancelled|taken|error|off`.',
        security: optionalSignIn,
        parameters: [
          { name: 'code', in: 'query', schema: { type: 'string' } },
          { name: 'state', in: 'query', schema: { type: 'string' } },
        ],
        responses: { 302: { description: 'Back to /account (or /login when signed out).' } },
      },
    },
    '/member-courses/{memberCourseId}': {
      parameters: [param('memberCourseId', 'The course\'s id (11 letters, numbers, - or _), as in its share link `/made/{id}`.', 'k3J9xQ2mP0a')],
      get: {
        tags: ['Member courses'],
        summary: 'A member-made course',
        description: 'Anyone with the link can read it. Its maker also gets each lesson\'s Markdown (`body`).',
        security: optionalSignIn,
        responses: {
          200: ok(ref('MemberCourse'), 'The course with its lessons.'),
          304: notModified,
          404: err('No such course.'),
        },
      },
      put: {
        tags: ['Member courses'],
        summary: 'Save a course you made',
        description: 'Replaces the whole course. Each lesson\'s Markdown must render: pack codes must be real-looking, and only YouTube/Vimeo links may stand on their own line. Lines starting with `//` are notes only you see.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: ref('MemberCourseInput') } } },
        responses: {
          200: json(ref('MemberCourse'), 'Saved.'),
          401: err('Not signed in.'),
          403: err('Someone else made this course.'),
          404: err('No such course.'),
          422: err('A field is missing, too long, or a lesson doesn\'t render.'),
        },
      },
      delete: {
        tags: ['Member courses'],
        summary: 'Delete a course you made',
        security: signedIn,
        responses: {
          204: { description: 'Deleted.' },
          401: err('Not signed in.'),
          403: err('Someone else made this course.'),
          404: err('No such course.'),
        },
      },
    },
    '/users/me/replays': {
      get: {
        tags: ['Replay lab'],
        summary: 'Your replays',
        description: 'Newest first, without their tracks.',
        security: signedIn,
        responses: {
          200: ok({ type: 'object', properties: { replays: { type: 'array', items: ref('ReplaySummary') }, limits: { type: 'object' } } }, 'Your replays.'),
          304: notModified,
          401: err('Not signed in.'),
        },
      },
      post: {
        tags: ['Replay lab'],
        summary: 'Save a replay',
        description: 'Send what the Replay lab\'s reader (boxcars compiled to WebAssembly, `/vendor/replay-reader.wasm`) got out of a .replay file. The file itself is never uploaded. `track` is base64 of gzip of little-endian int16s, frame-major: the clock, then x, y, z, yaw×10000 and boost for the ball and each player, each column stored as the change from the frame before. Up to 30 replays per account, 15 uploads a day, 30 minutes each.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: ref('ReplayInput') } } },
        responses: {
          201: { ...json(ref('Replay'), 'Saved.'), headers: { Location: { description: 'The new replay.', schema: { type: 'string' } } } },
          401: err('Not signed in.'),
          409: err('You already have the most replays allowed.'),
          413: err('Too big.'),
          422: err('A field is missing or the track doesn\'t match the players and length.'),
          429: err('Too many uploads today.'),
        },
      },
    },
    '/replays/{replayId}': {
      parameters: [param('replayId', 'The replay\'s id (11 letters, numbers, - or _), as in its share link `/replays/{id}`.', 'k3J9xQ2mP0a')],
      get: {
        tags: ['Replay lab'],
        summary: 'A replay with its track and notes',
        description: 'Anyone with the link can watch it.',
        security: optionalSignIn,
        responses: {
          200: ok(ref('Replay'), 'The replay.'),
          304: notModified,
          404: err('No such replay.'),
        },
      },
      patch: {
        tags: ['Replay lab'],
        summary: 'Rename a replay, or say which player is you',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { title: { type: 'string', maxLength: 80 }, me: { type: 'integer', nullable: true, description: 'Index into `players`.' }, footage: { type: 'object', nullable: true, description: 'Null removes it. A recording of this game on YouTube, lined up with the replay.', properties: { youtube: { type: 'string', example: 'dQw4w9WgXcQ', description: 'YouTube video id (a full link is accepted on input).' }, offset: { type: 'number', description: 'Seconds into the video where the replay starts (video time = replay time + offset).' } } } } } } } },
        responses: {
          200: json(ref('Replay'), 'Saved.'),
          401: err('Not signed in.'),
          403: err('Someone else uploaded this replay.'),
          404: err('No such replay.'),
          422: err('A field is out of range.'),
        },
      },
      delete: {
        tags: ['Replay lab'],
        summary: 'Delete a replay and its notes',
        security: signedIn,
        responses: {
          204: { description: 'Deleted.' },
          401: err('Not signed in.'),
          403: err('Someone else uploaded this replay.'),
          404: err('No such replay.'),
        },
      },
    },
    '/replays/{replayId}/notes': {
      parameters: [param('replayId', 'The replay\'s id.', 'k3J9xQ2mP0a')],
      put: {
        tags: ['Replay lab'],
        summary: 'Save every note and drawing on a replay',
        description: 'Replaces them all. Each note is pinned to a moment (`t`, seconds) and holds text and/or drawings; drawing points are field positions in unreal units. Up to 150 notes, 40 drawings each.',
        security: signedIn,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['notes'], properties: { notes: { type: 'array', items: ref('ReplayNote') } } } } } },
        responses: {
          200: json({ type: 'object', properties: { notes: { type: 'array', items: ref('ReplayNote') }, updatedAt: { type: 'string', format: 'date-time' } } }, 'Saved.'),
          401: err('Not signed in.'),
          403: err('Someone else uploaded this replay.'),
          404: err('No such replay.'),
          422: err('A note is empty, too long, or a drawing is out of range.'),
        },
      },
    },
    '/ad-inquiries': {
      post: {
        tags: ['Advertising'],
        summary: 'Send an "advertise on RL Reps" message',
        description: 'Saves the message and emails it to the site owner, who replies by email. Limited to a few messages per IP address per day.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'message'],
                properties: {
                  name: { type: 'string', maxLength: 100, example: 'Sam Rivera' },
                  email: { type: 'string', format: 'email', maxLength: 254, example: 'sam@example.com' },
                  company: { type: 'string', maxLength: 100, example: 'Example Gear Co.' },
                  message: { type: 'string', minLength: 10, maxLength: 2000, example: 'We make controllers and would like the slide-in spot for a month.' },
                },
              },
            },
          },
        },
        responses: {
          202: json({ type: 'object', properties: { message: { type: 'string' } } }, 'Received.'),
          422: err('A field is missing or not valid.'),
          429: err('Too many messages from this address today.'),
        },
      },
    },
    '/assistant/questions': {
      post: {
        tags: ['Question bot'],
        summary: 'Ask the question bot',
        description: [
          'Answers a Rocket League practice question using every course on the site (Amazon Nova Micro on Bedrock).',
          'Lessons in the answer appear as `[[courseId/unitId]]`; the same lessons are listed in `lessons`.',
          'Send the earlier messages of the chat in `history` for follow-up questions.',
          'Limited per visitor (account, or IP address when signed out) and for the whole site per day.',
        ].join(' '),
        security: optionalSignIn,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['question'],
                properties: {
                  question: { type: 'string', maxLength: 500, example: 'How do I stop missing my aerials?' },
                  history: {
                    type: 'array',
                    description: 'Earlier messages in this chat, oldest first. Only the last 6 are used.',
                    items: { type: 'object', properties: { role: { type: 'string', enum: ['user', 'assistant'] }, content: { type: 'string' } } },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: json({
            type: 'object',
            properties: {
              answer: { type: 'string', example: 'Start with [[aerial-foundations/basic-aerial]]: jump, tilt back, then boost...' },
              lessons: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    courseId: { type: 'string' }, unitId: { type: 'string' }, title: { type: 'string' },
                    courseTitle: { type: 'string' }, category: { type: 'string' }, href: { type: 'string' },
                  },
                },
              },
              remainingToday: { type: 'integer', description: 'Questions you have left today.' },
            },
          }, 'The answer.'),
          422: err('The question is empty or too long.'),
          429: err('Daily question limit reached.'),
          502: err('The model could not answer; try again.'),
          503: err('The question bot isn\'t switched on (no API key).'),
        },
      },
    },
    '/password-resets': {
      post: {
        tags: ['Account'],
        summary: 'Forgot password: email a reset link',
        description: [
          'Emails a one-time link (valid 60 minutes) to the account\'s email address.',
          'Always answers 202 with the same message, whether or not the account exists, so it can\'t be used to find accounts.',
          'Limited to 3 emails per account per hour and 10 requests per caller per 15 minutes.',
        ].join(' '),
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['account'], properties: { account: { type: 'string', description: 'Email or username.', example: 'rick@example.com' } } },
            },
          },
        },
        responses: {
          202: json({ type: 'object', properties: { message: { type: 'string' } } }, 'If the account has an email, a reset link is on its way.'),
          422: err('`account` is empty.'),
          429: err('Too many requests; wait a few minutes.'),
          503: err('Sending email isn\'t set up on this server.'),
        },
      },
    },
    '/password-resets/confirm': {
      post: {
        tags: ['Account'],
        summary: 'Set a new password with a reset link',
        description: 'Uses the `token` from the emailed link (once). Signs you out everywhere else and signs you in here.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token', 'password'],
                properties: { token: { type: 'string' }, password: { type: 'string', format: 'password', minLength: 8, maxLength: 200 } },
              },
            },
          },
        },
        responses: {
          200: { ...json(ref('SignedIn'), 'Password changed and signed in.'), headers: { 'Set-Cookie': { schema: { type: 'string' } } } },
          400: err('The link has expired or was already used.'),
          422: err('The new password is too short or too long.'),
        },
      },
    },
    '/users/me/streak': {
      get: {
        tags: ['Progress'],
        summary: 'Get your practice streak',
        security: signedIn,
        responses: { 200: ok(ref('Streak'), 'Your streak.'), 304: notModified, 401: err('Not signed in.') },
      },
    },
    '/users/me/progress': {
      get: {
        tags: ['Progress'],
        summary: 'List every lesson you\'ve completed',
        security: signedIn,
        responses: {
          200: ok({
            type: 'object',
            properties: {
              courses: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    courseId: { type: 'string' },
                    unitCount: { type: 'integer' },
                    completedCount: { type: 'integer' },
                    completedUnits: {
                      type: 'array',
                      items: { type: 'object', properties: { unitId: { type: 'string' }, completedAt: { type: 'string', format: 'date-time' } } },
                    },
                  },
                },
              },
            },
          }, 'Progress for every course.'),
          304: notModified,
          401: err('Not signed in.'),
        },
      },
    },
    '/users/me/progress/{courseId}/{unitId}': {
      parameters: [courseId, unitId],
      get: {
        tags: ['Progress'],
        summary: 'Check whether you\'ve completed a lesson',
        security: signedIn,
        responses: {
          200: ok(ref('Progress'), 'Completed.'),
          304: notModified,
          401: err('Not signed in.'),
          404: err('No such lesson, or you haven\'t completed it.'),
        },
      },
      put: {
        tags: ['Progress'],
        summary: 'Mark a lesson done',
        description: 'Idempotent: marking it again keeps the first completion time. Counts toward today\'s streak.',
        security: signedIn,
        responses: {
          200: json(ref('Progress'), 'Already completed; nothing changed.'),
          201: { ...json(ref('Progress'), 'Marked done.'), headers: { Location: { schema: { type: 'string' } } } },
          401: err('Not signed in.'),
          404: err('No such course or lesson.'),
        },
      },
      delete: {
        tags: ['Progress'],
        summary: 'Undo a completed lesson',
        security: signedIn,
        responses: {
          204: { description: 'Not completed any more (also if it never was).' },
          401: err('Not signed in.'),
          404: err('No such course or lesson.'),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      cookieAuth: { type: 'apiKey', in: 'cookie', name: 'rlreps_session', description: 'Set by `POST /sessions` or `POST /users`.' },
    },
    schemas: {
      ReplaySummary: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          owner: { type: 'string' },
          title: { type: 'string' },
          meta: { type: 'object', properties: { map: { type: 'string' }, date: { type: 'string' }, matchType: { type: 'string' }, recordedBy: { type: 'string' }, teamSize: { type: 'integer' }, score: { type: 'array', items: { type: 'integer' } } } },
          duration: { type: 'number', description: 'Seconds.' },
          me: { type: 'integer', nullable: true },
          players: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, team: { type: 'integer', enum: [0, 1] } } } },
          noteCount: { type: 'integer' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          page: { type: 'string', example: '/replays/k3J9xQ2mP0a' },
          href: { type: 'string' },
        },
      },
      ReplayInput: {
        type: 'object',
        required: ['rate', 'frames', 'players', 'track'],
        properties: {
          title: { type: 'string', maxLength: 80 },
          meta: { type: 'object' },
          players: { type: 'array', maxItems: 8, items: { type: 'object', properties: { name: { type: 'string' }, team: { type: 'integer', enum: [0, 1] }, platform: { type: 'string' }, score: { type: 'integer' }, goals: { type: 'integer' }, assists: { type: 'integer' }, saves: { type: 'integer' }, shots: { type: 'integer' }, bot: { type: 'boolean' } } } },
          goals: { type: 'array', items: { type: 'object', properties: { t: { type: 'number' }, team: { type: 'integer' }, player: { type: 'string' } } } },
          rate: { type: 'integer', minimum: 5, maximum: 30, example: 10, description: 'Samples a second.' },
          frames: { type: 'integer' },
          channels: { type: 'integer', enum: [5, 8], default: 5, description: '5: x, y, z, yaw, boost. 8: x, y, z, rotation quaternion, boost.' },
          me: { type: 'integer', nullable: true },
          footage: { type: 'object', nullable: true, description: 'A recording of this game on YouTube, lined up with the replay.', properties: { youtube: { type: 'string', example: 'dQw4w9WgXcQ', description: 'YouTube video id (a full link is accepted on input).' }, offset: { type: 'number', description: 'Seconds into the video where the replay starts (video time = replay time + offset).' } } },
          track: { type: 'string', format: 'byte' },
        },
      },
      Replay: {
        allOf: [ref('ReplaySummary'), {
          type: 'object',
          properties: {
            goals: { type: 'array', items: { type: 'object' } },
            rate: { type: 'integer' },
            frames: { type: 'integer' },
            channels: { type: 'integer', enum: [5, 8] },
            footage: { type: 'object', nullable: true, description: 'A recording of this game on YouTube, lined up with the replay.', properties: { youtube: { type: 'string', example: 'dQw4w9WgXcQ', description: 'YouTube video id (a full link is accepted on input).' }, offset: { type: 'number', description: 'Seconds into the video where the replay starts (video time = replay time + offset).' } } },
            track: { type: 'string', format: 'byte' },
            notes: { type: 'array', items: ref('ReplayNote') },
            mine: { type: 'boolean', description: 'You uploaded it (you can add notes).' },
          },
        }],
      },
      ReplayNote: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          t: { type: 'number', description: 'Seconds into the replay.' },
          text: { type: 'string', maxLength: 500 },
          pause: { type: 'boolean', description: 'Playback stops here so viewers can read it.' },
          view: { type: 'string', enum: ['field', '3d', 'footage'], default: 'field', description: 'Where it was drawn. Overhead points are field units (±7000); 3D and footage points are screen positions, 0–10000 across and down.' },
          cam: { type: 'object', description: '3D notes only: the camera it was drawn with.', properties: { mode: { type: 'string', enum: ['ball', 'car', 'free'] }, follow: { type: 'integer', nullable: true }, orbit: { type: 'array', items: { type: 'number' }, description: 'Free camera: yaw°, pitch°, distance.' } } },
          shapes: { type: 'array', maxItems: 40, items: { type: 'object', properties: { type: { type: 'string', enum: ['pen', 'line', 'arrow', 'circle'] }, color: { type: 'string', enum: ['#ff7a1a', '#4da3ff', '#ffd23f', '#ff4d6d', '#4ade80', '#ffffff'] }, points: { type: 'array', items: { type: 'array', items: { type: 'integer' } } } } } },
        },
      },
      PlayerProfile: {
        type: 'object',
        description: 'A player\'s own profile. Every field is optional.',
        properties: {
          rank: { type: 'string', example: 'Champion II' },
          playlist: { type: 'string', example: '2v2 Doubles' },
          goals: { type: 'array', items: { type: 'string' }, maxItems: 4, example: ['Air dribbles', 'Rotations'] },
          playstyle: { type: 'string', example: 'Playmaker' },
          platform: { type: 'string', example: 'PC' },
          region: { type: 'string', example: 'US East' },
          hitbox: { type: 'string', example: 'Octane' },
          lookingForTeam: { type: 'boolean' },
          bio: { type: 'string', maxLength: 200 },
          color: { type: 'string', example: 'blue' },
        },
      },
      Profile: {
        type: 'object',
        properties: {
          username: { type: 'string' },
          memberSince: { type: 'string', format: 'date', nullable: true },
          profile: { allOf: [ref('PlayerProfile')], description: 'Their own choices, plus `rankTier` (the rank\'s colour family) when a rank is set.' },
          stats: { type: 'object', properties: { lessonsDone: { type: 'integer' }, coursesFinished: { type: 'integer' }, streak: { type: 'integer', description: 'Days in a row with practice.' } } },
          discord: { type: 'object', nullable: true, description: 'Their Discord account, verified by signing in with Discord.', properties: { username: { type: 'string' }, globalName: { type: 'string', nullable: true }, verified: { type: 'boolean' } } },
          page: { type: 'string', example: '/u/blain' },
          href: { type: 'string' },
          conversation: { type: 'string', nullable: true, enum: ['accepted', 'request-sent', 'request-received', null], description: 'Signed in only: your chat with them.' },
          youBlocked: { type: 'boolean', description: 'Signed in only.' },
          friendship: { type: 'string', nullable: true, enum: ['friends', 'request-sent', 'request-received', null], description: 'Signed in only.' },
          since: { type: 'string', format: 'date-time', description: 'In your friends list: when you became friends (or asked).' },
        },
      },
      Conversation: {
        type: 'object',
        description: 'A chat with one player (`kind: direct`) or a group chat (`kind: group`, with `id`, `name`, `members`, `createdBy` instead of `with`).',
        properties: {
          kind: { type: 'string', enum: ['direct', 'group'] },
          id: { type: 'string', description: 'Groups only.' },
          name: { type: 'string', description: 'Groups only.' },
          members: { type: 'array', items: { type: 'string' }, description: 'Groups only.' },
          createdBy: { type: 'string', description: 'Groups only.' },
          with: { type: 'string', description: 'The other player\'s username (direct chats).' },
          status: { type: 'string', enum: ['accepted', 'request-sent', 'request-received'] },
          unread: { type: 'integer' },
          last: { type: 'object', nullable: true, properties: { from: { type: 'string' }, text: { type: 'string' }, pack: { type: 'string', nullable: true }, at: { type: 'string', format: 'date-time' } } },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          page: { type: 'string', example: '/messages/blain' },
          href: { type: 'string' },
        },
      },
      GroupChat: {
        type: 'object',
        properties: { conversation: ref('Conversation'), members: { type: 'array', items: ref('Profile') }, messages: { type: 'array', items: ref('Message') } },
      },
      Message: {
        type: 'object',
        properties: {
          system: { type: 'boolean', description: 'A note like "amy started the group" (groups).' },
          hidden: { type: 'boolean', description: 'From a player you blocked: text and pack removed.' },
          id: { type: 'string' },
          from: { type: 'string' },
          text: { type: 'string', description: 'Plain text (show it as text, not HTML).' },
          pack: { type: 'object', nullable: true, properties: { code: { type: 'string' }, name: { type: 'string' }, creator: { type: 'string', nullable: true }, difficulty: { type: 'string', nullable: true }, onSite: { type: 'boolean', description: 'One of the packs in RL Reps lessons.' } } },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      MessageInput: {
        type: 'object',
        description: 'Text, a training pack, or both.',
        properties: {
          text: { type: 'string', maxLength: 1000 },
          pack: { type: 'object', required: ['code'], properties: { code: { type: 'string', example: '0A40-E21D-61C1-49C6' }, name: { type: 'string', maxLength: 60, description: 'Used only for packs not on RL Reps.' } } },
        },
      },
      Pagination: {
        type: 'object',
        properties: {
          page: { type: 'integer', example: 2 },
          perPage: { type: 'integer', example: 12 },
          total: { type: 'integer', example: 30 },
          totalPages: { type: 'integer', example: 3 },
          links: {
            type: 'object',
            properties: {
              first: { type: 'string', example: '/api/v1/courses?perPage=12&page=1' },
              prev: { type: 'string', nullable: true },
              next: { type: 'string', nullable: true },
              last: { type: 'string' },
            },
          },
        },
      },
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: {
                type: 'string',
                enum: ['bad_request', 'unauthorized', 'wrong_credentials', 'wrong_password', 'not_found', 'method_not_allowed', 'username_taken', 'email_taken',
                  'invalid_token', 'too_many_requests', 'email_unavailable',
                  'too_large', 'unsupported_media_type', 'invalid_input', 'server_error'],
              },
              message: { type: 'string', example: 'Course not found.' },
            },
          },
        },
      },
      CourseSummary: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'air-dribbling' },
          title: { type: 'string', example: 'Air Dribbling' },
          game: { type: 'string', example: 'Rocket League' },
          summary: { type: 'string' },
          level: { type: 'string', example: 'Advanced' },
          section: { type: 'string', example: 'Advanced' },
          category: { type: 'string', enum: ['defense', 'offense', 'boost-recovery', 'aerial'], example: 'offense', description: 'What the course trains.' },
          categoryLabel: { type: 'string', example: 'Offense' },
          cover: ref('Picture'),
          estimatedMinutes: { type: 'integer', nullable: true },
          unitCount: { type: 'integer' },
          completedCount: { type: 'integer', description: 'Lessons you\'ve completed; 0 when signed out.' },
          href: { type: 'string', example: '/api/v1/courses/air-dribbling' },
        },
      },
      Course: {
        allOf: [ref('CourseSummary'), {
          type: 'object',
          properties: {
            description: { type: 'string', description: 'HTML.' },
            units: { type: 'array', items: ref('Unit') },
          },
        }],
      },
      Unit: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'carry-the-ball' },
          courseId: { type: 'string', example: 'air-dribbling' },
          title: { type: 'string' },
          type: { type: 'string', enum: ['text', 'video', 'drill'] },
          reps: { type: 'integer', nullable: true, description: 'Target reps for a drill.' },
          minutes: { type: 'integer', nullable: true },
          video: {
            type: 'object',
            nullable: true,
            properties: { kind: { type: 'string', enum: ['iframe', 'file'] }, src: { type: 'string' } },
          },
          cover: ref('Picture'),
          html: { type: 'string', description: 'The lesson, rendered to HTML.' },
          packs: { type: 'array', items: ref('UnitPack') },
          completedAt: { type: 'string', format: 'date-time', nullable: true, description: 'Null when not completed or signed out.' },
          href: { type: 'string' },
        },
      },
      CourseTemplate: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'mechanic' },
          title: { type: 'string', example: 'Teach a mechanic' },
          blurb: { type: 'string' },
          example: { type: 'string' },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', example: 'name' },
                type: { type: 'string', enum: ['text', 'choice'] },
                label: { type: 'string' },
                hint: { type: 'string' },
                placeholder: { type: 'string' },
                required: { type: 'boolean' },
                default: { type: 'string' },
                options: { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } } } },
              },
            },
          },
        },
      },
      MemberCourseSummary: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'k3J9xQ2mP0a' },
          owner: { type: 'string', example: 'rookie_rick' },
          template: { type: 'string', example: 'mechanic' },
          title: { type: 'string', example: 'Ceiling shots' },
          summary: { type: 'string' },
          category: { type: 'string', enum: ['defense', 'offense', 'boost-recovery', 'aerial'] },
          categoryLabel: { type: 'string' },
          level: { type: 'string', nullable: true, enum: ['Beginner', 'Intermediate', 'Advanced', null] },
          unitCount: { type: 'integer' },
          estimatedMinutes: { type: 'integer', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          page: { type: 'string', example: '/made/k3J9xQ2mP0a', description: 'Share link on the site.' },
          href: { type: 'string' },
        },
      },
      MemberCourse: {
        allOf: [ref('MemberCourseSummary'), {
          type: 'object',
          properties: {
            mine: { type: 'boolean', description: 'True when you made it.' },
            units: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  number: { type: 'integer', example: 1 },
                  title: { type: 'string' },
                  type: { type: 'string', enum: ['text', 'drill'] },
                  minutes: { type: 'integer', nullable: true },
                  reps: { type: 'integer', nullable: true },
                  html: { type: 'string', description: 'The lesson, rendered to HTML.' },
                  packs: { type: 'array', items: ref('UnitPack') },
                  body: { type: 'string', description: 'The lesson\'s Markdown. Only for its maker.' },
                },
              },
            },
          },
        }],
      },
      MemberCourseInput: {
        type: 'object',
        required: ['title', 'category', 'units'],
        properties: {
          title: { type: 'string', maxLength: 80 },
          summary: { type: 'string', maxLength: 240 },
          category: { type: 'string', enum: ['defense', 'offense', 'boost-recovery', 'aerial'] },
          level: { type: 'string', enum: ['', 'Beginner', 'Intermediate', 'Advanced'] },
          units: {
            type: 'array',
            minItems: 1,
            maxItems: 15,
            items: {
              type: 'object',
              required: ['title'],
              properties: {
                title: { type: 'string', maxLength: 80 },
                type: { type: 'string', enum: ['text', 'drill'] },
                minutes: { type: 'integer', minimum: 0, maximum: 120, nullable: true },
                reps: { type: 'integer', minimum: 0, maximum: 200, nullable: true },
                body: { type: 'string', maxLength: 6000, description: 'Markdown.' },
              },
            },
          },
        },
      },
      Picture: {
        type: 'object',
        nullable: true,
        description: 'A Rocket League screenshot (used under license from Epic Games), or null.',
        properties: {
          src: { type: 'string', example: '/media/air-dribbling/media/cover.jpg' },
          alt: { type: 'string' },
          clip: { type: 'string', example: '/media/air-dribbling/media/cover-clip.mp4', description: 'Optional short muted looping video of the same moment, played on cards like a GIF. The picture is its poster.' },
        },
      },
      UnitPack: {
        type: 'object',
        properties: {
          code: { type: 'string', pattern: '^[0-9A-F]{4}(-[0-9A-F]{4}){3}$', example: 'D74D-FB19-06F3-CC67' },
          name: { type: 'string' },
          creator: { type: 'string', nullable: true },
          difficulty: { type: 'string', nullable: true },
          why: { type: 'string', nullable: true, description: 'Why this pack fits the lesson.' },
          featured: { type: 'boolean', description: 'Featured by Psyonix.' },
        },
      },
      Pack: {
        type: 'object',
        properties: {
          code: { type: 'string', example: 'D74D-FB19-06F3-CC67' },
          name: { type: 'string', example: 'Realistic Air Dribbles' },
          creator: { type: 'string', nullable: true, example: 'WayProtein' },
          difficulty: { type: 'string', nullable: true, example: 'Champion' },
          featured: { type: 'boolean' },
          tier: { type: 'string', nullable: true, enum: ['beginner', 'intermediate', 'advanced', 'expert', null], description: 'The difficulty grouped into four tiers; null when the pack has none.' },
          categories: { type: 'array', items: { type: 'string' }, description: 'Categories of the courses that use it.' },
          usedIn: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                courseId: { type: 'string' }, courseTitle: { type: 'string' }, unitId: { type: 'string' }, unitTitle: { type: 'string' },
                category: { type: 'string' }, categoryLabel: { type: 'string' }, why: { type: 'string', nullable: true }, href: { type: 'string' },
              },
            },
          },
          href: { type: 'string' },
        },
      },
      SignedIn: {
        type: 'object',
        properties: { username: { type: 'string', example: 'rookie_rick' }, href: { type: 'string' } },
      },
      Streak: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'Days in a row with at least one completed lesson.' },
          practicedToday: { type: 'boolean' },
        },
      },
      Me: {
        type: 'object',
        properties: {
          username: { type: 'string' },
          email: { type: 'string', nullable: true, description: 'Null for older accounts that haven\'t added one.' },
          streak: ref('Streak'),
          unreadMessages: { type: 'integer', description: 'New messages and waiting message requests.' },
          friendRequests: { type: 'integer', description: 'Friend requests waiting for you.' },
          discord: { type: 'object', nullable: true, properties: { username: { type: 'string' }, globalName: { type: 'string', nullable: true }, verified: { type: 'boolean' } } },
          discordAvailable: { type: 'boolean', description: 'Whether connecting Discord is switched on.' },
          resume: {
            type: 'object',
            nullable: true,
            description: 'The course you touched last and its next unfinished lesson.',
            properties: {
              courseId: { type: 'string' },
              courseTitle: { type: 'string' },
              nextUnitId: { type: 'string', nullable: true },
              nextUnitTitle: { type: 'string', nullable: true },
              finished: { type: 'boolean' },
            },
          },
          links: { type: 'object', additionalProperties: { type: 'string' } },
        },
      },
      Progress: {
        type: 'object',
        properties: {
          courseId: { type: 'string' },
          unitId: { type: 'string' },
          completedAt: { type: 'string', format: 'date-time' },
          courseCompletedCount: { type: 'integer' },
          streak: ref('Streak'),
          href: { type: 'string' },
        },
      },
    },
  },
};

module.exports = { spec };
