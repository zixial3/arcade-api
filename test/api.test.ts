import { createRng, type BattleshipBoard } from '@zixial3/arcade-core';
import type { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/app.js';
import { connect, type Database } from '../src/db.js';
import type { ShotResult } from '../src/games/service.js';
import type { GameView, toGameSummary } from '../src/games/view.js';
import { TicketSigner } from '../src/realtime/tickets.js';
import { RoomManager } from '../src/rooms/manager.js';
import type { PublicUser } from '../src/users.js';

let mongo: MongoMemoryServer;
let client: MongoClient;
let db: Database;
let app: App;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client, db } = await connect(mongo.getUri(), 'arcade-test'));
  app = createApp({
    db,
    sessionDays: 7,
    random: createRng(2026),
    rooms: new RoomManager({ random: createRng(1), onFinished: () => {} }),
    tickets: new TicketSigner('test-secret'),
  });
}, 180_000);

afterAll(async () => {
  await client?.close();
  await mongo?.stop();
});

type GameSummary = ReturnType<typeof toGameSummary>;

/** Every field a response in these tests may carry. Each test checks the status first. */
interface Body {
  error: string;
  issues: { field: string; message: string }[];
  user: PublicUser;
  token: string;
  game: GameView;
  open: GameSummary[];
  mine: GameSummary[];
  finished: GameSummary[];
  shot: ShotResult;
  aiShot: ShotResult | null;
}

