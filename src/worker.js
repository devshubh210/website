// Portfolio backend for Cloudflare Workers.
// Static pages live in /public (served by the assets binding). This Worker handles:
//   /api/*  JSON API (tools, skills, settings, admin login)  -> D1 database (binding DB)
//   /t/*    hosted tools unpacked from ZIP files             -> R2 bucket   (binding BUCKET)
// Secrets: ADMIN_PASSWORD (required for the admin panel), SESSION_SECRET (optional).

const MAX_ZIP = 25 * 1024 * 1024;        // upload / import size
const MAX_FILES = 1000;                  // files per tool
const MAX_FILE = 25 * 1024 * 1024;       // one file after unzip
const MAX_TOTAL = 80 * 1024 * 1024;      // all files after unzip
const MAX_THUMB = 2 * 1024 * 1024;
const SESSION_MS = 7 * 24 * 3600 * 1000;

const DEFAULT_SETTINGS = {
  github: 'https://github.com',
  telegram: 'https://t.me/',
  bio: "I'm a passionate developer who loves building cool things for the web and for fun.\n\nGaming taught me problem solving and teamwork, and coding lets me make the things I wish existed.",
  contact_intro: "Got an idea, a project or just want to say hi? Reach out and I'll get back to you.",
};
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS);

const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8', xml: 'application/xml', pdf: 'application/pdf',
  wasm: 'application/wasm', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm',
  webmanifest: 'application/manifest+json', glb: 'model/gltf-binary', gltf: 'model/gltf+json',
};
const mimeOf = (p) => MIME[(p.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new HttpError(400, m);

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, env, url);
      if (url.pathname.startsWith('/t/')) return await serveTool(req, env, url);
      return env.ASSETS.fetch(req);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  },
};

