// Loads courses from disk. Each course is a folder:
//
//   courses/<course-id>/course.json   metadata + ordered list of units
//   courses/<course-id>/*.md          one Markdown file per unit
//
// Courses are read once at startup; restart the server after editing them.

const fs = require('node:fs');
const path = require('node:path');
const { renderMarkdown, toEmbed } = require('./markdown');

const UNIT_TYPES = new Set(['text', 'video', 'drill']);

// What a course trains. Each has an icon on the site (CATEGORY_ICONS in public/app.js).
const CATEGORIES = {
  defense: 'Defense',
  offense: 'Offense',
  'boost-recovery': 'Boost & recovery',
  aerial: 'Aerials & car control',
};

function loadCourses(dir) {
  const list = [];
  if (!fs.existsSync(dir)) return { list, byId: {} };

  for (const id of fs.readdirSync(dir).sort()) {
    const folder = path.resolve(dir, id);
    const metaFile = path.join(folder, 'course.json');
    if (!fs.statSync(folder).isDirectory() || !fs.existsSync(metaFile)) continue;

    const where = `courses/${id}/course.json`;
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));

    // Relative media paths in Markdown (e.g. media/fast-aerial-clip.svg) must
    // exist inside the course folder; they're served from /media/<id>/...
    const mediaOptions = (fileLabel) => ({
      resolveMedia(rel) {
        const file = path.resolve(folder, rel);
        if (!file.startsWith(folder + path.sep) || !fs.existsSync(file)) {
          throw new Error(`courses/${id}/${fileLabel}: media file not found: ${rel}`);
        }
        return `/media/${id}/${path.relative(folder, file).split(path.sep).map(encodeURIComponent).join('/')}`;
      },
    });
    // Optional cover picture (a real game screenshot): "cover": "media/x.jpg", "coverAlt": "…".
    const cover = (obj, label) => {
      if (!obj.cover) return null;
      if (!/\.(jpe?g|png|webp)$/i.test(obj.cover)) throw new Error(`${where}: ${label} "cover" must be a .jpg, .png or .webp picture`);
      if (!obj.coverAlt) throw new Error(`${where}: ${label} has a "cover" but no "coverAlt" (describe the picture)`);
      const pic = { src: mediaOptions('course.json').resolveMedia(obj.cover), alt: String(obj.coverAlt) };
      // Optional moving version: "coverClip": "media/cover-clip.mp4", a short muted
      // loop played on cards like a GIF. The picture stays as its poster.
      if (obj.coverClip) {
        if (!/\.(mp4|webm)$/i.test(obj.coverClip)) throw new Error(`${where}: ${label} "coverClip" must be an .mp4 or .webm video`);
        pic.clip = mediaOptions('course.json').resolveMedia(obj.coverClip);
      }
      return pic;
    };
    if (!meta.title || !Array.isArray(meta.units) || !meta.units.length) {
      throw new Error(`${where}: needs a "title" and a non-empty "units" array`);
    }

    if (!CATEGORIES[meta.category]) {
      throw new Error(`${where}: "category" must be one of ${Object.keys(CATEGORIES).join(', ')}`);
    }

    const seen = new Set();
    const units = meta.units.map((u, n) => {
      if (!u.id || !u.title) throw new Error(`${where}: unit #${n + 1} needs an "id" and "title"`);
      if (seen.has(u.id)) throw new Error(`${where}: duplicate unit id "${u.id}"`);
      seen.add(u.id);
      const type = u.type || 'text';
      if (!UNIT_TYPES.has(type)) throw new Error(`${where}: unit "${u.id}" has unknown type "${type}"`);
      const body = u.file ? fs.readFileSync(path.join(folder, u.file), 'utf8') : '';
      const packs = [];
      const html = renderMarkdown(body, { ...mediaOptions(u.file || 'course.json'), onPack: (p) => packs.push(p) });
      return {
        id: u.id,
        title: u.title,
        type,
        reps: type === 'drill' ? Number(u.reps) || null : null,
        minutes: Number(u.minutes) || null,
        video: toEmbed(u.video),
        cover: cover(u, `unit "${u.id}"`),
        html,
        packs,
      };
    });

    list.push({
      id,
      title: meta.title,
      game: meta.game || '',
      summary: meta.summary || '',
      description: meta.description ? renderMarkdown(meta.description, mediaOptions('course.json')) : '',
      level: meta.level || '',
      section: meta.section || '',
      category: meta.category,
      categoryLabel: CATEGORIES[meta.category],
      cover: cover(meta, 'the course'),
      estimatedMinutes: Number(meta.estimatedMinutes) || null,
      order: Number(meta.order) || 999,
      units,
    });
  }

  list.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  return { list, byId: Object.fromEntries(list.map((c) => [c.id, c])) };
}

module.exports = { CATEGORIES, loadCourses, toEmbed };
