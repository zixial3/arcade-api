import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import {
  createRng,
  type ClientMessage,
  type RoomView,
  type ServerMessage,
} from '@zixial3/arcade-core';
import type { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp, type App } from '../src/app.js';
import { connect, type Database } from '../src/db.js';
import { ChatService } from '../src/realtime/chat.js';
import { attachRealtime } from '../src/realtime/hub.js';
import { TicketSigner } from '../src/realtime/tickets.js';
import { RoomManager } from '../src/rooms/manager.js';
import { saveResult } from '../src/rooms/results.js';

const GRACE_MS = 400;

let mongo: MongoMemoryServer;
let client: MongoClient;
let db: Database;
let app: App;
let server: Server;
let realtime: ReturnType<typeof attachRealtime>;
let wsUrl: string;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'arcade-realtime-test'));
  const rooms = new RoomManager({
    random: createRng(9),
    graceMs: GRACE_MS,
    onFinished: saveResult(db),
  });
  const tickets = new TicketSigner('test-secret');
  app = createApp({ db, sessionDays: 7, random: createRng(1), rooms, tickets });
  server = serve({ fetch: app.fetch, port: 0 }) as Server;
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  realtime = attachRealtime(server, {
    rooms,
    tickets,
    chat: new ChatService(db),
    heartbeatMs: 60_000,
  });
  wsUrl = `ws://localhost:${(server.address() as AddressInfo).port}/ws`;
}, 180_000);

afterAll(async () => {
  realtime?.close();
  server?.close();
  await client?.close();
  await mongo?.stop();
});

async function http<T>(method: string, path: string, token?: string, body: unknown = undefined) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as T };
}

async function register(username: string) {
  const user = { email: `${username}@example.com`, password: 'correct-horse', username };
  await http('POST', '/api/auth/signup', undefined, user);
  const login = await http<{ token: string; user: { id: string } }>(
    'POST',
    '/api/auth/login',
    undefined,
    {
      email: user.email,
      password: user.password,
    },
  );
  return { token: login.body.token, id: login.body.user.id };
}

/** A test client that records everything the server sends. */
class TestSocket {
  readonly messages: ServerMessage[] = [];
  readonly ws: WebSocket;
  readonly closed: Promise<number>;

  constructor() {
    this.ws = new WebSocket(wsUrl);
    this.ws.on('message', (data) =>
      this.messages.push(JSON.parse(data.toString()) as ServerMessage),
    );
    this.closed = new Promise((resolve) => this.ws.on('close', (code) => resolve(code)));
  }

  static async open(token?: string, roomId?: string) {
    const socket = new TestSocket();
    await new Promise((resolve) => socket.ws.once('open', resolve));
    const { body } = await http<{ ticket: string }>('POST', '/api/socket-tickets', token);
    socket.send({ type: 'auth', payload: { ticket: body.ticket } });
    await socket.next('auth:ok');
    if (roomId) {
      socket.send({ type: 'room:join', payload: { roomId } });
      await socket.next('room:state');
    }
    return socket;
  }

  send(message: ClientMessage | Record<string, unknown>) {
    this.ws.send(JSON.stringify(message));
  }

  /** Waits for a message of `type` (matching `test`) that arrived after `after` messages. */
  async next<T extends ServerMessage['type']>(
    type: T,
    test: (message: Extract<ServerMessage, { type: T }>) => boolean = () => true,
    after = 0,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    for (let waited = 0; waited < 3000; waited += 10) {
      const found = this.messages
        .slice(after)
        .find(
          (m): m is Extract<ServerMessage, { type: T }> =>
            m.type === type && test(m as Extract<ServerMessage, { type: T }>),
        );
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`No ${type} message arrived`);
  }

  /** The latest room state this client has seen. */
  get room(): RoomView {
    const states = this.messages.filter((m) => m.type === 'room:state');
    const last = states.at(-1);
    if (!last || last.type !== 'room:state') throw new Error('No room state yet');
    return last.payload;
  }

