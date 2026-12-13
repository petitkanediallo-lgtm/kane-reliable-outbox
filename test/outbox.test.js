import test from 'node:test';
import assert from 'node:assert/strict';
import {Outbox, retryDelay, httpSender} from '../src/outbox.js';
import {encode} from '../src/codec.js';
import {MemoryStore} from './memory-store.js';

function fixture(send) {
  let time = 100_000, scope = 'alice', number = 0;
  const store = new MemoryStore();
  const options = {store, getScope: () => scope, send, now: () => time, random: () => 0.5, uuid: () => `id-${++number}`};
  return {store, options, box: new Outbox(options), advance: ms => { time += ms; }, scope: next => { scope = next; }};
}
const ack = item => ({status: 201, data: {key: item.id, receipt: {id: 'receipt-' + item.id, acceptedAt: 100_000}}});
test('offline enqueue completes before sending and a retry reuses the same stable key', async () => {
  let online = false; const keys = [];
  const f = fixture(async item => { keys.push(item.id); if (!online) throw Error('offline'); return ack(item); });
  const id = await f.box.enqueue({text: 'Hello'}); assert.equal(keys.length, 0);
  assert.equal((await f.box.flush()).retried, 1); assert.equal((await f.box.list())[0].state, 'pending');
  online = true; f.advance(1000); assert.equal((await f.box.flush()).acknowledged, 1);
  assert.deepEqual(keys, [id, id]); assert.equal((await f.box.list())[0].state, 'acknowledged');
});
test('overlapping workers share an atomic lease rather than sending the same queued row', async () => {
  let calls = 0, release;
  const f = fixture(item => { calls++; return new Promise(resolve => { release = () => resolve(ack(item)); }); });
  await f.box.enqueue({text: 'one'});
  const first = f.box.flush(); await new Promise(resolve => setImmediate(resolve));
  const second = new Outbox(f.options); await second.flush(); assert.equal(calls, 1);
  release(); await first; assert.equal((await f.box.list())[0].attempts, 1);
});
test('an expired crashed worker lease is recoverable and a stale completion is fenced', async () => {
  const f = fixture(ack); const id = await f.box.enqueue({text: 'persisted'});
  await f.store.claim('alice', 100_000, 30_000, 'crashed-worker');
  assert.equal((await f.box.flush()).acknowledged, 0);
  f.advance(30_001); await f.box.flush();
  assert.equal(await f.store.finish('alice', id, 'crashed-worker', {state: 'pending'}), false);
  assert.equal((await f.box.list())[0].state, 'acknowledged');
});
test('old account messages are neither listed nor flushed under a new account', async () => {
  const sent = [], f = fixture(item => { sent.push(item.scope); return ack(item); });
  await f.box.enqueue({text: 'Alice private draft'}); f.scope('bob');
  assert.equal((await f.box.list()).length, 0); await f.box.flush(); assert.equal(sent.length, 0);
  await f.box.enqueue({text: 'Bob draft'}); await f.box.flush(); assert.deepEqual(sent, ['bob']);
  f.scope('alice'); assert.equal((await f.box.list())[0].state, 'pending');
});
test('an account change after claiming releases the lease without transmitting', async () => {
  const f = fixture(() => { throw Error('must not send'); }); await f.box.enqueue({text: 'Alice'});
  let reads = 0; const box = new Outbox({...f.options, getScope: () => ++reads < 3 ? 'alice' : 'bob'});
  assert.equal((await box.flush()).scopeChanged, true);
  assert.equal((await f.store.list('alice'))[0].leaseUntil, 0);
});
test('401 pauses the account queue until explicit authentication recovery', async () => {
  let status = 401, calls = 0; const f = fixture(item => { calls++; return status === 201 ? ack(item) : {status}; });
  await f.box.enqueue({text: 'first'}); await f.box.enqueue({text: 'second'});
  await f.box.flush(); assert.equal(calls, 1);
  await f.box.flush(); assert.equal(calls, 1);
  status = 201; assert.equal(await f.box.resumeAuthentication(), 1); await f.box.flush();
  assert((await f.box.list()).every(row => row.state === 'acknowledged'));
});
test('validation conflicts stay blocked, while 429 obeys Retry-After', async () => {
  let status = 429; const f = fixture(item => status === 201 ? ack(item) : {status, retryAfter: '60'});
  await f.box.enqueue({text: 'Hello'}); await f.box.flush();
  f.advance(59_999); assert.equal((await f.box.flush()).retried, 0);
  f.advance(1); status = 409; await f.box.flush(); assert.equal((await f.box.list())[0].reason, 'http-409');
  assert.equal(await f.box.resumeAuthentication(), 0);
});
test('a malformed success is retried and never presented as acknowledged', async () => {
  const f = fixture(() => ({status: 200, data: {key: 'different', receipt: {id: 'x', acceptedAt: 1}}}));
  await f.box.enqueue({text: 'pending'}); await f.box.flush(); assert.equal((await f.box.list())[0].state, 'pending');
});
test('a hung transport times out and the persisted message remains retryable', async () => {
  const f = fixture(() => new Promise(() => {})); const box = new Outbox({...f.options, timeoutMs: 10, leaseMs: 1100});
  await box.enqueue({text: 'network stalled'}); assert.equal((await box.flush()).retried, 1);
  assert.equal((await box.list())[0].state, 'pending');
});
test('stable key cannot silently replace another local payload', async () => {
  const f = fixture(ack); await f.box.enqueue({a: 1, b: 2}, {id: 'stable'});
  assert.equal(await f.box.enqueue({b: 2, a: 1}, {id: 'stable'}), 'stable');
  await assert.rejects(f.box.enqueue({a: 2}, {id: 'stable'}));
});
test('JSON validation refuses silent coercion, oversized bodies, cycles and invalid scopes', async () => {
  for (const value of [undefined, NaN, Infinity, 1n, new Date(), {x: undefined}, ['x'.repeat(50_001)]]) assert.throws(() => encode(value));
  const cyclic = {}; cyclic.self = cyclic; assert.throws(() => encode(cyclic));
  const f = fixture(ack); f.scope(null); await assert.rejects(f.box.enqueue({text: 'x'}));
});
test('Retry-After supports HTTP dates and HTTP sender never follows redirects', async () => {
  const now = Date.UTC(2026, 11, 13); assert.equal(retryDelay(new Date(now + 60_000).toUTCString(), now), 60_000);
  assert.equal(retryDelay('garbage', now), 0);
  const sent = [], send = httpSender('https://example.test/api/messages', async (_, options) => {
    sent.push(options); return Response.json({key: 'key', receipt: {id: 'receipt', acceptedAt: 1}}, {status: 201});
  });
  await send({scope: 'alice', id: 'key', body: '{"text":"x"}', signal: new AbortController().signal});
  assert.equal(sent[0].redirect, 'error'); assert.equal(sent[0].headers['Idempotency-Key'], 'key');
  assert.equal(JSON.parse(sent[0].body).scope, 'alice');
  assert.throws(() => httpSender('https://example.test/?token=secret'));
});
