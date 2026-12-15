// A player's profile: the choices they make about themselves (rank, goals,
// playstyle…) plus a short bio. Every field is optional. Choices are picked
// from the lists below (served at GET /api/v1/profile-options for the editor);
// anything else is refused with 422, so a profile can only hold what's listed here
// and a plain-text bio.

const RANKS = [
  'Unranked',
  ...['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Champion', 'Grand Champion'].flatMap((r) => [`${r} I`, `${r} II`, `${r} III`]),
  'Supersonic Legend',
];

// The colour family of each rank, for the badge on profiles.
function rankTier(rank) {
  if (!rank || rank === 'Unranked') return 'unranked';
  if (rank === 'Supersonic Legend') return 'ssl';
  return rank.replace(/ I+$/, '').toLowerCase().replace(/ /g, '-');
}

const OPTIONS = {
  rank: { label: 'Current rank', kind: 'one', choices: RANKS },
  goalRank: { label: 'Rank I’m aiming for', kind: 'one', choices: RANKS.filter((r) => r !== 'Unranked') },
  playlist: { label: 'Main playlist', kind: 'one', choices: ['1v1 Duel', '2v2 Doubles', '3v3 Standard', 'Hoops', 'Rumble', 'Dropshot', 'Snow Day', 'Heatseeker', 'Casual only'] },
  goals: {
    label: 'What I’m working on', kind: 'many', max: 4,
    choices: ['Ranking up', 'Aerial control', 'Air dribbles', 'Flip resets', 'Shooting power', 'Consistent shots', 'Flicks', 'Defense and saves', 'Rotations', 'Passing plays', 'Boost management', 'Kickoffs', 'Recoveries', 'Wave dashes', 'Playing every day', 'Tournaments'],
  },
  playstyle: { label: 'Playstyle', kind: 'one', choices: ['Mechanical', 'Team player', 'Playmaker', 'Striker', 'Defensive anchor', 'All-rounder', 'Chill and casual'] },
  platform: { label: 'Platform', kind: 'one', choices: ['PC', 'PlayStation', 'Xbox', 'Switch'] },
  region: { label: 'Region', kind: 'one', choices: ['US East', 'US Central', 'US West', 'Europe', 'Oceania', 'South America', 'Middle East', 'Asia', 'Southern Africa'] },
  hitbox: { label: 'Favourite hitbox', kind: 'one', choices: ['Octane', 'Dominus', 'Plank', 'Breakout', 'Hybrid', 'Merc'] },
  lookingForTeam: { label: 'Looking for teammates', kind: 'flag' },
  bio: { label: 'About me', kind: 'text', max: 200 },
};

const COLORS = ['orange', 'blue', 'teal', 'green', 'purple', 'pink', 'red', 'gold'];
OPTIONS.color = { label: 'Profile colour', kind: 'one', choices: COLORS };

// Checks a profile sent by the editor. Returns the cleaned profile, or a list
// of problems ({ field, message }) when something isn't allowed.
function cleanProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { problems: [{ field: 'profile', message: 'Send the profile as an object.' }] };
  const out = {};
  const problems = [];
  for (const field of Object.keys(input)) {
    if (!OPTIONS[field]) problems.push({ field, message: 'This isn’t a profile field.' });
  }
  for (const [field, opt] of Object.entries(OPTIONS)) {
    const v = input[field];
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (opt.kind === 'one') {
      if (!opt.choices.includes(v)) problems.push({ field, message: `Pick one of the listed ${opt.label.toLowerCase()} choices.` });
      else out[field] = v;
    } else if (opt.kind === 'many') {
      if (!Array.isArray(v) || v.some((x) => !opt.choices.includes(x))) problems.push({ field, message: 'Pick from the listed choices.' });
      else if (new Set(v).size > opt.max) problems.push({ field, message: `Pick up to ${opt.max}.` });
      else out[field] = [...new Set(v)];
    } else if (opt.kind === 'flag') {
      if (typeof v !== 'boolean') problems.push({ field, message: 'Must be true or false.' });
      else if (v) out[field] = true;
    } else if (opt.kind === 'text') {
      const text = typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : null;
      if (text == null) problems.push({ field, message: 'Must be text.' });
      else if (text.length > opt.max) problems.push({ field, message: `Keep it to ${opt.max} characters.` });
      else if (text) out[field] = text;
    }
  }
  return problems.length ? { problems } : { profile: out };
}

// The lists, as the editor needs them.
function profileOptions() {
  return {
    fields: Object.entries(OPTIONS).map(([name, o]) => ({ name, label: o.label, kind: o.kind, ...(o.choices ? { choices: o.choices } : {}), ...(o.max ? { max: o.max } : {}) })),
  };
}

module.exports = { cleanProfile, profileOptions, rankTier, RANKS, OPTIONS };