  close() {
    this.ws.close();
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Liar's Dice over WebSocket", () => {
  let a: Awaited<ReturnType<typeof register>>;
  let b: typeof a;
  let c: typeof a;
  let d: typeof a;
  let roomId: string;
  const sockets = new Map<string, TestSocket>();
  const socketOf = (id: string) => {
    const socket = sockets.get(id);
    if (!socket) throw new Error(`no socket for ${id}`);
    return socket;
  };

  beforeAll(async () => {
    [a, b, c, d] = await Promise.all(['ana', 'ben', 'cal', 'dee'].map(register));
  });

  it('creates a room over HTTP and lets players join with its code', async () => {
    const created = await http<{ room: { id: string } }>('POST', '/api/rooms', a.token, {});
    expect(created.status).toBe(201);
    roomId = created.body.room.id;
    expect((await http('POST', `/api/rooms/${roomId}/players`, b.token, {})).status).toBe(201);
    expect((await http('POST', `/api/rooms/${roomId}/players`, c.token, {})).status).toBe(201);
    expect((await http('POST', '/api/rooms/zzzzzz/players', d.token, {})).status).toBe(404);
  });

  it('rejects sockets without a valid ticket, and tickets used twice', async () => {
    const socket = new TestSocket();
    await new Promise((resolve) => socket.ws.once('open', resolve));
    socket.send({ type: 'room:join', payload: { roomId } });
    await socket.next('error', (m) => m.payload.code === 'unauthorized');
    socket.send({ type: 'auth', payload: { ticket: 'forged.ticket' } });
    expect(await socket.closed).toBe(4401);

    const { body } = await http<{ ticket: string }>('POST', '/api/socket-tickets', a.token);
    const first = new TestSocket();
    await new Promise((resolve) => first.ws.once('open', resolve));
    first.send({ type: 'auth', payload: { ticket: body.ticket } });
    await first.next('auth:ok');
    const second = new TestSocket();
    await new Promise((resolve) => second.ws.once('open', resolve));
    second.send({ type: 'auth', payload: { ticket: body.ticket } });
    expect(await second.closed).toBe(4401);
    first.close();
  });

  it('needs three connected players to start', async () => {
    sockets.set(a.id, await TestSocket.open(a.token, roomId));
    sockets.set(b.id, await TestSocket.open(b.token, roomId));
    socketOf(a.id).send({ type: 'game:start', payload: { roomId } });
    await socketOf(a.id).next('error', (m) => m.payload.code === 'conflict');

    sockets.set(c.id, await TestSocket.open(c.token, roomId));
    await socketOf(a.id).next(
      'room:state',
      (m) => m.payload.players.filter((p) => p.connected).length === 3,
    );
    socketOf(a.id).send({ type: 'game:start', payload: { roomId } });
    const state = await socketOf(b.id).next('room:state', (m) => m.payload.status === 'playing');
    expect(state.payload.round).toBe(1);
  });

  it('answers 409 to anyone joining after the start', async () => {
    expect((await http('POST', `/api/rooms/${roomId}/players`, d.token, {})).status).toBe(409);
  });

  it('shows each player only their own dice, and spectators none', async () => {
    for (const player of [a, b, c]) {
      const view = socketOf(player.id).room;
      expect(view.you?.id).toBe(player.id);
      expect(view.you?.dice).toHaveLength(5);
      expect(view.players.every((p) => p.diceCount === 5)).toBe(true);
      expect(JSON.stringify(view.players)).not.toContain('"dice"');
    }
    const spectator = await TestSocket.open(undefined, roomId);
    expect(spectator.room.you).toBeNull();
    expect(spectator.room.status).toBe('playing');
    spectator.send({ type: 'game:challenge', payload: { roomId } });
    await spectator.next('error', (m) => m.payload.code === 'unauthorized');
    spectator.close();
  });

  it('validates every move on the server', async () => {
    const turnId = socketOf(a.id).room.turnId ?? '';
    const waiting = [a, b, c].find((p) => p.id !== turnId) ?? a;

    socketOf(waiting.id).send({
      type: 'game:bid',
      payload: { roomId, bid: { quantity: 1, face: 3 } },
    });
    await socketOf(waiting.id).next('error', (m) => m.payload.message === "It's not your turn.");

    socketOf(turnId).send({ type: 'game:bid', payload: { roomId, bid: { quantity: 1, face: 1 } } });
    await socketOf(turnId).next('error', (m) => m.payload.code === 'bad_message');
    socketOf(turnId).send({ type: 'game:won', payload: {} });
    await socketOf(turnId).next('error', (m) => m.payload.code === 'bad_message');

    const before = socketOf(turnId).messages.length;
    socketOf(turnId).send({ type: 'game:bid', payload: { roomId, bid: { quantity: 2, face: 3 } } });
    const after = await socketOf(turnId).next(
      'room:state',
      (m) => m.payload.bids.length === 1,
      before,
    );
    expect(after.payload.turnId).not.toBe(turnId);
  });

  it('reveals every die on a challenge and starts the next round', async () => {
    const challenger = socketOf(a.id).room.turnId ?? '';
    socketOf(challenger).send({ type: 'game:challenge', payload: { roomId } });
    const state = await socketOf(a.id).next('room:state', (m) => m.payload.round === 2);
    expect(state.payload.lastReveal?.challengerId).toBe(challenger);
    expect(Object.keys(state.payload.lastReveal?.dice ?? {})).toHaveLength(3);
    expect(state.payload.totalDice).toBe(14);
  });

  it('marks a closed tab as disconnected, waits, and lets the player rejoin with their dice', async () => {
    const turnId = socketOf(a.id).room.turnId ?? '';
    const watcher = [a, b, c].find((p) => p.id !== turnId) ?? a;
    socketOf(turnId).close();
    const waiting = await socketOf(watcher.id).next(
      'room:state',
      (m) => m.payload.waitingFor?.playerId === turnId,
    );
    expect(waiting.payload.players.find((p) => p.id === turnId)?.connected).toBe(false);

    const token = [a, b, c].find((p) => p.id === turnId)?.token;
    const back = await TestSocket.open(token, roomId);
    sockets.set(turnId, back);
    expect(back.room.you?.dice.length).toBeGreaterThan(0);
    await socketOf(watcher.id).next(
      'room:state',
      (m) => m.payload.waitingFor === null && m.payload.players.every((p) => p.connected),
    );
  });

  it("doesn't deadlock: players who stay away forfeit, and the result is saved", async () => {
    const order = socketOf(a.id).room.players.map((p) => p.id);
    const survivor = order.find((id) => id !== socketOf(a.id).room.turnId) ?? order[0];
    for (const id of order) if (id !== survivor) socketOf(id).close();

    await sleep(GRACE_MS * 3);
    const final = await socketOf(survivor).next(
      'room:state',
      (m) => m.payload.status === 'finished',
    );
    expect(final.payload.winnerId).toBe(survivor);

    await sleep(50);
    const saved = await db.diceGames.findOne({ roomId });
    expect(saved?.winnerId.toHexString()).toBe(survivor);

    const scores = await http<{ scores: { userId: string; liarsDice: number }[] }>(
      'GET',
      '/api/high-scores',
    );
    expect(scores.body.scores.find((s) => s.userId === survivor)?.liarsDice).toBe(1);
    socketOf(survivor).close();
  });
});

describe('chat over WebSocket', () => {
  it('broadcasts messages, keeps history, and lets only logged-in users send', async () => {
    const ana = await http<{ token: string }>('POST', '/api/auth/login', undefined, {
      email: 'ana@example.com',
      password: 'correct-horse',
    });
    const writer = await TestSocket.open(ana.body.token);
    const reader = await TestSocket.open();
    writer.send({ type: 'chat:join', payload: {} });
    reader.send({ type: 'chat:join', payload: {} });
    await reader.next('chat:history');

    writer.send({ type: 'chat:send', payload: { text: '  good game!  ' } });
    const received = await reader.next('chat:message');
    expect(received.payload).toMatchObject({ username: 'ana', text: 'good game!' });

    reader.send({ type: 'chat:send', payload: { text: 'hi' } });
    await reader.next('error', (m) => m.payload.code === 'unauthorized');

    const later = await TestSocket.open();
    later.send({ type: 'chat:join', payload: {} });
    const history = await later.next('chat:history');
    expect(history.payload.messages.at(-1)?.text).toBe('good game!');
    for (const socket of [writer, reader, later]) socket.close();
  });
});
