import { Hono } from 'hono';
import type { ObjectId } from 'mongodb';
import type { AppEnv, Deps } from '../env.js';

interface WinCount {
  _id: ObjectId;
  wins: number;
}

/** Players with the most wins across Liar's Dice and Battleship (wins against the AI count). */
export function scoreRoutes({ db }: Deps) {
  return new Hono<AppEnv>().get('/', async (c) => {
    const [dice, battleship] = await Promise.all([
      db.diceGames
        .aggregate<WinCount>([{ $group: { _id: '$winnerId', wins: { $sum: 1 } } }])
        .toArray(),
      db.games
        .aggregate<WinCount>([
          { $match: { status: 'finished', winner: { $ne: null } } },
          { $project: { winner: { $arrayElemAt: ['$players', '$winner'] } } },
          { $match: { 'winner.isAi': false } },
          { $group: { _id: '$winner.userId', wins: { $sum: 1 } } },
        ])
        .toArray(),
    ]);

    const totals = new Map<string, { liarsDice: number; battleship: number }>();
    const add = (counts: WinCount[], game: 'liarsDice' | 'battleship') => {
      for (const { _id, wins } of counts) {
        const entry = totals.get(_id.toHexString()) ?? { liarsDice: 0, battleship: 0 };
        entry[game] += wins;
        totals.set(_id.toHexString(), entry);
      }
    };
    add(dice, 'liarsDice');
    add(battleship, 'battleship');

    // One query for every name and avatar, not one per row.
    const ids = [...dice, ...battleship].map((row) => row._id);
    const users = await db.users
      .find({ _id: { $in: ids } }, { projection: { username: 1, avatar: 1 } })
      .toArray();

    const scores = users
      .map((user) => {
        const wins = totals.get(user._id.toHexString()) ?? { liarsDice: 0, battleship: 0 };
        return {
          userId: user._id.toHexString(),
          username: user.username,
          hasAvatar: Boolean(user.avatar),
          wins: wins.liarsDice + wins.battleship,
          ...wins,
        };
      })
      .sort((a, b) => b.wins - a.wins || a.username.localeCompare(b.username))
      .slice(0, 20);

    return c.json({ scores }, 200);
  });
}
