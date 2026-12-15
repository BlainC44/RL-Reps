// Courses made by members ("Make a course", /create). Private to their maker, who
// can share them by link (/made/<id>). Not listed on the homepage or in search.
//
// A member course: { id, owner, template, title, summary, category, level,
//   units: [{ title, type: 'text'|'drill', minutes, reps, body }], createdAt, updatedAt }
// body is Markdown (lib/markdown.js). Lines starting with "//" are notes for the
// maker only (tips from the guide); viewers never see them.
//
// The clickable guide's starting points are TEMPLATES below: each asks a few
// questions and builds a ready-made outline the member then fills in.

const crypto = require('node:crypto');
const { renderMarkdown, toEmbed } = require('./markdown');
const { CATEGORIES } = require('./courses');

const LEVELS = ['Beginner', 'Intermediate', 'Advanced'];
const UNIT_TYPES = ['text', 'drill'];
const LIMITS = { courses: 25, units: 15, title: 80, summary: 240, body: 6000, minutes: 120, reps: 200, name: 60 };
const ID = /^[A-Za-z0-9_-]{11}$/;

const categoryOptions = Object.entries(CATEGORIES).map(([value, label]) => ({ value, label }));
const levelOptions = LEVELS.map((l) => ({ value: l, label: l }));

// ---------- the guide's starting points ----------
// Question types: "text" (a short answer) or "choice" (clickable options).
const TEMPLATES = [
  {
    id: 'mechanic',
    title: 'Teach a mechanic',
    blurb: 'Break one skill (a ceiling shot, a fast aerial, a flick…) into a read-first lesson and step-by-step drills.',
    example: 'e.g. "Ceiling shots" → What it is + 2 drills',
    questions: [
      { name: 'name', type: 'text', label: 'Which mechanic?', placeholder: 'e.g. Ceiling shots', required: true },
      { name: 'category', type: 'choice', label: 'What kind of skill is it?', options: categoryOptions, default: 'aerial' },
      { name: 'level', type: 'choice', label: 'Who is it for?', options: levelOptions, default: 'Intermediate' },
      { name: 'drills', type: 'choice', label: 'How many drills?', hint: 'Each drill is one step towards the full mechanic.', options: [1, 2, 3].map((n) => ({ value: String(n), label: `${n} drill${n > 1 ? 's' : ''}` })), default: '2' },
    ],
  },
  {
    id: 'playlist',
    title: 'Training pack playlist',
    blurb: 'A run of custom training packs in order, with why each one is there and how many reps to do.',
    example: 'e.g. "Shooting warm-up" → 5 packs',
    questions: [
      { name: 'name', type: 'text', label: 'What does the playlist train?', placeholder: 'e.g. Shooting warm-up', required: true },
      { name: 'category', type: 'choice', label: 'What kind of skill?', options: categoryOptions, default: 'offense' },
      { name: 'level', type: 'choice', label: 'Who is it for?', options: levelOptions, default: 'Intermediate' },
      { name: 'packs', type: 'choice', label: 'How many packs?', options: [3, 5, 8].map((n) => ({ value: String(n), label: `${n} packs` })), default: '5' },
    ],
  },
  {
    id: 'routine',
    title: 'Daily practice routine',
    blurb: 'A timed session to run every day: warm-up, one focus drill, then games to use it for real.',
    example: 'e.g. "Aerial day" → warm-up, focus drill, games',
    questions: [
      { name: 'name', type: 'text', label: 'What is the routine for?', placeholder: 'e.g. Aerial day', required: true },
      { name: 'category', type: 'choice', label: 'Main focus', options: categoryOptions, default: 'aerial' },
      { name: 'level', type: 'choice', label: 'Who is it for?', options: levelOptions, default: 'Beginner' },
      { name: 'minutes', type: 'choice', label: 'How long a session?', options: [20, 30, 45, 60].map((n) => ({ value: String(n), label: `${n} min` })), default: '30' },
    ],
  },
];

const TEMPLATE_BY_ID = Object.fromEntries(TEMPLATES.map((t) => [t.id, t]));

// One lesson the maker fills in. Tip lines ("// …") show only while editing.
const lines = (...l) => l.join('\n');

function mechanicIntro(name) {
  return lines(
    '// This lesson is read before the drills. Replace the example text with your own words.',
    '# What it is',
    `${name} is … (one or two sentences a new player understands).`,
    '',
    '# When to use it',
    '- In a match, it works best when …',
    '- Skip it when …',
    '',
    '# What you\'ll practice',
    '1. First drill: …',
    '2. Next: …',
    '',
    '// Tip: add a real gameplay clip with the "YouTube clip" button. It shows as a player.',
  );
}

