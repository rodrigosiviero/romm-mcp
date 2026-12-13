import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const expected = [];
const api = createHttpServer(async (req, res) => {
  try {
    const next = expected.shift();
    assert.ok(next, `Unexpected ${req.method} ${req.url}`);
    const url = new URL(req.url, 'http://127.0.0.1');
    assert.equal(req.method, next.method);
    assert.equal(url.pathname, next.path);
    assert.deepEqual(Object.fromEntries(url.searchParams), next.query ?? {});
    assert.equal(req.headers.authorization, 'Bearer test-token');
    if (next.form || next.json) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      if (next.form) {
        assert.match(req.headers['content-type'], /^multipart\/form-data; boundary=/);
        const request = new Request(url, { method: req.method, headers: req.headers, body });
        assert.deepEqual(Object.fromEntries(await request.formData()), next.form);
      } else {
        assert.equal(req.headers['content-type'], 'application/json');
        assert.deepEqual(JSON.parse(body.toString()), next.json);
      }
    }
    res.writeHead(next.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(next.reply));
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(error.message);
  }
});
api.listen(0, '127.0.0.1');
await once(api, 'listening');
after(() => new Promise((resolve) => api.close(resolve)));
process.env.ROMM_BASE_URL = `http://127.0.0.1:${api.address().port}`;
process.env.ROMM_API_KEY = 'test-token';
process.env.ROMM_DEBUG = '0';
const { createServer } = await import('../dist/server.js');

function expect(method, path, reply, options = {}) {
  expected.push({ method, path, reply, ...options });
}

async function call(name, args, { readOnly = false, error = false } = {}) {
  process.env.ROMM_READ_ONLY = readOnly ? '1' : '0';
  const [toClient, toServer] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  const client = new Client({ name: 'contract-test', version: '1' });
  try {
    await server.connect(toServer);
    await client.connect(toClient);
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.map((item) => item.text).join('\n');
    assert.equal(Boolean(result.isError), error, text);
    return text;
  } finally {
    await client.close();
    await server.close();
  }
}

test.afterEach(() => assert.deepEqual(expected.splice(0), [], 'Expected RomM calls not received'));

test('reads active sessions on the addressed ROM and history on its own route', async () => {
  expect('GET', '/api/activity/rom/7', [{ rom_id: 7, rom_name: 'Game', username: 'player', started_at: '2026-01-02T03:04:05Z' }]);
  assert.match(await call('romm_activity', { rom_id: 7 }), /2026-01-02T03:04:05Z.*Game/);
  expect('GET', '/api/play-sessions', [{ rom_id: 7, start_time: '2026-01-01T12:00:00Z', duration_ms: 120000 }], { query: { rom_id: '7', limit: '2', offset: '4' } });
  assert.match(await call('romm_play_history', { rom_id: 7, limit: 2, offset: 4 }), /ROM #7.*120 s/);
});

test('reads recommendations and similar ROMs without refreshing the index', async () => {
  const result = [{ rom: { id: 7, name: 'Game', platform_display_name: 'Console' }, reasons: [{ facet: 'genre', value: 'Platformer' }] }];
  expect('GET', '/api/recommendations', result, { query: { limit: '1' } });
  assert.match(await call('romm_recommendations', { limit: 1 }, { readOnly: true }), /\[7\].*Game.*genre: Platformer/);
  expect('GET', '/api/roms/2/similar', result, { query: { limit: '1' } });
  assert.match(await call('romm_recommendations', { rom_id: 2, limit: 1 }), /\[7\].*Game/);
});

test('writes metadata as form data, uses the notes endpoint, and only modifies the caller’s favorites', async () => {
  expect('PUT', '/api/roms/7', { id: 7, name: 'Renamed' }, { form: { name: 'Renamed' } });
  expect('POST', '/api/roms/7/notes', { id: 22 }, { json: { title: 'Note', content: 'A note' } });
  expect('GET', '/api/users/me', { id: 2 });
  expect('GET', '/api/collections', [{ id: 18, user_id: 3, is_favorite: true }, { id: 19, user_id: 2, is_favorite: true }]);
  expect('POST', '/api/collections/19/roms', { id: 19 }, { json: { rom_ids: [7] } });
  assert.match(await call('romm_update_rom', { id: 7, name: 'Renamed', note_raw_markdown: 'A note', is_favorite: true }), /Renamed/);
  expect('GET', '/api/users/me', { id: 2 });
  expect('GET', '/api/collections', [{ id: 19, user_id: 2, is_favorite: true }]);
  expect('DELETE', '/api/collections/19/roms', { id: 19 }, { json: { rom_ids: [7] } });
  assert.match(await call('romm_update_rom', { id: 7, is_favorite: false }), /removed from favorites/i);
});

test('creates collections with a form, retains existing members, and adds new members without replacement', async () => {
  expect('POST', '/api/collections', { id: 19, name: 'Shelf', rom_count: 0 }, { form: { name: 'Shelf' }, query: { is_public: 'false' } });
  expect('POST', '/api/collections/19/roms', { id: 19, name: 'Shelf', rom_count: 1 }, { json: { rom_ids: [7] } });
  assert.match(await call('romm_manage_collections', { action: 'create', name: 'Shelf', rom_ids: [7], is_public: false }), /with 1 ROMs/);
  expect('GET', '/api/collections/19', { id: 19, rom_ids: [7] });
  expect('PUT', '/api/collections/19', { id: 19, name: 'New shelf' }, { form: { name: 'New shelf', rom_ids: '[7]' } });
  assert.match(await call('romm_manage_collections', { action: 'update', id: 19, name: 'New shelf' }), /New shelf/);
  expect('POST', '/api/collections/19/roms', { id: 19, name: 'New shelf' }, { json: { rom_ids: [8] } });
  assert.match(await call('romm_manage_collections', { action: 'update', id: 19, rom_ids: [8] }), /New shelf/);
  expect('GET', '/api/collections/19', { id: 19 });
  assert.match(await call('romm_manage_collections', { action: 'update', id: 19, name: 'Another title' }, { error: true }), /refusing to replace/i);
  assert.match(await call('romm_manage_collections', { action: 'update', id: 19, rom_ids: [8] }, { readOnly: true, error: true }), /READ_ONLY/);
});

test('confirms scans, observes read-only mode, tracks queued work, and propagates conflicts', async () => {
  assert.match(await call('romm_system', { action: 'scan' }), /confirm_scan=true/);
  assert.match(await call('romm_system', { action: 'scan', confirm_scan: true }, { readOnly: true, error: true }), /READ_ONLY/);
  expect('POST', '/api/tasks/scan', { task_id: 'job-a', status: 'queued' }, { json: { type: 'quick' }, status: 202 });
  assert.match(await call('romm_system', { action: 'scan', confirm_scan: true }), /queued.*job-a/i);
  expect('POST', '/api/tasks/scan', { task_id: 'job-b', status: 'queued' }, { json: { type: 'update' }, status: 202 });
  assert.match(await call('romm_system', { action: 'metadata_scan', confirm_scan: true }), /queued.*job-b/i);
  expect('GET', '/api/tasks/job-a', { task_name: 'Quick scan', task_id: 'job-a', status: 'finished' });
  assert.match(await call('romm_system', { action: 'scan_status', task_id: 'job-a' }, { readOnly: true }), /finished/i);
  expect('POST', '/api/tasks/scan', { detail: 'A scan is already running' }, { json: { type: 'quick' }, status: 409 });
  assert.match(await call('romm_system', { action: 'scan', confirm_scan: true }, { error: true }), /409.*already running/);
});
