import { createHash, randomBytes } from 'node:crypto';
import { ObjectId } from 'mongodb';
import type { Database } from '../db.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Starts a session and returns the token the SvelteKit server keeps in a cookie. */
export async function createSession(db: Database, userId: ObjectId, days: number) {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + days * DAY_MS);
  await db.sessions.insertOne({
    _id: new ObjectId(),
    tokenHash: hashToken(token),
    userId,
    createdAt: now,
    expiresAt,
  });
  return { token, expiresAt };
}

/** The live session for a token, or null if it is unknown, logged out, or expired. */
export function findSession(db: Database, token: string) {
  return db.sessions.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } });
}

export async function deleteSession(db: Database, sessionId: ObjectId) {
  await db.sessions.deleteOne({ _id: sessionId });
}