/* ------------------------------------------------------------------ database */
let schemaReady;
function ensureSchema(env) {
  if (!env.DB) throw new HttpError(500, 'The D1 database binding "DB" is missing. See the README.');
  return (schemaReady ??= env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tools(
      id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, description TEXT DEFAULT '',
      category TEXT DEFAULT 'Tools', tags TEXT DEFAULT '[]', kind TEXT NOT NULL, url TEXT DEFAULT '', source TEXT DEFAULT '',
      embed INTEGER DEFAULT 0, trusted INTEGER DEFAULT 0, has_thumb INTEGER DEFAULT 0, published INTEGER DEFAULT 1,
      featured INTEGER DEFAULT 0, views INTEGER DEFAULT 0, file_count INTEGER DEFAULT 0, size INTEGER DEFAULT 0,
      created_at INTEGER, updated_at INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS skills(
      id TEXT PRIMARY KEY, grp TEXT NOT NULL, name TEXT NOT NULL, level TEXT DEFAULT '', pct INTEGER DEFAULT 50, sort INTEGER DEFAULT 0)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)`),
  ]).catch((e) => { schemaReady = undefined; throw e; }));
}
const q = (env, sql, ...b) => env.DB.prepare(sql).bind(...b);
const all = async (env, sql, ...b) => (await q(env, sql, ...b).all()).results || [];
const one = (env, sql, ...b) => q(env, sql, ...b).first();

function toolOut(r, admin = false) {
  const o = {
    id: r.id, slug: r.slug, name: r.name, description: r.description, category: r.category,
    tags: safeJson(r.tags, []), kind: r.kind, embed: !!r.embed, hasThumb: !!r.has_thumb,
    featured: !!r.featured, views: r.views, fileCount: r.file_count, size: r.size,
    createdAt: r.created_at, updatedAt: r.updated_at,
    href: r.kind === 'zip' ? `/t/${r.slug}/` : r.url,
  };
  if (admin) Object.assign(o, { published: !!r.published, trusted: !!r.trusted, source: r.source, url: r.url });
  return o;
}
const safeJson = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

/* --------------------------------------------------------------------- auth */
const enc = new TextEncoder();
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg))));
}
const same = (a, b) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const secretOf = (env) => env.SESSION_SECRET || env.ADMIN_PASSWORD || '';
async function makeToken(env) { const exp = Date.now() + SESSION_MS; return `${exp}.${await hmac(secretOf(env), 'session:' + exp)}`; }
async function isAdmin(req, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const m = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.get('cookie') || '');
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return same(sig, await hmac(secretOf(env), 'session:' + exp));
}
async function requireAdmin(req, env, url) {
  if (!(await isAdmin(req, env))) throw new HttpError(401, 'Please log in.');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.get('origin');
    if (origin && new URL(origin).host !== url.host) throw new HttpError(403, 'Blocked cross-site request.');
  }
}
const fails = new Map();
const cookie = (v, age) => `session=${v}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${age}`;

/* -------------------------------------------------------------------- router */
async function api(req, env, url) {
  await ensureSchema(env);
  const p = url.pathname.replace(/\/+$/, '');
  const m = req.method;
  let r;

  if (p === '/api/login' && m === 'POST') return login(req, env, url);
  if (p === '/api/logout' && m === 'POST') return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  if (p === '/api/me') return json({ admin: await isAdmin(req, env), configured: !!env.ADMIN_PASSWORD });

  if (p === '/api/settings') {
    if (m === 'GET') return json(await getSettings(env), 200, { 'cache-control': 'public, max-age=30' });
    if (m === 'PUT') { await requireAdmin(req, env, url); return putSettings(req, env); }
  }

  if (p === '/api/tools') {
    if (m === 'GET') {
      const admin = url.searchParams.get('admin') === '1';
      if (admin) await requireAdmin(req, env, url);
      const rows = await all(env, `SELECT * FROM tools ${admin ? '' : 'WHERE published=1'} ORDER BY featured DESC, created_at DESC`);
      return json({ tools: rows.map((x) => toolOut(x, admin)) }, 200, admin ? {} : { 'cache-control': 'public, max-age=15' });
    }
    if (m === 'POST') { await requireAdmin(req, env, url); return saveTool(req, env, null); }
  }
  if ((r = /^\/api\/tools\/([\w-]+)\/thumb$/.exec(p)) && m === 'GET') return serveThumb(env, r[1]);
  if ((r = /^\/api\/tools\/([\w-]+)\/view$/.exec(p)) && m === 'POST') {
    await q(env, 'UPDATE tools SET views=views+1 WHERE slug=? AND published=1', r[1]).run();
    return json({ ok: true });
  }
  if ((r = /^\/api\/tools\/([\w-]+)$/.exec(p))) {
    if (m === 'GET') {
      const admin = await isAdmin(req, env);
      const row = await one(env, 'SELECT * FROM tools WHERE slug=?', r[1]);
      if (!row || (!row.published && !admin)) throw new HttpError(404, 'Tool not found.');
      return json({ tool: toolOut(row, admin) });
    }
    if (m === 'PUT') { await requireAdmin(req, env, url); return saveTool(req, env, r[1]); }
    if (m === 'DELETE') { await requireAdmin(req, env, url); return deleteTool(env, r[1]); }
  }

  if (p === '/api/skills') {
    if (m === 'GET') return json({ skills: await all(env, 'SELECT * FROM skills ORDER BY grp, sort, name') }, 200, { 'cache-control': 'public, max-age=15' });
    if (m === 'POST') { await requireAdmin(req, env, url); return saveSkill(req, env, null); }
  }
  if ((r = /^\/api\/skills\/([\w-]+)$/.exec(p))) {
    if (m === 'PUT') { await requireAdmin(req, env, url); return saveSkill(req, env, r[1]); }
    if (m === 'DELETE') { await requireAdmin(req, env, url); await q(env, 'DELETE FROM skills WHERE id=?', r[1]).run(); return json({ ok: true }); }
  }

  if (p === '/api/stats' && m === 'GET') {
    await requireAdmin(req, env, url);
    const s = await one(env, 'SELECT COUNT(*) n, COALESCE(SUM(published),0) pub, COALESCE(SUM(views),0) views, COALESCE(SUM(size),0) size FROM tools');
    const k = await one(env, 'SELECT COUNT(*) n FROM skills');
    return json({ tools: s.n, published: s.pub, views: s.views, storage: s.size, skills: k.n });
  }
  if (p === '/api/export' && m === 'GET') {
    await requireAdmin(req, env, url);
    const data = { exportedAt: new Date().toISOString(), settings: await getSettings(env),
      tools: (await all(env, 'SELECT * FROM tools')).map((x) => toolOut(x, true)), skills: await all(env, 'SELECT * FROM skills') };
    return json(data, 200, { 'content-disposition': 'attachment; filename="portfolio-backup.json"' });
  }
  throw new HttpError(404, 'Not found.');
}

async function login(req, env, url) {
  if (!env.ADMIN_PASSWORD) throw new HttpError(503, 'Admin is not set up yet. Add the ADMIN_PASSWORD secret in Cloudflare.');
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const f = fails.get(ip);
  if (f && f.n >= 5 && Date.now() - f.t < 15 * 60 * 1000) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const body = await req.json().catch(() => ({}));
  const given = await hmac('pw-check', String(body.password || ''));
  const real = await hmac('pw-check', env.ADMIN_PASSWORD);
  if (!same(given, real)) {
    fails.set(ip, { n: (f && Date.now() - f.t < 15 * 60 * 1000 ? f.n : 0) + 1, t: Date.now() });
    await new Promise((r) => setTimeout(r, 600));
    throw new HttpError(401, 'Wrong password.');
  }
  fails.delete(ip);
  return json({ ok: true }, 200, { 'set-cookie': cookie(await makeToken(env), SESSION_MS / 1000) });
}

/* ------------------------------------------------------------------ settings */
async function getSettings(env) {
  const rows = await all(env, 'SELECT key, value FROM settings');
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (SETTING_KEYS.includes(r.key)) out[r.key] = r.value;
  return out;
}
async function putSettings(req, env) {
  const body = await req.json().catch(() => ({}));
  const stmts = [];
  for (const k of SETTING_KEYS) {
    if (!(k in body)) continue;
    let v = String(body[k] ?? '').trim().slice(0, 2000);
    if ((k === 'github' || k === 'telegram') && v && !/^https?:\/\//i.test(v)) throw bad(`${k} must be a full link starting with https://`);
    stmts.push(q(env, 'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, v || DEFAULT_SETTINGS[k]));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json(await getSettings(env));
}

/* -------------------------------------------------------------------- skills */
async function saveSkill(req, env, id) {
  const b = await req.json().catch(() => ({}));
  const grp = String(b.grp || '').trim().slice(0, 30), name = String(b.name || '').trim().slice(0, 40);
  const level = String(b.level || '').trim().slice(0, 20);
  const pct = Math.max(0, Math.min(100, parseInt(b.pct, 10) || 0));
  if (!grp || !name) throw bad('Skill group and name are required.');
  if (id) {
    const res = await q(env, 'UPDATE skills SET grp=?,name=?,level=?,pct=? WHERE id=?', grp, name, level, pct, id).run();
    if (!res.meta?.changes) throw new HttpError(404, 'Skill not found.');
    return json({ ok: true, id });
  }
  const nid = crypto.randomUUID();
  const mx = await one(env, 'SELECT COALESCE(MAX(sort),0)+1 n FROM skills WHERE grp=?', grp);
  await q(env, 'INSERT INTO skills(id,grp,name,level,pct,sort) VALUES(?,?,?,?,?,?)', nid, grp, name, level, pct, mx.n).run();
  return json({ ok: true, id: nid }, 201);
}

/* --------------------------------------------------------------------- tools */
const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 50) || 'tool';
async function uniqueSlug(env, name) {
  const base = slugify(name);
  let s = base, i = 2;
  while (await one(env, 'SELECT 1 x FROM tools WHERE slug=?', s)) s = `${base}-${i++}`;
  return s;
}
const flag = (v) => v === true || v === 'true' || v === '1' || v === 'on' || v === 1;
const httpUrl = (v, label) => {
  let u; try { u = new URL(String(v).trim()); } catch { throw bad(`${label} must be a full link, like https://example.com`); }
  if (!/^https?:$/.test(u.protocol)) throw bad(`${label} must start with http:// or https://`);
  return u.toString();
};

async function readBody(req) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_ZIP + MAX_THUMB + 1024 * 1024) throw new HttpError(413, 'Upload is too large (limit 25 MB for the ZIP).');
  const ct = req.headers.get('content-type') || '';
  if (ct.includes('multipart/form-data')) {
    const fd = await req.formData();
    const fields = {}, files = {};
    for (const [k, v] of fd.entries()) { if (typeof v === 'string') fields[k] = v; else if (v.size) files[k] = v; }
    return { fields, files };
  }
  return { fields: await req.json().catch(() => ({})), files: {} };
}

