import type { Rng } from '@zixial3/arcade-core';
import type { Database, SessionDoc, UserDoc } from './db.js';

/** Everything the routes need, passed in so tests can swap the database or the dice. */
export interface Deps {
  db: Database;
  sessionDays: number;
  /** Used for ship placement, who goes first, and the AI. */
  random: Rng;
}

/** Hono context variables set by the `identify` middleware. */
export interface AppEnv {
  Variables: {
    user: UserDoc | null;
    session: SessionDoc | null;
  };
}
