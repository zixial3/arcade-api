import { randomBytes } from 'node:crypto';

export interface Config {
  mongoUri: string;
  dbName: string;
  port: number;
  sessionDays: number;
  /** Signs the short-lived tickets that let a browser open a socket. */
  ticketSecret: string;
}

/** Reads settings from environment variables. Secrets never live in the repository. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mongoUri = env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error('MONGODB_URI is not set. Copy .env.example to .env or set it in your host.');
  }
  let ticketSecret = env.TICKET_SECRET;
  if (!ticketSecret) {
    if (env.NODE_ENV === 'production') throw new Error('TICKET_SECRET is not set.');
    ticketSecret = randomBytes(32).toString('hex');
    console.warn('TICKET_SECRET is not set; using a random one for this run.');
  }
  return {
    mongoUri,
    ticketSecret,
    dbName: env.DB_NAME || 'arcade',
    port: Number(env.PORT) || 3000,
    sessionDays: Number(env.SESSION_DAYS) || 7,
  };
}