async function saveTool(req, env, slug) {
  const { fields: f, files } = await readBody(req);
  const old = slug ? await one(env, 'SELECT * FROM tools WHERE slug=?', slug) : null;
  if (slug && !old) throw new HttpError(404, 'Tool not found.');

  const name = ('name' in f ? String(f.name) : old?.name || '').trim().slice(0, 80);
  if (!name) throw bad('Give the tool a name.');
  const description = ('description' in f ? String(f.description) : old?.description || '').trim().slice(0, 400);
  const category = (('category' in f ? String(f.category) : old?.category || 'Tools').trim() || 'Tools').slice(0, 30);
  const tags = 'tags' in f
    ? [...new Set(String(f.tags).split(',').map((t) => t.trim().slice(0, 24)).filter(Boolean))].slice(0, 8)
    : safeJson(old?.tags, []);
  const published = 'published' in f ? flag(f.published) : old ? !!old.published : true;
  const featured = 'featured' in f ? flag(f.featured) : !!old?.featured;
  const embed = 'embed' in f ? flag(f.embed) : !!old?.embed;
  const trusted = 'trusted' in f ? flag(f.trusted) : !!old?.trusted;

  // kind: zip (uploaded file) | zipurl (import from link) | link (external)
  let mode = String(f.kind || (old ? (old.kind === 'link' ? 'link' : 'keep') : '')).trim();
  if (!['zip', 'zipurl', 'link', 'keep'].includes(mode)) throw bad('Choose how the tool is added: ZIP upload, ZIP link or external link.');

  const id = old?.id || crypto.randomUUID();
  let kind = old?.kind || (mode === 'link' ? 'link' : 'zip');
  let url = old?.url || '', source = old?.source || '', fileCount = old?.file_count || 0, size = old?.size || 0;

  if (mode === 'link') {
    url = httpUrl(f.url ?? old?.url ?? '', 'Tool link');
    if (old && old.kind === 'zip') await deleteFiles(env, id);
    kind = 'link'; source = ''; fileCount = 0; size = 0;
  } else if (mode === 'zip' || mode === 'zipurl') {
    let bytes;
    if (mode === 'zip') {
      if (!files.file) throw bad('Choose a .zip file to upload.');
      if (files.file.size > MAX_ZIP) throw new HttpError(413, 'ZIP is larger than 25 MB.');
      bytes = await files.file.arrayBuffer(); source = files.file.name || 'upload.zip';
    } else {
      const src = zipUrl(httpUrl(f.url, 'ZIP link'));
      bytes = await fetchZip(src); source = String(f.url).trim().slice(0, 300);
    }
    const res = await storeZip(env, id, bytes, !!old);
    kind = 'zip'; url = ''; fileCount = res.count; size = res.size;
  } else if (!old) throw bad('Choose how the tool is added.');
  else if (old.kind === 'zip' && !files.file && !old.file_count) throw bad('This tool has no files yet. Upload a ZIP.');

  let hasThumb = old ? !!old.has_thumb : false;
  if (flag(f.remove_thumb) && hasThumb) { await env.BUCKET.delete(`thumbs/${id}`); hasThumb = false; }
  if (files.thumb) {
    const t = files.thumb;
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(t.type)) throw bad('Thumbnail must be a PNG, JPG, WebP, GIF or AVIF image.');
    if (t.size > MAX_THUMB) throw bad('Thumbnail is larger than 2 MB.');
    await env.BUCKET.put(`thumbs/${id}`, await t.arrayBuffer(), { httpMetadata: { contentType: t.type } });
    hasThumb = true;
  }

  const now = Date.now();
  if (old) {
    await q(env, `UPDATE tools SET name=?,description=?,category=?,tags=?,kind=?,url=?,source=?,embed=?,trusted=?,has_thumb=?,published=?,featured=?,file_count=?,size=?,updated_at=? WHERE id=?`,
      name, description, category, JSON.stringify(tags), kind, url, source, +embed, +trusted, +hasThumb, +published, +featured, fileCount, size, now, id).run();
    return json({ ok: true, tool: toolOut(await one(env, 'SELECT * FROM tools WHERE id=?', id), true) });
  }
  const nslug = await uniqueSlug(env, name);
  await q(env, `INSERT INTO tools(id,slug,name,description,category,tags,kind,url,source,embed,trusted,has_thumb,published,featured,views,file_count,size,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)`,
    id, nslug, name, description, category, JSON.stringify(tags), kind, url, source, +embed, +trusted, +hasThumb, +published, +featured, fileCount, size, now, now).run();
  return json({ ok: true, tool: toolOut(await one(env, 'SELECT * FROM tools WHERE id=?', id), true) }, 201);
}

