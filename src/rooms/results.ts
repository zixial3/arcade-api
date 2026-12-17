import { ObjectId } from 'mongodb';
import type { Database } from '../db.js';
import type { Room } from './manager.js';

/** Saves a finished Liar's Dice game, so results survive an API restart. */
export function saveResult(db: Database) {
  return async (room: Room) => {
    const winnerId = room.state?.winnerId;
    if (!winnerId) return;
    await db.diceGames.insertOne({
      _id: new ObjectId(),
      roomId: room.id,
      players: room.members.map((member) => ({
        userId: new ObjectId(member.id),
        username: member.username,
      })),
      winnerId: new ObjectId(winnerId),
      rounds: room.state?.round ?? 0,
      startedAt: room.startedAt ?? room.createdAt,
      finishedAt: new Date(),
    });
  };
}
