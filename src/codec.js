// Copyright (c) 2026 Mamadou Kane Diallo <petitkanediallo@gmail.com>
// SPDX-License-Identifier: MIT
export function encode(value) {
  const seen = new Set();
  function visit(item, depth = 0) {
    if (depth > 32) throw new TypeError('JSON nesting exceeds 32 levels');
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (!item || typeof item !== 'object' || seen.has(item)) throw new TypeError('Use finite, acyclic JSON values');
    if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) throw new TypeError('Use plain JSON objects');
    seen.add(item);
    const result = Array.isArray(item) ? Array.from(item, v => visit(v, depth + 1))
      : Object.fromEntries(Object.keys(item).sort().map(k => [k, visit(item[k], depth + 1)]));
    seen.delete(item); return result;
  }
  const text = JSON.stringify(visit(value));
  if (new TextEncoder().encode(text).length > 50_000) throw new RangeError('JSON exceeds 50 KB');
  return text;
}
export function identifier(value, label = 'identifier') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) throw new TypeError(`Invalid ${label}`);
  return value;
}