function drillBody(step) {
  return lines(
    '# Goal',
    `One sentence: what a good rep of ${step} looks like.`,
    '',
    '// Add a YouTube clip of it in a real match here ("YouTube clip" button).',
    '',
    '# Cues',
    '1. First thing to do.',
    '2. Then …',
    '3. Finish by …',
    '',
    '# Common mistakes',
    '- **Mistake:** what goes wrong. **Fix:** what to do instead.',
    '',
    '# Setup',
    'Where to practice it: Free Play, a training pack, or a workshop map.',
    '',
    '# Training packs',
    '// Add packs with the "Training pack" button. Only use codes you have tried yourself.',
    '',
    '# A rep counts when…',
    '- You …',
  );
}

function packBody(n) {
  return lines(
    '# Why this pack',
    `What pack ${n} trains, and why it comes at this point in the playlist.`,
    '',
    '# Training packs',
    '// Add this step\'s pack with the "Training pack" button.',
    '',
    '# Focus on',
    '- One thing to think about on every shot.',
    '',
    '# A rep counts when…',
    '- You …',
  );
}

const finished = (extra) => lines(
  '# Wrap-up',
  extra,
  '',
  '- Run it again tomorrow and see if it feels easier.',
  '- Take it into a few casual games.',
  '',
  'You finished the course 🎉',
);

// Turns a template and the guide's answers into a new course (not saved yet).
function buildFromTemplate(templateId, answers = {}) {
  const t = TEMPLATE_BY_ID[templateId];
  if (!t) throw new MemberCourseError(`"template" must be one of: ${TEMPLATES.map((x) => x.id).join(', ')}.`);
  const a = {};
  for (const q of t.questions) {
    let v = String(answers[q.name] ?? '').trim();
    if (q.type === 'choice' && !q.options.some((o) => o.value === v)) v = q.default;
    if (q.type === 'text') {
      if (q.required && !v) throw new MemberCourseError(`Answer "${q.label}"`);
      if (v.length > LIMITS.name) throw new MemberCourseError(`Keep "${q.label}" to ${LIMITS.name} characters.`);
    }
    a[q.name] = v;
  }
  const name = a.name;
  const base = { template: t.id, category: a.category, level: a.level };

  if (t.id === 'mechanic') {
    const drills = Number(a.drills);
    const steps = drills === 1 ? ['the full move'] : drills === 2 ? ['the first half', 'the full move'] : ['the first part', 'the middle part', 'the full move'];
    return {
      ...base,
      title: name,
      summary: `Learn ${name} step by step, then drill it until it's automatic.`,
      units: [
        { title: `Read first: ${name}`, type: 'text', minutes: 3, reps: null, body: mechanicIntro(name) },
        ...steps.map((s, i) => ({ title: `Drill ${i + 1}: ${s}`, type: 'drill', minutes: 10, reps: 20, body: drillBody(s) })),
        { title: 'Putting it together', type: 'text', minutes: 2, reps: null, body: finished(`You can now … Keep ${name} in your warm-up for a week.`) },
      ],
    };
  }

  if (t.id === 'playlist') {
    const n = Number(a.packs);
    return {
      ...base,
      title: name,
      summary: `${n} training packs in order for ${name.toLowerCase()}. Copy each code, run the reps, move on.`,
      units: [
        { title: 'How to run this playlist', type: 'text', minutes: 2, reps: null, body: lines(
          '# How it works',
          `Run the packs in order. Each one has a rep target; hit it, then move to the next.`,
          '',
          '# Before you start',
          '- In Rocket League: **Training → Custom Training → Enter code**.',
          '- Turn on "Shuffle" only when the pack says so.',
        ) },
        ...Array.from({ length: n }, (_, i) => ({ title: `Pack ${i + 1}`, type: 'drill', minutes: 5, reps: 10, body: packBody(i + 1) })),
        { title: 'Done for today', type: 'text', minutes: 1, reps: null, body: finished('That\'s the playlist. Note which pack felt hardest; start there next time.') },
      ],
    };
  }

  // routine: warm-up 25%, focus 50%, games 25%
  const total = Number(a.minutes);
  const warm = Math.max(5, Math.floor(total / 4 / 5) * 5);
  const games = warm;
  const focus = total - warm - games;
  return {
    ...base,
    title: name,
    summary: `A ${total}-minute daily routine: warm up, drill one thing, then use it in games.`,
    units: [
      { title: `Warm-up (${warm} min)`, type: 'drill', minutes: warm, reps: null, body: lines(
        '# Goal',
        'Get your hands moving before the hard part.',
        '',
        '# What to do',
        '- Free Play: hit the ball around, fast aerials, recoveries.',
        '- Or a warm-up training pack.',
        '',
        '# Training packs',
        '// Optional: add a warm-up pack with the "Training pack" button.',
      ) },
      { title: `Focus drill (${focus} min)`, type: 'drill', minutes: focus, reps: 30, body: lines(
        '# Goal',
        'The one thing this routine trains: …',
        '',
        '# Cues',
        '1. …',
        '2. …',
        '',
        '# Training packs',
        '// Add the pack you use for this with the "Training pack" button.',
        '',
        '# A rep counts when…',
        '- You …',
      ) },
      { title: `Games (${games} min)`, type: 'text', minutes: games, reps: null, body: finished('Play casual or ranked and try the focus skill at least three times a game. Don\'t worry about missing.') },
    ],
  };
}

