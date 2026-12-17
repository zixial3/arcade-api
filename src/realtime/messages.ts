import { CHAT_MAX_LENGTH, type ClientMessage } from '@zixial3/arcade-core';
import { z } from 'zod';

const roomId = z.string().regex(/^[a-z0-9]{6}$/, 'Not a valid room code.');

/**
 * Every message a browser may send. Typed as `ClientMessage` from the shared
 * package, so if the protocol changes and this schema doesn't, tsc fails.
 */
export const clientMessageSchema: z.ZodType<ClientMessage> = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('auth'),
    payload: z.strictObject({ ticket: z.string().min(1).max(2048) }),
  }),
  z.strictObject({ type: z.literal('room:join'), payload: z.strictObject({ roomId }) }),
  z.strictObject({ type: z.literal('room:leave'), payload: z.strictObject({ roomId }) }),
  z.strictObject({ type: z.literal('game:start'), payload: z.strictObject({ roomId }) }),
  z.strictObject({
    type: z.literal('game:bid'),
    payload: z.strictObject({
      roomId,
      bid: z.strictObject({
        quantity: z.number().int().min(1).max(30),
        face: z.number().int().min(2).max(6),
      }),
    }),
  }),
  z.strictObject({ type: z.literal('game:challenge'), payload: z.strictObject({ roomId }) }),
  z.strictObject({ type: z.literal('chat:join'), payload: z.strictObject({}) }),
  z.strictObject({
    type: z.literal('chat:send'),
    payload: z.strictObject({ text: z.string().trim().min(1).max(CHAT_MAX_LENGTH) }),
  }),
]);

/** Parses raw socket data into a valid message, or says what was wrong. */
export function parseClientMessage(
  raw: string,
): { ok: true; message: ClientMessage } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Messages must be JSON.' };
  }
  const result = clientMessageSchema.safeParse(data);
  if (!result.success) {
    return { ok: false, error: result.error.issues.map((issue) => issue.message).join(' ') };
  }
  return { ok: true, message: result.data };
}
