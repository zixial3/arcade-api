import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { logger } from 'hono/logger';
import { identify } from './auth/identify.js';
import type { AppEnv, Deps } from './env.js';
import { ApiError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { gameRoutes } from './routes/games.js';
import { roomRoutes } from './routes/rooms.js';
import { scoreRoutes } from './routes/scores.js';
import { ticketRoutes } from './routes/tickets.js';
import { userRoutes } from './routes/users.js';

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  if (process.env.NODE_ENV !== 'test') app.use(logger());
  app.use('/api/*', identify(deps));

  // Health check for Render.
  app.get('/', (c) => c.json({ name: 'arcade-api', status: 'ok' }, 200));

  app.route('/api/auth', authRoutes(deps));
  app.route('/api/games', gameRoutes(deps));
  app.route('/api/rooms', roomRoutes(deps));
  app.route('/api/socket-tickets', ticketRoutes(deps));
  app.route('/api/high-scores', scoreRoutes(deps));
  app.route('/api/users', userRoutes(deps));

  app.notFound((c) => c.json({ error: `No route for ${c.req.method} ${c.req.path}.` }, 404));

  // Every error becomes JSON; anything unexpected is logged and hidden behind a 500.
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message }, error.status);
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    console.error(error);
    return c.json({ error: 'Something went wrong on our side.' }, 500);
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
