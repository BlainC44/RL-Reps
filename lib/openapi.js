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
        summary: 'List training packs',
        security: [],
        parameters: [pageParam, perPageParam(20)],
        responses: {
          200: { ...ok({ type: 'object', properties: { packs: { type: 'array', items: ref('Pack') }, pagination: ref('Pagination') } }, 'One page of packs; each pack once, with the lessons that use it.'), headers: { ...etagHeader, ...linkHeader } },
          304: notModified,
          422: badPage,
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
          usedIn: {
            type: 'array',
            items: {
              type: 'object',
              properties: { courseId: { type: 'string' }, unitId: { type: 'string' }, why: { type: 'string', nullable: true }, href: { type: 'string' } },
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
