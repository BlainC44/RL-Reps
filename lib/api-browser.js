// Browsable API: when a person opens an /api/v1 URL in a browser (Accept: text/html),
// show the JSON response as a styled page in the site's look, with links to follow.
// Apps, scripts and Swagger still get plain JSON. Add ?format=json to see the raw JSON.

const STATUS_TEXT = {
  200: 'OK', 201: 'Created', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 404: 'Not Found',
  405: 'Method Not Allowed', 409: 'Conflict', 413: 'Payload Too Large', 415: 'Unsupported Media Type',
  422: 'Unprocessable Entity', 500: 'Server Error',
};

const API_LINK = /^\/api\/(v1(\/[A-Za-z0-9._~%-]+)*|docs)\/?(\?[A-Za-z0-9._~%&=+-]*)?$/;
const LONG = 140;

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// True when the client is a browser navigating to the URL, not an app asking for JSON.
function wantsHtml(req, url) {
  if (url.searchParams.get('format') === 'json') return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  return /\btext\/html\b/.test(String(req.headers.accept || ''));
}

// A short label for a collapsed object: its title, name or id.
function preview(obj) {
  for (const k of ['title', 'name', 'username', 'id', 'code', 'unitId', 'courseId']) {
    if (typeof obj[k] === 'string' && obj[k]) return obj[k];
  }
  return '';
}

function value(v, depth, comma = '') {
  if (v === null) return `<span class="j-null">null</span>${comma}`;
  if (typeof v === 'boolean') return `<span class="j-bool">${v}</span>${comma}`;
  if (typeof v === 'number') return `<span class="j-num">${v}</span>${comma}`;
  if (typeof v === 'string') {
    if (API_LINK.test(v)) return `<a class="j-str j-link" href="${esc(v)}">"${esc(v)}"</a>${comma}`;
    if (v.length > LONG) {
      return `<details class="j-long"><summary><span class="j-str">"${esc(v.slice(0, LONG))}…"</span>${comma} <span class="j-meta">show all ${v.length.toLocaleString('en-US')} characters</span></summary><span class="j-str">"${esc(v)}"</span>${comma}</details>`;
    }
    return `<span class="j-str">"${esc(v)}"</span>${comma}`;
  }
  const isArray = Array.isArray(v);
  const entries = isArray ? v.map((x, i) => [i, x]) : Object.entries(v);
  const [open, close] = isArray ? ['[', ']'] : ['{', '}'];
  if (!entries.length) return `<span class="j-punct">${open}${close}</span>${comma}`;
  const count = isArray ? `${entries.length} item${entries.length === 1 ? '' : 's'}` : '';
  const label = isArray ? '' : preview(v);
  const meta = [label && `<span class="j-preview">${esc(label)}</span>`, count && `<span class="j-meta">${count}</span>`].filter(Boolean).join(' ');
  const rows = entries.map(([k, x], i) => {
    const key = isArray ? '' : `<span class="j-key">"${esc(k)}"</span><span class="j-punct">: </span>`;
    const c = i < entries.length - 1 ? '<span class="j-punct">,</span>' : '';
    return `<div class="j-row">${key}${value(x, depth + 1, c)}</div>`;
  }).join('');
  return `<details class="j-node"${depth < 2 ? ' open' : ''}><summary><span class="j-punct">${open}</span>${meta ? ` ${meta}` : ''}<span class="j-closed"><span class="j-punct"> … ${close}</span>${comma}</span></summary><div class="j-body">${rows}</div><span class="j-punct">${close}</span>${comma}</details>`;
}

// "/api/v1/courses/air-dribbling" → linked breadcrumb segments.
function breadcrumb(pathname) {
  const parts = pathname.replace(/\/$/, '').split('/').filter(Boolean);
  let href = '';
  return parts.map((p, i) => {
    href += `/${p}`;
    const text = esc(decodeURIComponent(p));
    const link = i >= 1 && i < parts.length - 1 ? `<a href="${esc(href)}">${text}</a>` : `<span${i === parts.length - 1 ? ' class="here"' : ''}>${text}</span>`;
    return link;
  }).join('<span class="sep">/</span>');
}