async function call(
  method: string,
  path: string,
  options: { body?: unknown; token?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await app.request(path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Body };
}

async function register(username: string) {
  const email = `${username}@example.com`;
  const password = 'correct-horse';
  await call('POST', '/api/auth/signup', { body: { email, password, username } });
  const login = await call('POST', '/api/auth/login', { body: { email, password } });
  return login.body.token as string;
}

describe('auth', () => {
  it('signs up, hashes the password, and never returns it', async () => {
    const res = await call('POST', '/api/auth/signup', {
      body: { email: ' Ada@Example.com ', password: 'analytical', username: 'ada' },
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({
      id: expect.any(String),
      email: 'ada@example.com',
      username: 'ada',
      hasAvatar: false,
    });

    const stored = await db.users.findOne({ email: 'ada@example.com' });
    expect(stored?.passwordHash).toMatch(/^\$2b\$12\$/);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('rejects a duplicate email with 409 and bad input with 400', async () => {
    const duplicate = await call('POST', '/api/auth/signup', {
      body: { email: 'ada@example.com', password: 'analytical', username: 'ada2' },
    });
    expect(duplicate.status).toBe(409);

    const invalid = await call('POST', '/api/auth/signup', {
      body: { email: 'not-an-email', password: 'short', username: 'x' },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.issues.map((issue) => issue.field).sort()).toEqual([
      'email',
      'password',
      'username',
    ]);
  });

  it('logs in, reports the user, and logging out invalidates the session', async () => {
    const wrong = await call('POST', '/api/auth/login', {
      body: { email: 'ada@example.com', password: 'nope-nope' },
    });
    expect(wrong.status).toBe(401);

    const login = await call('POST', '/api/auth/login', {
      body: { email: 'ada@example.com', password: 'analytical' },
    });
    expect(login.status).toBe(200);
    const token = login.body.token;

    const me = await call('GET', '/api/auth/me', { token });
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe('ada');

    expect((await call('GET', '/api/auth/me')).status).toBe(401);
    expect((await call('POST', '/api/auth/logout', { token })).status).toBe(200);
    expect((await call('GET', '/api/auth/me', { token })).status).toBe(401);
    expect((await call('POST', '/api/auth/logout', { token })).status).toBe(401);
  });

  it('stores an avatar and serves it back', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    const res = await call('POST', '/api/auth/signup', {
      body: {
        email: 'pic@example.com',
        password: 'pictures!',
        username: 'pic',
        avatar: { contentType: 'image/png', data: png },
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.user.hasAvatar).toBe(true);

    const avatar = await app.request(`/api/users/${res.body.user.id}/avatar`);
    expect(avatar.status).toBe(200);
    expect(avatar.headers.get('content-type')).toBe('image/png');
  });
});

describe('games', () => {
  let alice: string;
  let bob: string;
  let carol: string;
  let gameId: string;

  beforeAll(async () => {
    alice = await register('alice');
    bob = await register('bob');
    carol = await register('carol');
  });

  it('needs a login to create a game, and places both fleets', async () => {
    expect((await call('POST', '/api/games', { body: {} })).status).toBe(401);

    const res = await call('POST', '/api/games', { body: {}, token: alice });
    expect(res.status).toBe(201);
    gameId = res.body.game.id;
    expect(res.body.game.status).toBe('waiting');
    expect(res.body.game.boards[0]?.ships).toHaveLength(5);
  });

  it('lists the waiting game for other players', async () => {
    const forBob = await call('GET', '/api/games', { token: bob });
    expect(forBob.status).toBe(200);
    expect(forBob.body.open.map((game) => game.id)).toContain(gameId);

    const forAlice = await call('GET', '/api/games', { token: alice });
    expect(forAlice.body.mine.map((game) => game.id)).toContain(gameId);
    expect(forAlice.body.open.map((game) => game.id)).not.toContain(gameId);
  });

  it('validates ids and reports missing games', async () => {
    expect((await call('GET', '/api/games/not-an-id', { token: alice })).status).toBe(400);
    expect(
      (await call('GET', '/api/games/0123456789abcdef01234567', { token: alice })).status,
    ).toBe(404);
  });

  it('lets a second player join exactly once', async () => {
    expect(
      (await call('POST', `/api/games/${gameId}/players`, { body: {}, token: alice })).status,
    ).toBe(409);

    const join = await call('POST', `/api/games/${gameId}/players`, { body: {}, token: bob });
    expect(join.status).toBe(201);
    expect(join.body.game.status).toBe('active');

    expect(
      (await call('POST', `/api/games/${gameId}/players`, { body: {}, token: carol })).status,
    ).toBe(409);
  });

  it('hides the game in progress from everyone but the players', async () => {
    expect((await call('GET', `/api/games/${gameId}`)).status).toBe(401);
    expect((await call('GET', `/api/games/${gameId}`, { token: carol })).status).toBe(403);
  });

  it('never sends the opponent ship positions', async () => {
    const res = await call('GET', `/api/games/${gameId}`, { token: alice });
    expect(res.status).toBe(200);
    const [own, opponent] = res.body.game.boards as BattleshipBoard[];
    expect(own.ships.every((ship) => ship.cells.length === ship.size)).toBe(true);
    expect(opponent.ships.every((ship) => ship.cells.length === 0)).toBe(true);
  });

  it('checks turns, coordinates, and repeats', async () => {
    const game = await db.games.findOne({});
    const turnToken = game?.turn === 0 ? alice : bob;
    const waitingToken = game?.turn === 0 ? bob : alice;
    const shots = `/api/games/${gameId}/shots`;

    expect((await call('POST', shots, { body: { x: 0, y: 0 }, token: carol })).status).toBe(403);
    expect((await call('POST', shots, { body: { x: 0, y: 0 }, token: waitingToken })).status).toBe(
      409,
    );
    expect((await call('POST', shots, { body: { x: 10, y: 0 }, token: turnToken })).status).toBe(
      400,
    );
    expect((await call('POST', shots, { body: { x: 'a', y: 0 }, token: turnToken })).status).toBe(
      400,
    );

    const first = await call('POST', shots, { body: { x: 0, y: 0 }, token: turnToken });
    expect(first.status).toBe(201);
    expect(first.body.shot).toMatchObject({ x: 0, y: 0, square: 'A1' });

    // The other player fires at their own target board, then A1 again is a repeat.
    await call('POST', shots, { body: { x: 9, y: 9 }, token: waitingToken });
    expect((await call('POST', shots, { body: { x: 0, y: 0 }, token: turnToken })).status).toBe(
      409,
    );
  });

  it('plays to the end, then shows the finished game to anyone', async () => {
    const shots = `/api/games/${gameId}/shots`;
    const start = await db.games.findOne({});
    if (!start) throw new Error('no game');
    // Alice sinks Bob's fleet; Bob only fires at squares where Alice has no ships.
    const targets = start.boards[1].ships
      .flatMap((ship) => ship.cells)
      .filter((cell) => !start.boards[1].shots.some((s) => s.x === cell.x && s.y === cell.y));
    const misses: { x: number; y: number }[] = [];
    for (let y = 0; y < 10; y++)
      for (let x = 0; x < 10; x++)
        if (
          !start.boards[0].ships.some((ship) => ship.cells.some((c) => c.x === x && c.y === y)) &&
          !start.boards[0].shots.some((s) => s.x === x && s.y === y)
        )
          misses.push({ x, y });

    let last: Awaited<ReturnType<typeof call>> | undefined;
    for (let guard = 0; guard < 200; guard++) {
      const game = await db.games.findOne({});
      if (game?.status === 'finished') break;
      const aliceTurn = game?.turn === 0;
      last = await call('POST', shots, {
        body: aliceTurn ? targets.shift() : misses.shift(),
        token: aliceTurn ? alice : bob,
      });
      expect(last.status).toBe(201);
    }

    if (!last) throw new Error('no shots were fired');
    expect(last.body.game.status).toBe('finished');
    expect(last.body.game.winner).toBe(0);

    const anonymous = await call('GET', `/api/games/${gameId}`);
    expect(anonymous.status).toBe(200);
    expect(anonymous.body.game.boards[1]?.ships[0].cells.length).toBeGreaterThan(0);

    expect((await call('POST', shots, { body: misses[0], token: bob })).status).toBe(409);
  });

  it('lets the creator challenge the AI, which answers every shot', async () => {
    const created = await call('POST', '/api/games', { body: {}, token: carol });
    const id = created.body.game.id;

    expect(
      (await call('POST', `/api/games/${id}/players`, { body: { type: 'ai' }, token: bob })).status,
    ).toBe(403);

    const join = await call('POST', `/api/games/${id}/players`, {
      body: { type: 'ai' },
      token: carol,
    });
    expect(join.status).toBe(201);
    expect(join.body.game.players[1]).toMatchObject({ isAi: true, userId: null });
    expect(join.body.game.turn).toBe(0);

    const shot = await call('POST', `/api/games/${id}/shots`, {
      body: { x: 4, y: 4 },
      token: carol,
    });
    expect(shot.status).toBe(201);
    expect(shot.body.aiShot).toMatchObject({ square: expect.any(String) });
    expect(shot.body.game.turn).toBe(0);
    expect(shot.body.game.boards[0]?.shots).toHaveLength(join.body.aiShot ? 2 : 1);
  });

  it('answers unknown routes with JSON 404', async () => {
    const res = await call('GET', '/api/nothing-here');
    expect(res.status).toBe(404);
    expect(res.body.error).toBeTruthy();
  });
});