async function deleteTool(env, slug) {
  const t = await one(env, 'SELECT id FROM tools WHERE slug=?', slug);
  if (!t) throw new HttpError(404, 'Tool not found.');
  await deleteFiles(env, t.id);
  await env.BUCKET.delete(`thumbs/${t.id}`);
  await q(env, 'DELETE FROM tools WHERE id=?', t.id).run();
  return json({ ok: true });
}
async function deleteFiles(env, id) {
  let cursor;
  do {
    const l = await env.BUCKET.list({ prefix: `tools/${id}/`, cursor, limit: 500 });
    if (l.objects.length) await env.BUCKET.delete(l.objects.map((o) => o.key));
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
}

async function serveThumb(env, slug) {
  const t = await one(env, 'SELECT id FROM tools WHERE slug=? AND has_thumb=1 AND published=1', slug);
  const o = t && (await env.BUCKET.get(`thumbs/${t.id}`));
  if (!o) throw new HttpError(404, 'No thumbnail.');
  return new Response(o.body, { headers: { 'content-type': o.httpMetadata?.contentType || 'image/png', 'cache-control': 'public, max-age=300',
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
}

/* ---------------------------------------------------------- ZIP import/store */
function zipUrl(u) { // turn a GitHub repo link into a downloadable ZIP
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^?#]+))?\/?$/.exec(u);
  return m ? `https://codeload.github.com/${m[1]}/${m[2]}/zip/${m[3] ? 'refs/heads/' + m[3] : 'HEAD'}` : u;
}
async function fetchZip(u) {
  let res;
  try { res = await fetch(u, { redirect: 'follow', headers: { 'user-agent': 'portfolio-importer' } }); } catch { throw bad('Could not reach that link.'); }
  if (!res.ok) throw bad(`That link answered with an error (${res.status}).`);
  if (Number(res.headers.get('content-length') || 0) > MAX_ZIP) throw new HttpError(413, 'ZIP is larger than 25 MB.');
  const reader = res.body.getReader(); const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    n += value.length; if (n > MAX_ZIP) { reader.cancel(); throw new HttpError(413, 'ZIP is larger than 25 MB.'); }
    chunks.push(value);
  }
  const out = new Uint8Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out.buffer;
}

function parseZip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw bad('That is not a valid ZIP file.');
  const total = dv.getUint16(eocd + 10, true), cdOff = dv.getUint32(eocd + 16, true);
  if (total === 0xffff || cdOff === 0xffffffff) throw bad('ZIP64 archives are not supported.');
  if (total > 5000) throw bad('That ZIP has too many entries.');
  const entries = []; let p = cdOff;
  const dec = new TextDecoder();
  for (let n = 0; n < total; n++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw bad('That ZIP file looks damaged.');
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    entries.push({ name: dec.decode(u8.subarray(p + 46, p + 46 + nlen)), flags: dv.getUint16(p + 8, true), method: dv.getUint16(p + 10, true),
      csize: dv.getUint32(p + 20, true), usize: dv.getUint32(p + 24, true), lho: dv.getUint32(p + 42, true) });
    p += 46 + nlen + elen + clen;
  }
  return { u8, dv, entries };
}
async function extract(z, e) {
  if (e.flags & 1) throw bad('Password-protected ZIPs are not supported.');
  if (z.dv.getUint32(e.lho, true) !== 0x04034b50) throw bad('That ZIP file looks damaged.');
  const start = e.lho + 30 + z.dv.getUint16(e.lho + 26, true) + z.dv.getUint16(e.lho + 28, true);
  const raw = z.u8.subarray(start, start + e.csize);
  if (raw.length !== e.csize) throw bad('That ZIP file looks damaged.');
  if (e.method === 0) return raw.slice();
  if (e.method !== 8) throw bad('That ZIP uses an unsupported compression method.');
  const ds = new DecompressionStream('deflate-raw');
  const w = ds.writable.getWriter();
  const writing = (async () => { await w.write(raw); await w.close(); })();
  writing.catch(() => {});
  const reader = ds.readable.getReader(); const parts = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      n += value.length; if (n > e.usize + 1) throw bad('That ZIP contains a file that unpacks larger than declared.');
      parts.push(value);
    }
    await writing;
  } catch (err) { if (err instanceof HttpError) throw err; throw bad('That ZIP file looks damaged.'); }
  const out = new Uint8Array(n); let o = 0; for (const c of parts) { out.set(c, o); o += c.length; }
  return out;
}
const junk = (segs) => segs.some((s) => s.startsWith('.') || s === '__MACOSX' || s === 'node_modules') || /^(thumbs\.db|desktop\.ini)$/i.test(segs[segs.length - 1]);

