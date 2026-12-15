// Search across courses, lessons and training packs.
//
// Built once at startup from the loaded courses, so every new course folder is
// searchable automatically. Matching is forgiving:
//   - every word you type must match somewhere (more words = narrower results)
//   - word starts count ("aer" finds "aerial"), and small typos are allowed ("dribbel")
//   - a course's initials work too ("far" → Free Air Roll, "dar" → Directional Air Roll)
// Titles count more than summaries, which count more than lesson text.

const WEIGHTS = { title: 6, initials: 6, joined: 5, lessons: 4, tags: 3, skills: 2, summary: 2, units: 1.5, text: 1, code: 6 };

// Everyday words for each course category, so a pack search for "saves" or
// "scoring" finds packs from the matching courses.
const CATEGORY_WORDS = {
  defense: 'defense defending defend saves save goalie keeper shadow clears clear backboard',
  offense: 'offense attacking attack shooting shots shot scoring score goals finishing',
  'boost-recovery': 'boost recovery recoveries movement speed landing pathing',
  aerial: 'aerial aerials air car control flying',
};

// Lowercase, strip accents and punctuation: "Shooting & Power-Shooting" → "shooting power shooting".
function normalize(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const words = (s) => normalize(s).split(' ').filter(Boolean);

function htmlToText(html) {
  return String(html || '')
    .replace(/<div class="packs">[\s\S]*?<p class="packs-how">[\s\S]*?<\/p><\/div>/g, ' ') // packs are searched on their own
    .replace(/<h[1-6]>[\s\S]*?<\/h[1-6]>/g, ' ') // section headings like "Goal" and "Cues" are the same in every lesson
    .replace(/<span class="chip">[\s\S]*?<\/span>/g, ' ') // "Real gameplay · YouTube" labels
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Edit distance of at most one (one letter added, removed, changed or swapped).
function withinOne(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // changed letter
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swapped letters
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

// How well one typed word matches one word in the text (0 = not at all).
function wordMatch(q, w) {
  if (w === q) return 1;
  if (q.length >= 2 && w.startsWith(q)) return 0.8;
  if (q.length >= 4 && withinOne(q, w)) return 0.6;
  if (q.length >= 5 && w.length > q.length && withinOne(q, w.slice(0, q.length))) return 0.5; // typo in a word start
  return 0;
}

// Neighbouring words joined, so "powershot" finds "Power Shooting" and "halfflip" finds "Half Flip".
function joined(title) {
  const w = words(title);
  return w.slice(1).map((x, i) => w[i] + x).join(' ');
}

function initials(title) {
  return words(title).filter((w) => !['and', 'with', 'the', 'of', 'a', 'to'].includes(w)).map((w) => w[0]).join('');
}

function makeDoc(fields) {
  const doc = { fields: {} };
  for (const [name, value] of Object.entries(fields)) {
    doc.fields[name] = [...new Set(words(value))];
  }
  return doc;
}

// Best match for one typed word across a document's fields → { score, word }.
function bestMatch(doc, q) {
  let best = { score: 0, word: null };
  for (const [field, list] of Object.entries(doc.fields)) {
    const weight = WEIGHTS[field] || 1;
    for (const w of list) {
      const m = wordMatch(q, w) * weight;
      if (m > best.score) best = { score: m, word: w };
    }
  }
  return best;
}

function scoreDoc(doc, terms, phrase) {
  let total = 0;
  const hits = [];
  for (const q of terms) {
    const m = bestMatch(doc, q);
    if (!m.score) return null; // every word must match
    total += m.score;
    hits.push(m.word);
  }
  if (phrase && doc.titleNorm.includes(phrase)) total += 8; // the whole phrase is in the title
  if (phrase && doc.titleNorm.startsWith(phrase)) total += 4;
  return { score: total, hits };
}

// A short piece of the lesson text around the first matching word.
function snippet(text, hitWords, size = 160) {
  if (!text) return '';
  const lower = normalize(text);
  let at = -1;
  for (const w of hitWords) {
    const m = new RegExp(`(^| )${w}`).exec(lower);
    if (m && (at === -1 || m.index < at)) at = m.index + m[1].length;
  }
  if (at === -1) return text.length > size ? `${text.slice(0, size).trim()}…` : text;
  // normalize() keeps lengths close enough to map back; clamp and trim to word edges.
  const start = Math.max(0, at - 50);
  let piece = text.slice(start, start + size);
  if (start > 0) piece = `…${piece.replace(/^\S*\s/, '')}`;
  if (start + size < text.length) piece = `${piece.replace(/\s\S*$/, '')}…`;
  return piece.trim();
}

function createSearch(courses, packs) {
  const courseDocs = [];
  const lessonDocs = [];
  const packDocs = [];

  for (const c of courses.list) {
    const d = makeDoc({
      title: c.title,
      initials: initials(c.title),
      joined: joined(c.title),
      tags: [c.section, c.level, c.game, c.categoryLabel].join(' '),
      summary: `${c.summary} ${htmlToText(c.description)}`,
      units: c.units.map((u) => `${u.title} ${joined(u.title)}`).join(' '),
    });
    d.titleNorm = normalize(c.title);
    d.course = c;
    courseDocs.push(d);

    for (const u of c.units) {
      const text = htmlToText(u.html);
      const ld = makeDoc({ title: u.title, joined: joined(u.title), tags: `${c.title} ${u.type}`, text });
      ld.titleNorm = normalize(u.title);
      ld.course = c;
      ld.unit = u;
      ld.text = text;
      lessonDocs.push(ld);
    }
  }

  for (const p of packs.values()) {
    const d = makeDoc({
      title: p.name,
      joined: joined(p.name),
      code: p.code.replace(/-/g, ' '),
      // What it trains: the courses and lessons that use it, and their categories.
      lessons: p.usedIn.map((x) => `${x.courseTitle || ''} ${x.unitTitle || ''} ${joined(x.courseTitle)} ${joined(x.unitTitle)}`).join(' '),
      skills: p.usedIn.map((x) => `${x.categoryLabel || ''} ${CATEGORY_WORDS[x.category] || ''}`).join(' '),
      tags: [p.creator, p.difficulty, p.tier, p.featured ? 'featured psyonix' : ''].join(' '),
      summary: p.usedIn.map((x) => x.why || '').join(' '),
    });
    d.titleNorm = normalize(p.name);
    d.pack = p;
    packDocs.push(d);
  }

  // Every match, best first. The API pages through them.
  function run(docs, terms, phrase) {
    const found = [];
    for (const d of docs) {
      const r = scoreDoc(d, terms, phrase);
      if (r) found.push({ d, ...r });
    }
    found.sort((a, b) => b.score - a.score || a.d.titleNorm.localeCompare(b.d.titleNorm));
    return found;
  }

  return function search(query) {
    const terms = [...new Set(words(query))].slice(0, 8);
    const phrase = terms.join(' ');
    if (!terms.length) return { terms, courses: [], lessons: [], packs: [], snippet };
    return {
      terms,
      courses: run(courseDocs, terms, phrase),
      lessons: run(lessonDocs, terms, phrase),
      packs: run(packDocs, terms, phrase),
      snippet,
    };
  };
}

module.exports = { createSearch, normalize, wordMatch, htmlToText };
