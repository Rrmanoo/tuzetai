import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp, accepts } from '../server.js';
import { computeWordDiff } from '../public/diff.js';

test('strict 200/201 acceptance threshold on both counters', () => {
  assert.equal(accepts(200, 200), true);
  assert.equal(accepts(201, 0), false);
  assert.equal(accepts(0, 201), false);
});

test('counts editor additions separately and escapes markup', () => {
  const diff = computeWordDiff('бір екі', 'бір үш төрт', 'бір үш');
  assert.deepEqual([diff.removedCount, diff.aiAddedCount, diff.userAddedCount], [1, 1, 1]);
  const unsafe = '<img/src=x/onerror="alert(1)">';
  const html = computeWordDiff('мәтін', unsafe, unsafe).htmlB;
  assert.doesNotMatch(html, /<img|data-norm="[^"]*"alert/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&quot;/);
});

test('queue, ownership, draft, export, automatic review and atomic import', async t => {
  const app = createApp({ filename: ':memory:' });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const actor = 'test-actor-one';
  async function request(path, options = {}) {
    const headers = { 'X-Reviewer': options.actor ?? actor };
    if (options.origin) headers.Origin = options.origin;
    if (options.body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, {
      headers,
      method: options.body ? 'POST' : 'GET',
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    return { status: response.status, value: await response.json() };
  }

  const { value: queue } = await request('/api/documents');
  assert.equal(queue.length, 3);
  assert.equal(queue.filter(item => item.provenance.kind === 'official_excerpt').length, 2);
  const path = '/api/documents/' + queue[0].id;
  const claim = await request(path + '/claim', { body: { version: 0 } });
  assert.equal(claim.value.mine, true);
  assert.equal((await request(path + '/claim', { actor: 'test-actor-two', body: { version: 1 } })).status, 409);
  assert.equal((await request(path + '/approve', { body: { version: 0 } })).status, 409);

  const edited = { version: 1, title: 'Тексерілген мәтін', text: 'Редактор түзеткен мәтін', category: 'Құқық', notes: 'Тексерілді' };
  const draft = await request(path + '/draft', { body: edited });
  assert.equal(draft.value.status, 'review');
  assert.equal(draft.value.text, edited.text);
  assert.equal((await request(path + '/auto', { body: { version: 2 } })).status, 422);
  assert.equal((await request(path + '/approve', { body: { ...edited, version: 2 } })).value.status, 'approved');

  const second = '/api/documents/' + queue[1].id;
  assert.equal((await request(second + '/claim', { body: { version: 0 } })).status, 200);
  assert.equal((await request(second + '/auto', { body: { version: 1 } })).value.status, 'automatic');
  const result = (await request('/api/export')).value;
  assert.deepEqual(result.documents.map(item => item.status), ['approved', 'automatic']);
  assert.deepEqual(result.activity.map(item => item.action), ['claim', 'draft', 'approve', 'claim', 'auto']);

  const third = '/api/documents/' + queue[2].id;
  await request(third + '/claim', { body: { version: 0 } });
  assert.equal((await request(third + '/skip', { body: { version: 1 } })).value.claimed, false);
  assert.equal((await request(third + '/claim', { actor: 'test-actor-two', body: { version: 2 } })).value.mine, true);

  const example = { id: 'imported', title: 'Мәтін', original: 'Басы', proposal: 'Соңы' };
  assert.equal((await request('/api/import', { body: { documents: [example, example] } })).status, 409);
  assert.equal((await request('/api/import', { body: { documents: [example] } })).status, 201);
  assert.equal((await request('/api/documents', { origin: 'https://example.invalid' })).status, 403);
});