async function storeZip(env, id, buf, replacing) {
  const z = parseZip(buf);
  let files = [];
  for (const e of z.entries) {
    const segs = e.name.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
    if (!segs.length || e.name.endsWith('/') || segs.includes('..') || junk(segs)) continue;
    files.push({ e, segs });
  }
  const roots = files.filter((f) => f.segs[f.segs.length - 1].toLowerCase() === 'index.html').sort((a, b) => a.segs.length - b.segs.length);
  if (!roots.length) throw bad('The ZIP needs an index.html (the page that opens first).');
  const base = roots[0].segs.slice(0, -1);
  files = files.filter((f) => base.every((s, i) => f.segs[i] === s)).map((f) => ({ ...f, rel: f.segs.slice(base.length).join('/') }));
  if (files.length > MAX_FILES) throw bad(`Too many files (limit ${MAX_FILES}).`);
  let total = 0;
  for (const f of files) { if (f.e.usize > MAX_FILE) throw bad(`"${f.rel}" is larger than 25 MB.`); total += f.e.usize; }
  if (total > MAX_TOTAL) throw bad('The unpacked tool is larger than 80 MB.');

  if (replacing) await deleteFiles(env, id);
  let size = 0;
  try {
    for (let i = 0; i < files.length; i += 8) {
      await Promise.all(files.slice(i, i + 8).map(async (f) => {
        const data = await extract(z, f.e); size += data.length;
        await env.BUCKET.put(`tools/${id}/${f.rel}`, data, { httpMetadata: { contentType: mimeOf(f.rel) } });
      }));
    }
  } catch (err) { await deleteFiles(env, id); throw err; }
  return { count: files.length, size };
}

