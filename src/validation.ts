import { BOARD_SIZE } from '@zixial3/arcade-core';
import type { Context } from 'hono';
import { z } from 'zod';

interface ValidationIssues {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}

/** Answers 400 with every problem when a request body, param or query fails its schema. */
export function invalidRequest(
  result: { success: true } | { success: false; error: ValidationIssues },
  c: Context,
) {
  if (!result.success) {
    return c.json(
      {
        error: 'Invalid request.',
        issues: result.error.issues.map((issue) => ({
          field: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      },
      400,
    );
  }
}

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address.').max(254));

/** bcrypt only looks at the first 72 bytes of a password. */
const password = z
  .string()
  .min(8, 'Use at least 8 characters.')
  .max(72, 'Use at most 72 characters.');

export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const MAX_AVATAR_BYTES = 200 * 1024;

export const signupSchema = z.strictObject({
  email,
  password,
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{3,20}$/, 'Use 3–20 letters, numbers, _ or -.'),
  avatar: z
    .strictObject({
      contentType: z.enum(AVATAR_TYPES),
      // base64 grows data by a third.
      data: z
        .base64()
        .max(Math.ceil((MAX_AVATAR_BYTES * 4) / 3) + 4, 'Images must be 200 KB or smaller.'),
    })
    .optional(),
});

export const loginSchema = z.strictObject({
  email,
  password: z.string().min(1, 'Enter your password.').max(72),
});

export const idParamSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'Not a valid id.'),
});

export const createGameSchema = z.strictObject({});

export const joinGameSchema = z.strictObject({
  /** `ai` lets the creator of a waiting game play the computer instead. */
  type: z.enum(['human', 'ai']).default('human'),
});

const coordinate = z
  .number()
  .int('Use a whole number.')
  .min(0)
  .max(BOARD_SIZE - 1);

export const shotSchema = z.strictObject({ x: coordinate, y: coordinate });
