import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { ObjectId } from 'mongodb';
import type { AppEnv, Deps } from '../env.js';
import { notFound } from '../errors.js';
import { idParamSchema, invalidRequest } from '../validation.js';

export function userRoutes({ db }: Deps) {
  return new Hono<AppEnv>().get(
    '/:id/avatar',
    zValidator('param', idParamSchema, invalidRequest),
    async (c) => {
      const { id } = c.req.valid('param');
      const user = await db.users.findOne({ _id: new ObjectId(id) }, { projection: { avatar: 1 } });
      if (!user?.avatar) throw notFound('This user has no avatar.');

      return c.body(user.avatar.data.buffer as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': user.avatar.contentType,
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
    },
  );
}
