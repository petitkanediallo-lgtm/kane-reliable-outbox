// Copyright (c) 2026 Mamadou Kane Diallo <petitkanediallo@gmail.com>
// SPDX-License-Identifier: MIT
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {encode, identifier} from '../src/codec.js';

export function openReceiver(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS accepted_messages (
      owner TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
      body TEXT NOT NULL, receipt_id TEXT NOT NULL, accepted_at INTEGER NOT NULL,
      PRIMARY KEY(owner, key));`);
  return db;
}
/** owner MUST come from the verified server session, never a client header. */
export function acceptMessage(db, owner, key, payload) {
  identifier(owner, 'authenticated owner'); identifier(key, 'idempotency key');
  if (!payload || typeof payload.text !== 'string' || !payload.text.trim() || payload.text.length > 2048 ||
    Object.keys(payload).some(k => k !== 'text')) return {status: 422, data: {error: 'Expected {text}, 1..2048 characters'}};
  const body = encode(payload), fingerprint = createHash('sha256').update(body).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = db.prepare('SELECT * FROM accepted_messages WHERE owner=? AND key=?').get(owner, key);
    if (previous) {
      db.exec('COMMIT');
      if (previous.fingerprint !== fingerprint) return {status: 409, data: {error: 'Key already used for another payload'}};
      return {status: 200, data: {key, replayed: true, receipt: {id: previous.receipt_id, acceptedAt: previous.accepted_at}}};
    }
    const receipt = {id: randomUUID(), acceptedAt: Date.now()};
    // The application effect (inserting the message) and duplicate guard are
    // this SAME durable transaction. Never put an external API call here.
    db.prepare('INSERT INTO accepted_messages VALUES(?,?,?,?,?,?)').run(owner, key, fingerprint, body, receipt.id, receipt.acceptedAt);
    db.exec('COMMIT');
    return {status: 201, data: {key, replayed: false, receipt}};
  } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
}
