import { concealBoard, type BattleshipBoard } from '@zixial3/arcade-core';
import type { ObjectId } from 'mongodb';
import type { GameDoc, PlayerDoc, Seat } from '../db.js';

export function seatOf(game: Pick<GameDoc, 'players'>, userId: ObjectId | undefined): Seat | null {
  if (!userId) return null;
  const index = game.players.findIndex((player) => player.userId?.equals(userId));
  return index === 0 || index === 1 ? index : null;
}

export const otherSeat = (seat: Seat): Seat => (seat === 0 ? 1 : 0);

function playerView(player: PlayerDoc) {
  return {
    userId: player.userId?.toHexString() ?? null,
    username: player.username,
    isAi: player.isAi,
    hasAvatar: player.hasAvatar,
  };
}

/** A game as it appears in a list: no boards at all. */
export function toGameSummary(game: Omit<GameDoc, 'boards'>, viewerId?: ObjectId) {
  const seat = seatOf(game, viewerId);
  return {
    id: game._id.toHexString(),
    status: game.status,
    players: game.players.map(playerView),
    viewerSeat: seat,
    turn: game.turn,
    winner: game.winner,
    createdAt: game.createdAt.toISOString(),
    updatedAt: game.updatedAt.toISOString(),
  };
}

/**
 * One game as a particular viewer is allowed to see it.
 *
 * - A player gets their own board in full, and the opponent's board with
 *   every ship still afloat removed (`concealBoard`), so ship positions never
 *   reach the browser.
 * - Anyone who isn't playing gets no boards until the game is over.
 * - Once the game is finished, both boards are revealed to everyone.
 */
export function toGameView(game: GameDoc, viewerId?: ObjectId) {
  const seat = seatOf(game, viewerId);
  const boards: (BattleshipBoard | null)[] = game.boards.map((board, index) => {
    if (game.status === 'finished') return board;
    if (seat === null) return null;
    return index === seat ? board : concealBoard(board);
  });

  return { ...toGameSummary(game, viewerId), version: game.version, boards };
}

export type GameView = ReturnType<typeof toGameView>;
