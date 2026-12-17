import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { ServerMessage } from '@zixial3/arcade-core';
import { WebSocket, WebSocketServer } from 'ws';
import { RoomError, type Room, type RoomManager } from '../rooms/manager.js';
import type { ChatService } from './chat.js';
import { parseClientMessage } from './messages.js';
import type { TicketClaims, TicketSigner } from './tickets.js';

interface Connection {
  ws: WebSocket;
  /** Set by the first message, `auth`. Nothing else is accepted before it. */
  claims: TicketClaims | null;
  rooms: Set<string>;
  /** Rooms where this socket counts toward its user being "online". */
  present: Set<string>;
  inChat: boolean;
  /** Cleared on each heartbeat and set again by the pong. */
  alive: boolean;
}

interface HubOptions {
  rooms: RoomManager;
  tickets: TicketSigner;
  chat: ChatService;
  /** How often to ping; a socket that misses one ping is dropped. */
  heartbeatMs?: number;
}

const AUTH_TIMEOUT_MS = 10_000;
/** Close codes in the 4000s are ours: 4401 means the ticket was refused. */
const CLOSE_UNAUTHORIZED = 4401;

/**
 * The real-time side of the API: browsers connect to `/ws`, authenticate with
 * a ticket, then join rooms (and the chat). The server is the only source of
 * truth; clients send intentions and receive the resulting state.
 */
export function attachRealtime(
  server: Server,
  { rooms, tickets, chat, heartbeatMs = 15_000 }: HubOptions,
) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
  const connections = new Set<Connection>();

  const send = (conn: Connection, message: ServerMessage) => {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(message));
  };
  const sendError = (conn: Connection, error: RoomError) =>
    send(conn, { type: 'error', payload: { code: error.code, message: error.message } });

  /** Every viewer gets their own copy, with only what they may see. */
  const broadcastRoom = (room: Room) => {
    for (const conn of connections) {
      if (conn.rooms.has(room.id)) {
        send(conn, { type: 'room:state', payload: rooms.viewFor(room, conn.claims?.sub ?? null) });
      }
    }
  };
  rooms.onChange = broadcastRoom;

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
  });

  wss.on('connection', (ws: WebSocket) => {
    const conn: Connection = {
      ws,
      claims: null,
      rooms: new Set(),
      present: new Set(),
      inChat: false,
      alive: true,
    };
    connections.add(conn);

    const authTimer = setTimeout(() => {
      if (!conn.claims) ws.close(CLOSE_UNAUTHORIZED, 'Authenticate first');
    }, AUTH_TIMEOUT_MS);

    ws.on('pong', () => {
      conn.alive = true;
    });

    ws.on('message', (data) => {
      void handle(conn, data.toString()).catch((error: unknown) => {
        if (error instanceof RoomError) sendError(conn, error);
        else {
          console.error(error);
          sendError(conn, new RoomError('bad_message', 'Something went wrong on our side.'));
        }
      });
    });

    // Fires right away when a tab closes; the heartbeat catches connections that just vanish.
    ws.on('close', () => {
      clearTimeout(authTimer);
      connections.delete(conn);
      const userId = conn.claims?.sub;
      if (userId) for (const roomId of conn.present) rooms.setPresence(roomId, userId, -1);
      if (userId) for (const roomId of conn.rooms) rooms.setPresence(roomId, userId, -1);
    });
  });

  async function handle(conn: Connection, raw: string) {
    const parsed = parseClientMessage(raw);
    if (!parsed.ok) throw new RoomError('bad_message', parsed.error);
    const message = parsed.message;

    if (message.type === 'auth') {
      const claims = tickets.verify(message.payload.ticket);
      if (!claims) {
        sendError(conn, new RoomError('unauthorized', 'That ticket is invalid or expired.'));
        conn.ws.close(CLOSE_UNAUTHORIZED, 'Bad ticket');
        return;
      }
      conn.claims = claims;
      send(conn, {
        type: 'auth:ok',
        payload: { role: claims.role, userId: claims.sub, username: claims.username },
      });
      return;
    }

    const claims = conn.claims;
    if (!claims) throw new RoomError('unauthorized', 'Send your ticket first.');
    const userId = claims.role === 'player' ? claims.sub : null;
    const requirePlayer = () => {
      if (!userId) throw new RoomError('unauthorized', 'Log in to play.');
      return userId;
    };

    switch (message.type) {
      case 'room:join': {
        // Also sent again after joining a room over HTTP, to count this socket as present.
        const room = rooms.get(message.payload.roomId);
        conn.rooms.add(room.id);
        if (userId && rooms.isMember(room, userId) && !conn.present.has(room.id)) {
          conn.present.add(room.id);
          rooms.setPresence(room.id, userId, 1);
        } else {
          send(conn, { type: 'room:state', payload: rooms.viewFor(room, userId) });
        }
        return;
      }
      case 'room:leave': {
        const id = requirePlayer();
        rooms.leave(message.payload.roomId, id);
        return;
      }
      case 'game:start':
        rooms.start(message.payload.roomId, requirePlayer());
        return;
      case 'game:bid':
        rooms.bid(message.payload.roomId, requirePlayer(), message.payload.bid);
        return;
      case 'game:challenge':
        rooms.challenge(message.payload.roomId, requirePlayer());
        return;
      case 'chat:join':
        conn.inChat = true;
        send(conn, { type: 'chat:history', payload: { messages: await chat.history() } });
        return;
      case 'chat:send': {
        const id = requirePlayer();
        const saved = await chat.add(
          { id, username: claims.username ?? 'player', hasAvatar: claims.hasAvatar },
          message.payload.text,
        );
        for (const other of connections)
          if (other.inChat) send(other, { type: 'chat:message', payload: saved });
        return;
      }
    }
  }

  const heartbeat = setInterval(() => {
    for (const conn of connections) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      conn.ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  return {
    close() {
      clearInterval(heartbeat);
      for (const conn of connections) conn.ws.terminate();
      wss.close();
    },
  };
}
