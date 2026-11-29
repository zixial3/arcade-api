import type { Context, MiddlewareHandler } from 'hono';
import type { UserDoc } from '../db.js';
import type { AppEnv, Deps } from '../env.js';
import { unauthorized } from '../errors.js';
import { findSession } from './sessions.js';

/**
 * Looks up the user behind `Authorization: Bearer <token>`, if any.
 * Routes decide for themselves whether a logged-out visitor is allowed.
 */
export function identify({ db }: Deps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set('user', null);
    c.set('session', null);

    const header = c.req.header('Authorization');
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    if (token) {
      const session = await findSession(db, token);
      const user = session ? await db.users.findOne({ _id: session.userId }) : null;
      if (session && user) {
        c.set('session', session);
        c.set('user', user);
      }
    }
    await next();
  };
}

/** The logged-in user, or a 401. */
export function requireUser(c: Context<AppEnv>): UserDoc {
  const user = c.get('user');
  if (!user) throw unauthorized();
  return user;
}
