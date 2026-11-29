import {
  createRandomBoard,
  isGameComplete,
  isSunk,
  isValidShot,
  shipAt,
  squareName,
  updateBoard,
  type BattleshipBoard,
  type Rng,
} from '@zixial3/arcade-core';
import { ObjectId } from 'mongodb';
import type { Database, GameDoc, PlayerDoc, Seat, UserDoc } from '../db.js';
import { conflict, forbidden, notFound, unauthorized } from '../errors.js';
import { chooseAiShot } from './ai.js';
import { otherSeat, seatOf, toGameSummary } from './view.js';

export const AI_NAME = 'computer';

const asPlayer = (user: UserDoc): PlayerDoc => ({
  userId: user._id,
  username: user.username,
  isAi: false,
  hasAvatar: Boolean(user.avatar),
});

export async function findGame(db: Database, id: string): Promise<GameDoc> {
  const game = await db.games.findOne({ _id: new ObjectId(id) });
  if (!game) throw notFound('That game does not exist.');
  return game;
}

/**
 * Who may look at a game: anyone once it's finished; until then only
 * logged-in users, and only players once it has started.
 */
export function assertCanView(game: GameDoc, user: UserDoc | null) {
  if (game.status === 'finished') return;
  if (!user) throw unauthorized('Log in to see a game that is still being played.');
  if (game.status === 'active' && seatOf(game, user._id) === null) {
    throw forbidden('Only the two players can see a game in progress.');
  }
}

/** Open games to join, the viewer's own games, and recent results anyone can view. */
export async function listGames(db: Database, user: UserDoc | null) {
  const withoutBoards = { projection: { boards: 0 } } as const;
  const [open, mine, finished] = await Promise.all([
    db.games
      .find(
        { status: 'waiting', ...(user && { 'players.userId': { $ne: user._id } }) },
        withoutBoards,
      )
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray(),
    user
      ? db.games
          .find({ 'players.userId': user._id }, withoutBoards)
          .sort({ updatedAt: -1 })
          .limit(100)
          .toArray()
      : Promise.resolve([]),
    db.games
      .find({ status: 'finished' }, withoutBoards)
      .sort({ updatedAt: -1 })
      .limit(10)
      .toArray(),
  ]);
  return {
    open: open.map((game) => toGameSummary(game, user?._id)),
    mine: mine.map((game) => toGameSummary(game, user?._id)),
    finished: finished.map((game) => toGameSummary(game, user?._id)),
  };
}

/** A new game waiting for a second player. Both fleets are placed now, on the server. */
export async function createGame(db: Database, user: UserDoc, random: Rng): Promise<GameDoc> {
  const now = new Date();
  const game: GameDoc = {
    _id: new ObjectId(),
    status: 'waiting',
    players: [asPlayer(user)],
    boards: [createRandomBoard(random), createRandomBoard(random)],
    turn: null,
    winner: null,
    version: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.games.insertOne(game);
  return game;
}

export interface ShotResult {
  x: number;
  y: number;
  square: string;
  hit: boolean;
  /** Name of the ship this shot sank, if any. */
  sunk: string | null;
}

/** Fires at `target`, returning the new board and what happened. */
function fire(board: BattleshipBoard, x: number, y: number) {
  const next = updateBoard(board, x, y);
  const ship = shipAt(next, x, y);
  const result: ShotResult = {
    x,
    y,
    square: squareName(x, y),
    hit: ship !== undefined,
    sunk: ship && isSunk(next, ship) ? ship.name : null,
  };
  return { board: next, result };
}

interface TurnState {
  boards: BattleshipBoard[];
  status: GameDoc['status'];
  turn: Seat | null;
  winner: Seat | null;
}

/** Lets the AI in `aiSeat` take its turn, if it is the AI's turn. */
function playAiTurn(state: TurnState, aiSeat: Seat, random: Rng): ShotResult | null {
  if (state.status !== 'active' || state.turn !== aiSeat) return null;
  const humanSeat = otherSeat(aiSeat);
  const { x, y } = chooseAiShot(state.boards[humanSeat], random);
  const { board, result } = fire(state.boards[humanSeat], x, y);
  state.boards[humanSeat] = board;
  if (isGameComplete(board)) {
    state.status = 'finished';
    state.winner = aiSeat;
    state.turn = null;
  } else {
    state.turn = humanSeat;
  }
  return result;
}

/** Saves a change only if nobody else changed the game since we read it. */
async function saveTurn(db: Database, game: GameDoc, changes: Partial<GameDoc>) {
  const updated = await db.games.findOneAndUpdate(
    { _id: game._id, version: game.version },
    { $set: { ...changes, updatedAt: new Date() }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  );
  if (!updated) throw conflict('The game changed while you were playing. Reload and try again.');
  return updated;
}

/** Adds a second player, a human or (for the creator) the AI, and starts the game. */
export async function joinGame(
  db: Database,
  id: string,
  user: UserDoc,
  type: 'human' | 'ai',
  random: Rng,
) {
  const game = await findGame(db, id);
  const seat = seatOf(game, user._id);

  if (type === 'ai' && seat !== 0) {
    throw forbidden('Only the player who created this game can challenge the AI.');
  }
  if (type === 'human' && seat !== null) throw conflict('You are already playing in this game.');
  if (game.status !== 'waiting') throw conflict('This game already has two players.');

  const second: PlayerDoc =
    type === 'ai'
      ? { userId: null, username: AI_NAME, isAi: true, hasAvatar: false }
      : asPlayer(user);

  const state: TurnState = {
    boards: [...game.boards],
    status: 'active',
    turn: random() < 0.5 ? 0 : 1,
    winner: null,
  };
  const aiShot = second.isAi ? playAiTurn(state, 1, random) : null;

  const updated = await saveTurn(db, game, { players: [game.players[0], second], ...state });
  return { game: updated, aiShot };
}

/** Fires the user's shot at (x, y). Against the AI, the AI answers in the same request. */
export async function fireShot(
  db: Database,
  id: string,
  user: UserDoc,
  x: number,
  y: number,
  random: Rng,
) {
  const game = await findGame(db, id);
  const seat = seatOf(game, user._id);

  if (seat === null) throw forbidden('Only the two players can fire in this game.');
  if (game.status === 'waiting') throw conflict('Wait for a second player to join.');
  if (game.status === 'finished') throw conflict('This game is already over.');
  if (game.turn !== seat) throw conflict("It's not your turn.");

  const target = otherSeat(seat);
  if (!isValidShot(game.boards[target], x, y)) {
    throw conflict(`${squareName(x, y)} has already been fired at.`);
  }

  const state: TurnState = {
    boards: [...game.boards],
    status: 'active',
    turn: target,
    winner: null,
  };
  const { board, result: shot } = fire(state.boards[target], x, y);
  state.boards[target] = board;
  if (isGameComplete(board)) {
    state.status = 'finished';
    state.winner = seat;
    state.turn = null;
  }

  const aiShot = game.players[target].isAi ? playAiTurn(state, target, random) : null;
  const updated = await saveTurn(db, game, state);
  return { game: updated, shot, aiShot };
}
