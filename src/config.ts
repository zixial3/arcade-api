export interface Config {
  mongoUri: string;
  dbName: string;
  port: number;
  sessionDays: number;
}

/** Reads settings from environment variables. Secrets never live in the repository. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mongoUri = env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error('MONGODB_URI is not set. Copy .env.example to .env or set it in your host.');
  }
  return {
    mongoUri,
    dbName: env.DB_NAME || 'arcade',
    port: Number(env.PORT) || 3000,
    sessionDays: Number(env.SESSION_DAYS) || 7,
  };
}