/* ---------------------------------------------------- serving hosted tools */
async function serveTool(req, env, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  await ensureSchema(env);
  const m = /^\/t\/([\w-]+)(\/.*)?$/.exec(url.pathname);
  if (!m) return new Response('Not found', { status: 404 });
  const t = await one(env, "SELECT id, published, trusted FROM tools WHERE slug=? AND kind='zip'", m[1]);
  if (!t || (!t.published && !(await isAdmin(req, env)))) return new Response('Tool not found', { status: 404 });
  if (!m[2]) return Response.redirect(`${url.origin}/t/${m[1]}/${url.search}`, 301);
  let rel;
  try { rel = decodeURIComponent(m[2].slice(1)); } catch { return new Response('Bad path', { status: 400 }); }
  if (rel.split('/').includes('..')) return new Response('Bad path', { status: 400 });
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  let obj = await env.BUCKET.get(`tools/${t.id}/${rel}`);
  if (!obj && !/\.[a-z0-9]+$/i.test(rel)) { rel += '/index.html'; obj = await env.BUCKET.get(`tools/${t.id}/${rel}`); }
  if (!obj) return new Response('File not found', { status: 404 });
  const h = new Headers({
    'content-type': mimeOf(rel), 'cache-control': 'public, max-age=60', etag: obj.httpEtag || '',
    'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin',
  });
  // Uploaded tools are untrusted code. Sandbox them (no access to this site's cookies or admin API)
  // unless you marked the tool as trusted in the admin panel.
  if (!t.trusted) h.set('content-security-policy', 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-pointer-lock allow-downloads');
  return new Response(req.method === 'HEAD' ? null : obj.body, { headers: h });
}
