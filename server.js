import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { computeWordDiff } from './public/diff.js';

export const accepts = (removed, aiAdded) => removed < 201 && aiAdded < 201;
const fixtures = JSON.parse(readFileSync(new URL('./samples/demo.json', import.meta.url)));
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/diff.js', ['diff.js', 'text/javascript; charset=utf-8']],
]);
const commands = new Set(['claim', 'draft', 'approve', 'skip', 'auto']);
const actorPattern = /^[a-zA-Z0-9-]{8,80}$/;

class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function string(value, name, limit, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > limit || (!optional && !value.trim())) {
    throw new InputError(`Invalid ${name}`);
  }
  return value;
}

async function body(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new InputError('Expected application/json', 415);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new InputError('Request is too large', 413);
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new InputError('Invalid JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Expected an object');
  return value;
}

function publicDocument(row, actor) {
  if (!row) return undefined;
  const { provenance, owner, ...doc } = row;
  return { ...doc, provenance: JSON.parse(provenance), claimed: Boolean(owner), mine: Boolean(owner && owner === actor) };
}

function openDatabase(filename, seed) {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      original TEXT NOT NULL,
      proposal TEXT NOT NULL,
      text TEXT NOT NULL,
      notes TEXT NOT NULL,
      provenance TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queue',
      owner TEXT,
      version INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id),
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  if (seed && !db.prepare('SELECT 1 FROM documents LIMIT 1').get()) insert(db, fixtures, true);
  return db;
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = operation();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function insert(db, entries, fixtures = false) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 100) {
    throw new InputError('Import requires 1–100 documents');
  }
  const add = db.prepare(
    'INSERT INTO documents(id,title,category,original,proposal,text,notes,provenance) VALUES(?,?,?,?,?,?,?,?)',
  );
  return transaction(db, () => {
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') throw new InputError('Invalid document');
      const id = string(entry.id, 'id', 80);
      if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new InputError('Invalid document ID');
      const title = string(entry.title, 'title', 200);
      const category = string(entry.category, 'category', 100, true);
      const original = string(entry.original, 'original', 16000);
      const proposal = string(entry.proposal, 'proposal', 16000);
      const notes = string(entry.notes, 'notes', 3000, true);
      if (db.prepare('SELECT 1 FROM documents WHERE id=?').get(id)) throw new InputError('Document ID already exists', 409);
      add.run(id, title, category, original, proposal, proposal, notes, JSON.stringify(
        fixtures ? entry.provenance : { kind: 'imported' },
      ));
    }
    return entries.length;
  });
}

function change(db, id, action, input, actor) {
  return transaction(db, () => {
    const row = db.prepare('SELECT * FROM documents WHERE id=?').get(id);
    if (!row) throw new InputError('Document not found', 404);
    if (row.version !== input.version) throw new InputError('Document changed. Reload before editing.', 409);
    if (['approved', 'automatic'].includes(row.status)) throw new InputError('Review is complete', 409);
    if (row.owner && row.owner !== actor) throw new InputError('Document belongs to another review session', 409);
    if (action !== 'claim' && row.owner !== actor) throw new InputError('Claim the document first', 409);
    const next = { ...row, owner: actor, status: 'review' };
    if (action === 'skip') {
      next.status = 'skipped';
      next.owner = null;
    }
    if (action === 'auto') {
      const diff = computeWordDiff(row.original, row.proposal, row.proposal);
      if (!accepts(diff.removedCount, diff.aiAddedCount)) {
        throw new InputError('Automatic threshold exceeded. Review manually.', 422);
      }
      if (row.text !== row.proposal) throw new InputError('Draft contains manual edits. Review manually.', 422);
      next.status = 'automatic';
      next.owner = null;
    }
    if (action === 'draft' || action === 'approve') {
      next.title = string(input.title, 'title', 200);
      next.category = string(input.category, 'category', 100, true);
      next.text = string(input.text, 'text', 16000);
      next.notes = string(input.notes, 'notes', 3000, true);
      if (action === 'approve') {
        next.status = 'approved';
        next.owner = null;
      }
    }
    db.prepare('UPDATE documents SET title=?,category=?,text=?,notes=?,status=?,owner=?,version=version+1 WHERE id=?')
      .run(next.title, next.category, next.text, next.notes, next.status, next.owner, id);
    db.prepare('INSERT INTO activity(document_id,action,actor) VALUES(?,?,?)').run(id, action, actor);
    return publicDocument(db.prepare('SELECT * FROM documents WHERE id=?').get(id), actor);
  });
}

export function createApp({ filename = 'data/tuzetai.sqlite', seed = true } = {}) {
  const db = openDatabase(filename, seed);
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    try {
      const host = req.headers.host ?? '';
      if (!/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host)) throw new InputError('Local host required', 403);
      if (req.headers.origin && req.headers.origin !== `http://${host}`) throw new InputError('Origin mismatch', 403);
      const path = new URL(req.url, `http://${host}`).pathname;
      if (req.method === 'GET' && assets.has(path)) {
        const [file, type] = assets.get(path);
        res.writeHead(200, { 'Content-Type': type });
        res.end(readFileSync(new URL(`./public/${file}`, import.meta.url)));
        return;
      }
      if (req.method === 'GET' && path === '/api/documents') {
        json(200, db.prepare('SELECT * FROM documents ORDER BY rowid').all().map(row => publicDocument(row, req.headers['x-reviewer'])));
        return;
      }
      if (req.method === 'GET' && path === '/api/export') {
        res.setHeader('Content-Disposition', 'attachment; filename="tuzetai-reviews.json"');
        json(200, {
          documents: db.prepare("SELECT * FROM documents WHERE status IN ('approved','automatic') ORDER BY rowid").all().map(row => publicDocument(row)),
          activity: db.prepare('SELECT document_id,action,at FROM activity ORDER BY id').all(),
        });
        return;
      }
      if (req.method === 'POST' && path === '/api/import') {
        const input = await body(req);
        json(201, { count: insert(db, input.documents) });
        return;
      }
      const match = path.match(/^\/api\/documents\/([a-zA-Z0-9_-]+)\/([a-z]+)$/);
      if (req.method === 'POST' && match && commands.has(match[2])) {
        const input = await body(req);
        const actor = req.headers['x-reviewer'] ?? '';
        if (!actorPattern.test(actor)) throw new InputError('Invalid review session');
        json(200, change(db, match[1], match[2], input, actor));
        return;
      }
      json(404, { error: 'Not found' });
    } catch (error) {
      if (!(error instanceof InputError)) console.error(error);
      if (!res.headersSent) json(error.status ?? 500, { error: error.status ? error.message : 'Internal server error' });
    }
  });
  server.on('close', () => db.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 4178);
  const filename = process.env.TUZET_DB ?? 'data/tuzetai.sqlite';
  createApp({ filename, seed: process.env.TUZET_DEMO !== '0' }).listen(port, '127.0.0.1', () => {
    console.log(`TUZETAI: http://127.0.0.1:${port}`);
  });
}
