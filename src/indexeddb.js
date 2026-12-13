// Copyright (c) 2026 Mamadou Kane Diallo <petitkanediallo@gmail.com>
// SPDX-License-Identifier: MIT
function modify(row, patch) { return {...row, ...patch}; }
export async function openOutboxStore(name = 'kane-reliable-outbox', factory = globalThis.indexedDB) {
  if (!factory) throw new Error('IndexedDB is unavailable; do not pretend the message was saved');
  const db = await new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('messages', {keyPath: ['scope', 'id']});
      store.createIndex('scope', 'scope');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close older tabs before upgrading the outbox'));
  });
  db.onversionchange = () => db.close();
  function transaction(write, work) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('messages', write ? 'readwrite' : 'readonly');
      let result, failure;
      // Resolve only after the transaction commits, never after request success.
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || tx.error || new Error('Storage transaction aborted'));
      tx.onerror = () => {};
      try { work(tx.objectStore('messages'), value => { result = value; }, error => { failure = error; tx.abort(); }); }
      catch (error) { failure = error; tx.abort(); }
    });
  }
  function rows(scope, write, action) {
    return transaction(write, (store, done, fail) => {
      const request = store.index('scope').getAll(scope);
      request.onsuccess = () => { try { action(request.result, store, done); } catch (error) { fail(error); } };
    });
  }
  return {
    add(row) { return transaction(true, (store, done, fail) => {
      const get = store.get([row.scope, row.id]);
      get.onsuccess = () => {
        if (get.result) {
          if (get.result.body !== row.body) { fail(new Error('This id already belongs to another payload')); return; }
          done(get.result.id);
        } else { store.add(row); done(row.id); }
      };
    }); },
    list(scope) { return rows(scope, false, (items, _, done) => done(items.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)))); },
    claim(scope, now, lease, token) { return rows(scope, true, (items, store, done) => {
      if (items.some(v => v.state === 'blocked' && v.reason === 'authentication')) { done(null); return; }
      const row = items.filter(v => v.state === 'pending' && v.nextAt <= now && v.leaseUntil <= now)
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
      if (!row) { done(null); return; }
      const next = modify(row, {token, leaseUntil: now + lease, attempts: row.attempts + 1});
      store.put(next); done(next);
    }); },
    finish(scope, id, token, patch) { return transaction(true, (store, done) => {
      const get = store.get([scope, id]); get.onsuccess = () => {
        if (get.result?.token !== token) { done(false); return; }
        store.put(modify(get.result, patch)); done(true);
      };
    }); },
    resume(scope, now) { return rows(scope, true, (items, store, done) => {
      let count = 0;
      for (const row of items) if (row.state === 'blocked' && row.reason === 'authentication') {
        store.put(modify(row, {state: 'pending', reason: null, nextAt: now, token: null, leaseUntil: 0})); count++;
      }
      done(count);
    }); },
    close() { db.close(); }
  };
}
