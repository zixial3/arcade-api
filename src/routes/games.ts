import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { requireUser } from '../auth/identify.js';
import type { AppEnv, Deps } from '../env.js';
import {
  assertCanView,
  createGame,
  findGame,
  fireShot,
  joinGame,
  listGames,
} from '../games/service.js';
import { toGameView } from '../games/view.js';
import {
  createGameSchema,
  idParamSchema,
  invalidRequest,
  joinGameSchema,
  shotSchema,
} from '../validation.js';

export function gameRoutes({ db, random }: Deps) {
  return (
    new Hono<AppEnv>()
      // Games waiting for a second player, the viewer's games, and recent results.
      .get('/', async (c) => {
        return c.json(await listGames(db, c.get('user')), 200);
      })

      .post('/', zValidator('json', createGameSchema, invalidRequest), async (c) => {
        const user = requireUser(c);
        const game = await createGame(db, user, random);
        return c.json({ game: toGameView(game, user._id) }, 201);
      })

      .get('/:id', zValidator('param', idParamSchema, invalidRequest), async (c) => {
        const user = c.get('user');
        const game = await findGame(db, c.req.valid('param').id);
        assertCanView(game, user);
        return c.json({ game: toGameView(game, user?._id) }, 200);
      })

      .post(
        '/:id/players',
        zValidator('param', idParamSchema, invalidRequest),
        zValidator('json', joinGameSchema, invalidRequest),
        async (c) => {
          const user = requireUser(c);
          const { type } = c.req.valid('json');
          const { game, aiShot } = await joinGame(db, c.req.valid('param').id, user, type, random);
          return c.json({ game: toGameView(game, user._id), aiShot }, 201);
        },
      )

      .post(
        '/:id/shots',
        zValidator('param', idParamSchema, invalidRequest),
        zValidator('json', shotSchema, invalidRequest),
        async (c) => {
          const user = requireUser(c);
          const { x, y } = c.req.valid('json');
          const result = await fireShot(db, c.req.valid('param').id, user, x, y, random);
          return c.json(
            { shot: result.shot, aiShot: result.aiShot, game: toGameView(result.game, user._id) },
            201,
          );
        },
      )
  );
}
