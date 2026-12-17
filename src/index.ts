import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { connect } from './db.js';
import { ChatService } from './realtime/chat.js';
import { attachRealtime } from './realtime/hub.js';
import { TicketSigner } from './realtime/tickets.js';
import { RoomManager } from './rooms/manager.js';
import { saveResult } from './rooms/results.js';

const config = loadConfig();
const { client, db } = await connect(config.mongoUri, config.dbName);

const rooms = new RoomManager({ random: Math.random, onFinished: saveResult(db) });
const tickets = new TicketSigner(config.ticketSecret);
const app = createApp({ db, sessionDays: config.sessionDays, random: Math.random, rooms, tickets });

const server = serve({ fetch: app.fetch, port: config.port }, ({ port }) => {
  console.log(`arcade-api listening on http://localhost:${port} (WebSocket at /ws)`);
}) as Server;
const realtime = attachRealtime(server, { rooms, tickets, chat: new ChatService(db) });

function shutDown() {
  realtime.close();
  server.close();
  void client.close().then(() => process.exit(0));
}
process.on('SIGINT', shutDown);
process.on('SIGTERM', shutDown);