// ---------- checking and showing ----------
class MemberCourseError extends Error {}

const intOrNull = (v, max, label) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new MemberCourseError(`${label} must be a whole number from 0 to ${max}.`);
  return n || null;
};

// Checks a course from the editor (or a template) and returns the fields to keep.
// Every lesson must render: bad pack codes, unclosed dropdowns or a picture that
// isn't a YouTube/Vimeo link are refused with a message naming the lesson.
function checkCourse(input) {
  const s = (v) => String(v ?? '').trim();
  const title = s(input.title);
  if (!title) throw new MemberCourseError('Give your course a title.');
  if (title.length > LIMITS.title) throw new MemberCourseError(`Keep the title to ${LIMITS.title} characters.`);
  const summary = s(input.summary);
  if (summary.length > LIMITS.summary) throw new MemberCourseError(`Keep the summary to ${LIMITS.summary} characters.`);
  const category = s(input.category);
  if (!CATEGORIES[category]) throw new MemberCourseError(`"category" must be one of: ${Object.keys(CATEGORIES).join(', ')}.`);
  const level = s(input.level);
  if (level && !LEVELS.includes(level)) throw new MemberCourseError(`"level" must be one of: ${LEVELS.join(', ')}.`);
  if (!Array.isArray(input.units) || !input.units.length) throw new MemberCourseError('A course needs at least one lesson.');
  if (input.units.length > LIMITS.units) throw new MemberCourseError(`A course can have up to ${LIMITS.units} lessons.`);
  const units = input.units.map((u, i) => {
    const label = `Lesson ${i + 1}`;
    if (!u || typeof u !== 'object') throw new MemberCourseError(`${label} is empty.`);
    const ut = s(u.title);
    if (!ut) throw new MemberCourseError(`${label} needs a title.`);
    if (ut.length > LIMITS.title) throw new MemberCourseError(`${label}: keep the title to ${LIMITS.title} characters.`);
    const type = UNIT_TYPES.includes(u.type) ? u.type : 'text';
    const body = String(u.body ?? '').replace(/\r\n?/g, '\n');
    if (body.length > LIMITS.body) throw new MemberCourseError(`${label} is too long (${LIMITS.body} characters at most).`);
    const unit = {
      title: ut,
      type,
      minutes: intOrNull(u.minutes, LIMITS.minutes, `${label}: minutes`),
      reps: type === 'drill' ? intOrNull(u.reps, LIMITS.reps, `${label}: reps`) : null,
      body,
    };
    try {
      renderUnit(unit);
    } catch (err) {
      throw new MemberCourseError(`${label} ("${ut}"): ${err.message}`);
    }
    return unit;
  });
  return { title, summary, category, level, units };
}

const mediaRules = {
  resolveMedia() {
    throw new Error('pictures can\'t be uploaded yet. Put a YouTube or Vimeo link on its own line instead.');
  },
  checkFigure(url) {
    const embed = toEmbed(url);
    if (!embed || embed.kind !== 'iframe') throw new Error(`only YouTube or Vimeo links can go on their own line (${url.slice(0, 60)}).`);
  },
};

function renderUnit(unit) {
  const packs = [];
  // Drop the maker's tip lines, then any heading left with nothing under it
  // (e.g. "# Training packs" before any pack was added).
  const kept = unit.body.split('\n').filter((l) => !/^\s*\/\//.test(l));
  const isHeading = (l) => /^#{1,4}\s/.test(l);
  const text = kept.filter((l, i) => {
    if (!isHeading(l)) return true;
    const next = kept.slice(i + 1).find((x) => x.trim());
    return next !== undefined && !isHeading(next);
  }).join('\n');
  const html = renderMarkdown(text, { ...mediaRules, onPack: (p) => packs.push(p) });
  return { html, packs };
}

const newId = () => crypto.randomBytes(8).toString('base64url');
const isId = (id) => ID.test(String(id));

module.exports = { TEMPLATES, LEVELS, LIMITS, buildFromTemplate, checkCourse, renderUnit, MemberCourseError, newId, isId };
