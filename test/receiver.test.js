import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openReceiver, acceptMessage} from '../examples/sqlite-receiver.js';
import {createDemoServer} from '../examples/server.js';
import {Outbox, httpSender} from '../src/outbox.js';
import {MemoryStore} from './memory-store.js';

function database(t) {
  const root = mkdtempSync(join(tmpdir(), 'kane-outbox-'));
  t.after(() => rmSync(root, {recursive: true, force: true})); return join(root, 'messages.sqlite');
}
test('replay returns the original receipt, while conflicting payloads cannot change stored messages', t => {
  const db = openReceiver(database(t)); t.after(() => db.close());
  const first = acceptMessage(db, 'alice', 'key-1', {text: 'hello'});
  const again = acceptMessage(db, 'alice', 'key-1', {text: 'hello'});
  assert.equal(first.status, 201); assert.equal(again.status, 200);
  assert.deepEqual(first.data.receipt, again.data.receipt);
  assert.equal(acceptMessage(db, 'alice', 'key-1', {text: 'changed'}).status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accepted_messages').get().n, 1);
});
test('idempotency survives a real SQLite reopen and is scoped to the authenticated account', t => {
  const file = database(t); let db = openReceiver(file);
  const result = acceptMessage(db, 'alice', 'same-key', {text: 'Alice'}); db.close(); db = openReceiver(file); t.after(() => db.close());
  assert.deepEqual(acceptMessage(db, 'alice', 'same-key', {text: 'Alice'}).data.receipt, result.data.receipt);
  assert.equal(acceptMessage(db, 'bob', 'same-key', {text: 'Bob'}).status, 201);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accepted_messages').get().n, 2);
});
test('invalid messages never create a duplicate reservation or application side effect', t => {
  const db = openReceiver(database(t)); t.after(() => db.close());
  for (const payload of [null, {}, {text: ''}, {text: 'x', amount: 100}, {text: 'x'.repeat(2049)}]) assert.equal(acceptMessage(db, 'alice', 'key', payload).status, 422);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accepted_messages').get().n, 0);
});
async function server(t) {
  const db = openReceiver(database(t)), app = createDemoServer(db);
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => { app.closeAllConnections(); await new Promise(resolve => app.close(resolve)); db.close(); });
  return {db, url: `http://127.0.0.1:${app.address().port}`};
}
test('real HTTP: lost acknowledgement after commit retries to one stored message', async t => {
  const {db, url} = await server(t); let first = true, now = 100_000;
  const fetcher = (address, options) => {
    if (first) { first = false; options.headers['X-Demo-Drop-Ack'] = '1'; }
    return fetch(address, options);
  };
  const box = new Outbox({store: new MemoryStore(), getScope: () => 'demo', now: () => now,
    random: () => 0.5, send: httpSender(url + '/api/messages', fetcher)});
  await box.enqueue({text: 'The server commits this message before disconnecting'});
  assert.equal((await box.flush()).retried, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accepted_messages').get().n, 1);
  now += 1000; assert.equal((await box.flush()).acknowledged, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accepted_messages').get().n, 1);
});
test('real HTTP: simultaneous duplicate requests converge to one durable receipt', async t => {
  const {db, url} = await server(t);
  const request = () => fetch(url + '/api/messages', {method: 'POST', headers: {'Content-Type': 'application/json', 'Idempotency-Key': 'concurrent'}, body: JSON.stringify({scope: 'demo', payload: {text: 'one'}})}).then(r => r.json());
  const responses = await Promise.all(Array.from({length: 20}, request));
  assert.equal(new Set(responses.map(r => r.receipt.id)).size, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM accepted_messages').get().n, 1);
});
test('real HTTP: account mismatch, cross-origin calls and private paths are refused', async t => {
  const {url} = await server(t);
  assert.equal((await fetch(url + '/api/messages', {method: 'POST', headers: {'Idempotency-Key': 'key'}, body: JSON.stringify({scope: 'someone-else', payload: {text: 'no'}})})).status, 403);
  assert.equal((await fetch(url + '/_demo/messages', {headers: {Origin: 'https://other.test'}})).status, 403);
  assert.equal((await fetch(url + '/.git/config')).status, 404);
});
