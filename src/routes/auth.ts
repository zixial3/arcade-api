import { zValidator } from '@hono/zod-validator';
import bcrypt from 'bcrypt';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { Binary, MongoServerError, ObjectId } from 'mongodb';
import { requireUser } from '../auth/identify.js';
import { createSession, deleteSession } from '../auth/sessions.js';
import type { UserDoc } from '../db.js';
import type { AppEnv, Deps } from '../env.js';
import { ApiError, conflict, unauthorized } from '../errors.js';
import { publicUser } from '../users.js';
import { invalidRequest, loginSchema, signupSchema } from '../validation.js';

const BCRYPT_ROUNDS = 12;

/** Compared against when the email is unknown, so a wrong email takes as long as a wrong password. */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

export function authRoutes({ db, sessionDays }: Deps) {
  return new Hono<AppEnv>()
    .post(
      '/signup',
      bodyLimit({
        maxSize: 512 * 1024,
        onError: () => {
          throw new ApiError(413, 'That request is too large.');
        },
      }),
      zValidator('json', signupSchema, invalidRequest),
      async (c) => {
        const { email, password, username, avatar } = c.req.valid('json');
        const user: UserDoc = {
          _id: new ObjectId(),
          email,
          username,
          usernameKey: username.toLowerCase(),
          passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
          createdAt: new Date(),
          ...(avatar && {
            avatar: {
              contentType: avatar.contentType,
              data: new Binary(Buffer.from(avatar.data, 'base64')),
            },
          }),
        };

        try {
          await db.users.insertOne(user);
        } catch (error) {
          // 11000: the unique index on email or username rejected the insert.
          if (error instanceof MongoServerError && error.code === 11000) {
            throw conflict(
              error.keyPattern?.email
                ? 'An account with that email already exists.'
                : 'That username is already taken.',
            );
          }
          throw error;
        }
        return c.json({ user: publicUser(user) }, 201);
      },
    )
    .post('/login', zValidator('json', loginSchema, invalidRequest), async (c) => {
      const { email, password } = c.req.valid('json');
      const user = await db.users.findOne({ email });
      const matches = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !matches) throw unauthorized('Email or password is incorrect.');

      const { token, expiresAt } = await createSession(db, user._id, sessionDays);
      return c.json({ token, expiresAt: expiresAt.toISOString(), user: publicUser(user) }, 200);
    })
    .post('/logout', async (c) => {
      const session = c.get('session');
      if (!session) throw unauthorized('You are not logged in.');
      await deleteSession(db, session._id);
      return c.json({ ok: true }, 200);
    })
    .get('/me', (c) => {
      const user = requireUser(c);
      return c.json({ user: publicUser(user) }, 200);
    });
}