function renderApiPage({ req, url, status, body, headers = {}, user }) {
  const ok = status < 400;
  const statusText = `${status} ${STATUS_TEXT[status] || ''}`.trim();
  const rawHref = `${url.pathname}?format=json`;
  const curl = `curl ${headers.origin || ''}${url.pathname}`;
  const allow = headers.Allow ? `<span class="api-allow">Allow: ${esc(headers.Allow)}</span>` : '';
  const content = body === undefined
    ? '<p class="muted">No content.</p>'
    : `<div class="json">${value(body, 0)}</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(url.pathname)} · RL Reps API</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css">
<style>
.api { width: min(1100px, calc(100% - 2rem)); margin: 1.75rem auto 2.5rem; flex: 1; }
.api-head { display: flex; flex-wrap: wrap; gap: .75rem 1rem; align-items: center; justify-content: space-between; margin-bottom: 1rem; }
.api-req { display: flex; align-items: center; gap: .6rem; min-width: 0; flex-wrap: wrap; }
.method { font: 700 .8rem/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .04em; padding: .45rem .6rem; border-radius: 8px; background: rgba(255,122,26,.15); color: var(--accent); }
.crumbs { font: 500 1.05rem/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.crumbs a { color: var(--muted); text-decoration: none; }
.crumbs a:hover { color: var(--text); text-decoration: underline; }
.crumbs span:not(.sep):not(.here) { color: var(--muted); }
.crumbs .sep { color: var(--line); margin: 0 .2rem; }
.crumbs .here { color: var(--text); }
.status { font: 700 .8rem/1 ui-monospace, SFMono-Regular, Menlo, monospace; padding: .45rem .6rem; border-radius: 999px; }
.status.ok { background: rgba(60,207,142,.14); color: var(--good); }
.status.bad { background: rgba(255,107,107,.14); color: var(--danger); }
.api-actions { display: flex; gap: .5rem; flex-wrap: wrap; }
.api-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
.api-bar { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; justify-content: space-between; padding: .7rem 1rem; border-bottom: 1px solid var(--line); background: var(--panel-2); font-size: .85rem; color: var(--muted); }
.api-bar code { font: .82rem ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text); overflow-wrap: anywhere; }
.api-bar .who { display: inline-flex; align-items: center; gap: .4rem; }
.dot { width: .5rem; height: .5rem; border-radius: 50%; background: var(--muted); display: inline-block; }
.dot.on { background: var(--good); }
.linkbtn { background: none; border: 0; padding: 0; font: inherit; color: var(--muted); cursor: pointer; }
.linkbtn:hover { color: var(--text); }
.json { padding: 1rem 1.1rem 1.2rem; font: .86rem/1.65 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-x: auto; }
.json details { display: inline; }
.json details > summary { list-style: none; cursor: pointer; display: inline; border-radius: 4px; }
.json details > summary::-webkit-details-marker { display: none; }
.json .j-node > summary::before { content: '▸'; display: inline-block; width: .8rem; margin-right: .25rem; text-align: center; color: var(--muted); transition: transform .12s; }
.json .j-node[open] > summary::before { transform: rotate(90deg); }
.json summary:hover .j-punct, .json summary:hover .j-preview { color: var(--text); }
.json .j-node[open] > summary .j-closed, .json .j-node[open] > summary .j-preview { display: none; }
.json .j-node:not([open]) > summary ~ * { display: none; }
.j-body { display: block; padding-left: 1.4rem; border-left: 1px solid var(--line); margin-left: .2rem; }
.j-row { padding-left: .2rem; white-space: pre-wrap; overflow-wrap: anywhere; }
.j-key { color: #8fb8ff; }
.j-str { color: #a8e6a3; }
.j-num { color: #ffb86b; }
.j-bool { color: #ff8fc7; }
.j-null { color: var(--muted); font-style: italic; }
.j-punct { color: var(--muted); }
.j-meta { color: var(--muted); font-size: .78rem; background: var(--panel-2); border: 1px solid var(--line); border-radius: 999px; padding: 0 .45rem; margin-left: .3rem; }
.j-preview { color: var(--text); margin-left: .2rem; }
.j-link { color: var(--accent); text-decoration: none; border-bottom: 1px dashed rgba(255,122,26,.45); }
.j-link:hover { border-bottom-style: solid; }
.j-long > summary { cursor: pointer; }
.j-long[open] > summary { display: none; }
.j-long .j-meta { cursor: pointer; }
.api-foot { margin-top: .9rem; font-size: .85rem; color: var(--muted); display: flex; gap: .5rem 1.25rem; flex-wrap: wrap; }
.api-allow { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
@media (max-width: 560px) { .json { font-size: .8rem; padding: .8rem; } .j-body { padding-left: .9rem; } .topbar .api-actions { flex-wrap: nowrap; } .topbar .tag { display: none; } }
</style>
</head>
<body>
<header class="topbar">
  <a href="/#/" class="brand"><span class="brand-mark">RL</span> Reps <span class="tag subtle">API</span></a>
  <nav class="api-actions"><a href="/api/v1" class="btn ghost small">API home</a><a href="/api/docs" class="btn small">Swagger docs</a></nav>
</header>
<main class="api">
  <div class="api-head">
    <div class="api-req">
      <span class="method">${esc(req.method === 'HEAD' ? 'GET' : req.method)}</span>
      <span class="crumbs">${breadcrumb(url.pathname)}</span>
      <span class="status ${ok ? 'ok' : 'bad'}">${esc(statusText)}</span>
    </div>
    <div class="api-actions">
      <button type="button" class="btn ghost small" data-toggle="open">Expand all</button>
      <button type="button" class="btn ghost small" data-toggle="close">Collapse all</button>
      <a class="btn ghost small" href="${esc(rawHref)}">Raw JSON</a>
    </div>
  </div>
  <section class="api-card">
    <div class="api-bar">
      <code>${esc(curl)}</code>
      <span class="who"><span class="dot${user ? ' on' : ''}"></span>${user ? `Signed in as ${esc(user)}` : 'Signed out'}</span>
      <button type="button" class="linkbtn" data-copy="${esc(curl)}">Copy curl</button>
    </div>
    ${content}
  </section>
  <div class="api-foot">
    <span>Apps and scripts get plain JSON from this same URL.</span>
    ${allow}
  </div>
</main>
<footer class="footer">Open source · <a href="https://github.com/BlainC44/RL-Reps" target="_blank" rel="noopener">GitHub</a></footer>
<script>
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-toggle],[data-copy]');
  if (!t) return;
  if (t.dataset.copy) {
    navigator.clipboard?.writeText(t.dataset.copy).then(() => { t.textContent = 'Copied'; setTimeout(() => (t.textContent = 'Copy curl'), 1200); });
    return;
  }
  const open = t.dataset.toggle === 'open';
  document.querySelectorAll('.json details.j-node').forEach((d) => { d.open = open; });
  if (!open) document.querySelector('.json details.j-node')?.setAttribute('open', '');
});
</script>
</body>
</html>`;
}

// Locks the page down: no outside scripts, no requests except to this site.
const PAGE_CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

module.exports = { wantsHtml, renderApiPage, PAGE_CSP };
