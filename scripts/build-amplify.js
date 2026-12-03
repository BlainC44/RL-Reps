// Builds RL Reps for AWS Amplify + Lambda.
//
//   node scripts/build-amplify.js site   → dist/site/   the pages, styles and course pictures,
//                                          served by Amplify Hosting
//   node scripts/build-amplify.js api    → dist/api.zip the API as a Lambda function
//                                          (handler: lambda.handler)
//   node scripts/build-amplify.js        → both
//
// Course pictures keep the same addresses as on the old server:
// /media/<course>/<path inside the course folder>.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { loadCourses } = require('../lib/courses');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const MEDIA_EXT = new Set(['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp4', '.webm', '.mov']);

function copyDir(from, to, filter = () => true) {
  let n = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) n += copyDir(src, dst, filter);
    else if (filter(src)) {
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(src, dst);
      n++;
    }
  }
  return n;
}

function buildSite() {
  const out = path.join(DIST, 'site');
  fs.rmSync(out, { recursive: true, force: true });
  const pages = copyDir(path.join(ROOT, 'public'), out);
  // Loading the courses also checks them (a missing picture or bad pack code stops the build).
  const { list } = loadCourses(path.join(ROOT, 'courses'));
  let media = 0;
  for (const c of list) {
    media += copyDir(path.join(ROOT, 'courses', c.id), path.join(out, 'media', c.id), (f) => MEDIA_EXT.has(path.extname(f).toLowerCase()));
  }
  console.log(`site: ${pages} page files + ${media} course pictures from ${list.length} courses → dist/site/`);
}

function buildApi() {
  const zip = path.join(DIST, 'api.zip');
  fs.mkdirSync(DIST, { recursive: true });
  fs.rmSync(zip, { force: true });
  // Only what the function needs: no tests, scripts, local data or docs.
  const include = ['lambda.js', 'server.js', 'package.json', 'lib', 'courses', 'public'];
  execFileSync('zip', ['-q', '-r', '-X', zip, ...include, '-x', '*.DS_Store'], { cwd: ROOT, stdio: 'inherit' });
  console.log(`api: ${(fs.statSync(zip).size / 1024).toFixed(0)} KB → dist/api.zip (handler: lambda.handler)`);
}

const what = process.argv[2] || 'all';
if (!['site', 'api', 'all'].includes(what)) {
  console.error('Usage: node scripts/build-amplify.js [site|api|all]');
  process.exit(1);
}
if (what !== 'api') buildSite();
if (what !== 'site') buildApi();
