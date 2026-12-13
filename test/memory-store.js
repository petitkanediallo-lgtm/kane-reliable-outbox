// Test adapter: production browser persistence is IndexedDB, not this Map.
export class MemoryStore {
  rows = new Map();
  key(scope, id) { return `${scope}/${id}`; }
  async add(row) {
    const key = this.key(row.scope, row.id), previous = this.rows.get(key);
    if (previous && previous.body !== row.body) throw new Error('Id conflict');
    if (!previous) this.rows.set(key, structuredClone(row)); return row.id;
  }
  async list(scope) { return [...this.rows.values()].filter(v => v.scope === scope).map(v => structuredClone(v)); }
  async claim(scope, now, lease, token) {
    if ([...this.rows.values()].some(v => v.scope === scope && v.state === 'blocked' && v.reason === 'authentication')) return null;
    const row = [...this.rows.values()].find(v => v.scope === scope && v.state === 'pending' && v.nextAt <= now && v.leaseUntil <= now);
    if (!row) return null;
    Object.assign(row, {token, leaseUntil: now + lease, attempts: row.attempts + 1}); return structuredClone(row);
  }
  async finish(scope, id, token, patch) {
    const row = this.rows.get(this.key(scope, id)); if (!row || row.token !== token) return false;
    Object.assign(row, structuredClone(patch)); return true;
  }
  async resume(scope, now) {
    let count = 0;
    for (const row of this.rows.values()) if (row.scope === scope && row.state === 'blocked' && row.reason === 'authentication') {
      Object.assign(row, {state: 'pending', reason: null, nextAt: now, token: null, leaseUntil: 0}); count++;
    }
    return count;
  }
}
