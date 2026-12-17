import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { requireUser } from '../auth/identify.js';
import type { UserDoc } from '../db.js';
import type { AppEnv, Deps } from '../env.js';
import { ApiError } from '../errors.js';
import { RoomError, type Member } from '../rooms/manager.js';
import { invalidRequest } from '../validation.js';

const codeParam = z.object({ id: z.string().regex(/^[a-z0-9]{6}$/, 'Not a valid room code.') });
const emptyBody = z.strictObject({});

const STATUS: Record<RoomError['code'], ContentfulStatusCode> = {
  bad_message: 400,
  unauthorized: 403,
  not_found: 404,
  conflict: 409,
  rule: 409,
};

/** Runs a room action, turning a refusal into the matching HTTP error. */
function attempt<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof RoomError) throw new ApiError(STATUS[error.code], error.message);
    throw error;
  }
}

const asMember = (user: UserDoc): Member => ({
  id: user._id.toHexString(),
  username: user.username,
  hasAvatar: Boolean(user.avatar),
});

/** Liar's Dice rooms over HTTP: list, create, look up, join. Playing happens over the socket. */
export function roomRoutes({ rooms }: Deps) {
  return (
    new Hono<AppEnv>()
      .get('/', (c) => c.json({ rooms: rooms.openRooms().map((room) => rooms.summary(room)) }, 200))

      .post('/', zValidator('json', emptyBody, invalidRequest), (c) => {
        const room = rooms.create(asMember(requireUser(c)));
        return c.json({ room: rooms.summary(room) }, 201);
      })

      .get('/:id', zValidator('param', codeParam, invalidRequest), (c) => {
        const room = attempt(() => rooms.get(c.req.valid('param').id));
        return c.json({ room: rooms.summary(room) }, 200);
      })

      // 409 once the game has started (or the room is full); joining twice is harmless.
      .post(
        '/:id/players',
        zValidator('param', codeParam, invalidRequest),
        zValidator('json', emptyBody, invalidRequest),
        (c) => {
          const user = requireUser(c);
          const room = attempt(() => rooms.join(c.req.valid('param').id, asMember(user)));
          return c.json({ room: rooms.summary(room) }, 201);
        },
      )
  );
}
