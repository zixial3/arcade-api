import { TICKET_TTL_SECONDS } from '@zixial3/arcade-core';
import { Hono } from 'hono';
import type { AppEnv, Deps } from '../env.js';

/**
 * Socket tickets. The SvelteKit server asks for one on the browser's behalf
 * (with the user's session), and the browser sends it as its first socket
 * message. Logged-out visitors get a spectator ticket: they can watch any
 * room, see no hidden dice, and can't play or chat.
 */
export function ticketRoutes({ tickets }: Deps) {
  return new Hono<AppEnv>().post('/', (c) => {
    const user = c.get('user');
    const ticket = user
      ? tickets.issue({
          role: 'player',
          sub: user._id.toHexString(),
          username: user.username,
          hasAvatar: Boolean(user.avatar),
        })
      : tickets.issue({ role: 'spectator', sub: null, username: null, hasAvatar: false });
    return c.json({ ticket, expiresIn: TICKET_TTL_SECONDS }, 201);
  });
}
