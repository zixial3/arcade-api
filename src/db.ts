import { MongoClient, type Binary, type Collection, type Db, type ObjectId } from 'mongodb';
import type { BattleshipBoard } from '@zixial3/arcade-core';

export interface UserDoc {
  _id: ObjectId;
  /** Stored lower-case; unique at the database level. */
  email: string;
  username: string;
  /** Lower-case copy of `username`, so "Ann" and "ann" can't both exist. */
  usernameKey: string;
  /** bcrypt hash. The plain password is never stored. */
  passwordHash: string;
  avatar?: { contentType: string; data: Binary };
  createdAt: Date;
}

export interface SessionDoc {
  _id: ObjectId;
  /** SHA-256 of the session token; the token itself only lives in the user's cookie. */
  tokenHash: string;
  userId: ObjectId;
  createdAt: Date;
  expiresAt: Date;
}

export type Seat = 0 | 1;

export interface PlayerDoc {
  /** `null` for the AI opponent. */
  userId: ObjectId | null;
  username: string;
  isAi: boolean;
  hasAvatar: boolean;
}

export type GameStatus = 'waiting' | 'active' | 'finished';

export interface GameDoc {
  _id: ObjectId;
  status: GameStatus;
  /** Seat 0 created the game; seat 1 joined it (or is the AI). */
  players: PlayerDoc[];
  /** `boards[seat]` is that player's own fleet, with every shot fired at it. */
  boards: BattleshipBoard[];
  /** Seat whose turn it is; `null` while waiting or once finished. */
  turn: Seat | null;
  winner: Seat | null;
  /** Bumped on every change, so two shots can't be applied to the same state. */
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A finished Liar's Dice game. Live rooms stay in memory; only results are saved. */
export interface DiceGameDoc {
  _id: ObjectId;
  roomId: string;
  players: { userId: ObjectId; username: string }[];
  winnerId: ObjectId;
  rounds: number;
  startedAt: Date;
  finishedAt: Date;
}

export interface ChatMessageDoc {
  _id: ObjectId;
  userId: ObjectId;
  username: string;
  hasAvatar: boolean;
  text: string;
  sentAt: Date;
}

export interface Database {
  users: Collection<UserDoc>;
  sessions: Collection<SessionDoc>;
  games: Collection<GameDoc>;
  diceGames: Collection<DiceGameDoc>;
  chat: Collection<ChatMessageDoc>;
}

export function collections(db: Db): Database {
  return {
    users: db.collection<UserDoc>('users'),
    sessions: db.collection<SessionDoc>('sessions'),
    games: db.collection<GameDoc>('games'),
    diceGames: db.collection<DiceGameDoc>('diceGames'),
    chat: db.collection<ChatMessageDoc>('chatMessages'),
  };
}

export async function ensureIndexes(db: Database): Promise<void> {
  await Promise.all([
    db.users.createIndex({ email: 1 }, { unique: true }),
    db.users.createIndex({ usernameKey: 1 }, { unique: true }),
    db.sessions.createIndex({ tokenHash: 1 }, { unique: true }),
    // MongoDB deletes expired sessions on its own.
    db.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.games.createIndex({ status: 1, updatedAt: -1 }),
    db.games.createIndex({ 'players.userId': 1, updatedAt: -1 }),
    db.diceGames.createIndex({ winnerId: 1 }),
    db.chat.createIndex({ sentAt: -1 }),
  ]);
}

export async function connect(uri: string, dbName: string) {
  const client = new MongoClient(uri);
  await client.connect();
  const db = collections(client.db(dbName));
  await ensureIndexes(db);
  return { client, db };
}
