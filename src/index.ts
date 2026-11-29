import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { connect } from './db.js';

const config = loadConfig();
const { client, db } = await connect(config.mongoUri, config.dbName);
const app = createApp({ db, sessionDays: config.sessionDays, random: Math.random });

const server = serve({ fetch: app.fetch, port: config.port }, ({ port }) => {
  console.log(`arcade-api listening on http://localhost:${port}`);
});

function shutDown() {
  server.close();
  void client.close().then(() => process.exit(0));
}
process.on('SIGINT', shutDown);
process.on('SIGTERM', shutDown);
