import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { TICKET_TTL_SECONDS, type SocketRole } from '@zixial3/arcade-core';

/** Who a socket belongs to, as carried in its ticket. */
export interface TicketClaims {
  role: SocketRole;
  /** User id; null for a logged-out spectator. */
  sub: string | null;
  username: string | null;
  hasAvatar: boolean;
  /** Expiry, in seconds since the epoch. */
  exp: number;
  /** Random value so each ticket can be used only once. */
  nonce: string;
}

const encode = (value: string) => Buffer.from(value).toString('base64url');

/**
 * Issues and checks socket tickets: `base64url(claims).hmac`. A ticket expires
 * within seconds and is accepted only once, so a leaked one is nearly useless.
 */
export class TicketSigner {
  readonly #secret: string;
  readonly #used = new Map<string, number>();

  constructor(secret: string) {
    this.#secret = secret;
  }

  #sign(body: string) {
    return createHmac('sha256', this.#secret).update(body).digest('base64url');
  }

  issue(claims: Omit<TicketClaims, 'exp' | 'nonce'>, now = Date.now()): string {
    const full: TicketClaims = {
      ...claims,
      exp: Math.floor(now / 1000) + TICKET_TTL_SECONDS,
      nonce: randomBytes(12).toString('base64url'),
    };
    const body = encode(JSON.stringify(full));
    return `${body}.${this.#sign(body)}`;
  }

  /** The claims of a valid, unexpired, unused ticket; otherwise null. */
  verify(ticket: string, now = Date.now()): TicketClaims | null {
    const [body, signature] = ticket.split('.');
    if (!body || !signature) return null;

    const expected = Buffer.from(this.#sign(body));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

    let claims: TicketClaims;
    try {
      claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as TicketClaims;
    } catch {
      return null;
    }
    const seconds = Math.floor(now / 1000);
    if (claims.exp < seconds || this.#used.has(claims.nonce)) return null;

    this.#used.set(claims.nonce, claims.exp);
    for (const [nonce, exp] of this.#used) if (exp < seconds) this.#used.delete(nonce);
    return claims;
  }
}
