// Copyright (c) 2026 Mamadou Kane Diallo <petitkanediallo@gmail.com>
// SPDX-License-Identifier: MIT
import {encode, identifier} from './codec.js';

export function retryDelay(header, now) {
  if (!header) return 0;
  if (/^\d+$/.test(header.trim())) {
    const ms = Number(header) * 1000;
    return Number.isSafeInteger(ms) ? ms : 0;
  }
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

/** Acknowledged means stored by the receiving server, never read by a recipient. */
export class Outbox {
  constructor({store, getScope, send, now = Date.now, random = Math.random,
    uuid = () => crypto.randomUUID(), timeoutMs = 10_000, leaseMs = 30_000}) {
    if (!store || typeof getScope !== 'function' || typeof send !== 'function') throw new TypeError('store, getScope and send are required');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || !Number.isSafeInteger(leaseMs) || leaseMs < timeoutMs + 1000) throw new TypeError('Lease must exceed timeout by at least 1 second');
    Object.assign(this, {store, getScope, send, now, random, uuid, timeoutMs, leaseMs});
    this.running = null;
  }
  async enqueue(payload, {id = this.uuid()} = {}) {
    const scope = identifier(await this.getScope(), 'account scope');
    identifier(id);
    return this.store.add({scope, id, body: encode(payload), state: 'pending', attempts: 0,
      createdAt: this.now(), nextAt: this.now(), leaseUntil: 0, token: null, receipt: null, reason: null});
  }
  async list() { return this.store.list(identifier(await this.getScope(), 'account scope')); }
  async resumeAuthentication() { return this.store.resume(identifier(await this.getScope(), 'account scope'), this.now()); }
  async flush({max = 20} = {}) {
    if (!Number.isSafeInteger(max) || max < 1 || max > 100) throw new RangeError('max must be 1..100');
    if (this.running) return this.running;
    this.running = this.drain(max);
    try { return await this.running; } finally { this.running = null; }
  }
  async drain(max) {
    const scope = identifier(await this.getScope(), 'account scope');
    const stats = {acknowledged: 0, retried: 0, blocked: 0, stale: 0, scopeChanged: false};
    for (let i = 0; i < max; i++) {
      if (await this.getScope() !== scope) { stats.scopeChanged = true; break; }
      const token = this.uuid(), item = await this.store.claim(scope, this.now(), this.leaseMs, token);
      if (!item) break;
      if (await this.getScope() !== scope) {
        await this.store.finish(scope, item.id, token, {leaseUntil: 0, token: null});
        stats.scopeChanged = true; break;
      }
      const controller = new AbortController(); let timer;
      let patch, kind = 'retried';
      const delay = () => Math.min(300_000, 1000 * 2 ** Math.min(item.attempts - 1, 18)) * (0.75 + this.random() * 0.5);
      try {
        const response = await Promise.race([
          Promise.resolve().then(() => this.send({scope, id: item.id, body: item.body, signal: controller.signal})),
          new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, this.timeoutMs); })
        ]);
        if (!response || !Number.isInteger(response.status)) throw new Error('Invalid transport response');
        if (response.status === 200 || response.status === 201) {
          const data = response.data;
          if (data?.key !== item.id || typeof data.receipt?.id !== 'string' || !data.receipt.id ||
            !Number.isSafeInteger(data.receipt.acceptedAt) || data.receipt.acceptedAt < 0) throw new Error('Invalid acknowledgement');
          patch = {state: 'acknowledged', receipt: {id: data.receipt.id, acceptedAt: data.receipt.acceptedAt}, reason: null};
          kind = 'acknowledged';
        } else if (response.status === 401 || response.status === 403) {
          patch = {state: 'blocked', reason: 'authentication'}; kind = 'blocked';
        } else if (response.status === 408 || response.status === 429 || response.status >= 500) {
          patch = {nextAt: this.now() + Math.ceil(Math.max(delay(), retryDelay(response.retryAfter, this.now()))), reason: 'retry'};
        } else { patch = {state: 'blocked', reason: `http-${response.status}`}; kind = 'blocked'; }
      } catch {
        patch = {nextAt: this.now() + Math.ceil(delay()), reason: 'network-or-acknowledgement'};
      } finally { clearTimeout(timer); controller.abort(); }
      const changed = await this.store.finish(scope, item.id, token, {...patch, leaseUntil: 0, token: null});
      stats[changed ? kind : 'stale']++;
      if (kind === 'blocked' && patch.reason === 'authentication') break;
    }
    return stats;
  }
}

/** Fresh credentials are supplied by the browser at send time; never stored in the queue. */
export function httpSender(endpoint, fetcher = fetch) {
  const url = new URL(endpoint, globalThis.location?.href);
  if (globalThis.location && url.origin !== location.origin) throw new TypeError('Use a same-origin endpoint');
  if (url.username || url.password || url.search || url.hash) throw new TypeError('Endpoint must not contain credentials, query or fragment');
  return async ({scope, id, body, signal}) => {
    const response = await fetcher(url, {method: 'POST', credentials: 'same-origin', redirect: 'error', signal,
      headers: {'Content-Type': 'application/json', 'Idempotency-Key': id}, body: JSON.stringify({scope, payload: JSON.parse(body)})});
    const data = response.status === 200 || response.status === 201 ? await response.json() : null;
    return {status: response.status, data, retryAfter: response.headers.get('Retry-After')};
  };
}
