import {
  concealBoard,
  isValidShot,
  sunkShips,
  type BattleshipBoard,
  type Coord,
  type Rng,
} from '@zixial3/arcade-core';

const NEIGHBOURS: Coord[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

const key = ({ x, y }: Coord) => `${x},${y}`;

function pick<T>(items: T[], random: Rng): T {
  return items[Math.floor(random() * items.length)];
}

/**
 * Chooses the AI's next shot at `board` (the human's fleet). The AI only
 * looks at what a human could see, the concealed board, so it never cheats.
 *
 * - Target mode: if it has hit a ship that isn't sunk yet, it fires next to
 *   those hits, preferring squares that continue a line of hits.
 * - Hunt mode: otherwise it fires at a random square on a checkerboard
 *   pattern, since every ship is at least two squares long.
 */
export function chooseAiShot(board: BattleshipBoard, random: Rng): Coord {
  const view = concealBoard(board);
  const sunkSquares = new Set(sunkShips(view).flatMap((ship) => ship.cells.map(key)));
  const openHits = view.shots.filter((shot) => shot.hit && !sunkSquares.has(key(shot)));
  const hitSquares = new Set(openHits.map(key));

  const scored = new Map<string, { square: Coord; score: number }>();
  for (const hit of openHits) {
    for (const step of NEIGHBOURS) {
      const square = { x: hit.x + step.x, y: hit.y + step.y };
      if (!isValidShot(view, square.x, square.y)) continue;
      // A hit on the opposite side means this square extends a line of hits.
      const extendsLine = hitSquares.has(key({ x: hit.x - step.x, y: hit.y - step.y }));
      const score = extendsLine ? 2 : 1;
      const existing = scored.get(key(square));
      if (!existing || existing.score < score) scored.set(key(square), { square, score });
    }
  }

  if (scored.size > 0) {
    const best = Math.max(...[...scored.values()].map((entry) => entry.score));
    return pick(
      [...scored.values()].filter((entry) => entry.score === best).map((entry) => entry.square),
      random,
    );
  }

  const open: Coord[] = [];
  for (let y = 0; y < view.size; y++) {
    for (let x = 0; x < view.size; x++) {
      if (isValidShot(view, x, y)) open.push({ x, y });
    }
  }
  const checkerboard = open.filter(({ x, y }) => (x + y) % 2 === 0);
  return pick(checkerboard.length > 0 ? checkerboard : open, random);
}
