import type { Rng } from '@zixial3/arcade-core';
import type { Database, SessionDoc, UserDoc } from './db.js';
import type { RoomManager } from './rooms/manager.js';
import type { TicketSigner } from './realtime/tickets.js';

/** Everything the routes need, passed in so tests can swap the database or the dice. */
export interface Deps {
  db: Database;
  sessionDays: number;
  /** Used for ship placement, who goes first, and the AI. */
  random: Rng;
  /** Live Liar's Dice rooms (in memory). */
  rooms: RoomManager;
  tickets: TicketSigner;
}

/** Hono context variables set by the `identify` middleware. */
export interface AppEnv {
  Variables: {
    user: UserDoc | null;
    session: SessionDoc | null;
  };
}
