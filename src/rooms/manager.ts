import { randomInt } from 'node:crypto';
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  RECONNECT_GRACE_SECONDS,
  RuleError,
  challenge,
  forfeit,
  newGame,
  placeBid,
  totalDice,
  type Bid,
  type ErrorCode,
  type LiarsDiceState,
  type RoomStatus,
  type RoomView,
  type Rng,
} from '@zixial3/arcade-core';

export interface Member {
  id: string;
  username: string;
  hasAvatar: boolean;
}

export interface Room {
  id: string;
  hostId: string;
  status: RoomStatus;
  /** Everyone who joined, in seating order. */
  members: Member[];
  state: LiarsDiceState | null;
  /** Open sockets per member: a member is "connected" while this is above zero. */
  connections: Map<string, number>;
  /** Set while the game waits for the disconnected player whose turn it is. */
  waiting: { playerId: string; deadline: number; timer: NodeJS.Timeout } | null;
  createdAt: Date;
  startedAt: Date | null;
}

/** A refused action; `code` says how to report it (HTTP status or socket error). */
export class RoomError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface Options {
  random: Rng;
  /** How long to wait for a disconnected player (tests shorten it). */
  graceMs?: number;
  /** Called once when a game ends, to save the result. */
  onFinished: (room: Room) => Promise<void> | void;
}

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const FINISHED_ROOM_TTL_MS = 30 * 60 * 1000;

/**
 * Owns the live state of every Liar's Dice room. Node handles one message at
 * a time, and every action here runs synchronously, so two moves that arrive
 * together are applied one after the other, never interleaved.
 */
export class RoomManager {
  readonly #rooms = new Map<string, Room>();
  readonly #options: Required<Omit<Options, 'onFinished'>> & Pick<Options, 'onFinished'>;
  /** Told about every change, so the socket hub can broadcast it. */
  onChange: (room: Room) => void = () => {};

  constructor(options: Options) {
    this.#options = { graceMs: RECONNECT_GRACE_SECONDS * 1000, ...options };
  }

  #newCode() {
    let code: string;
    do {
      code = Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(
        '',
      );
    } while (this.#rooms.has(code));
    return code;
  }

  get(id: string): Room {
    const room = this.#rooms.get(id);
    if (!room) throw new RoomError('not_found', 'That room does not exist.');
    return room;
  }

  find(id: string): Room | undefined {
    return this.#rooms.get(id);
  }

  /** Rooms still waiting for players. */
  openRooms(): Room[] {
    return [...this.#rooms.values()]
      .filter((room) => room.status === 'lobby')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  create(host: Member): Room {
    const room: Room = {
      id: this.#newCode(),
      hostId: host.id,
      status: 'lobby',
      members: [host],
      state: null,
      connections: new Map(),
      waiting: null,
      createdAt: new Date(),
      startedAt: null,
    };
    this.#rooms.set(room.id, room);
    return room;
  }

  isMember(room: Room, userId: string | null): boolean {
    return userId !== null && room.members.some((member) => member.id === userId);
  }

  /** Adds a player to a room that hasn't started. Joining again is a no-op. */
  join(id: string, member: Member): Room {
    const room = this.get(id);
    if (this.isMember(room, member.id)) return room;
    if (room.status !== 'lobby') throw new RoomError('conflict', 'This game has already started.');
    if (room.members.length >= MAX_PLAYERS) throw new RoomError('conflict', 'This room is full.');
    room.members.push(member);
    this.#changed(room);
    return room;
  }

  leave(id: string, userId: string) {
    const room = this.get(id);
    if (!this.isMember(room, userId)) return;
    if (room.status === 'lobby') {
      room.members = room.members.filter((member) => member.id !== userId);
      if (room.members.length === 0) {
        this.#rooms.delete(room.id);
        return;
      }
      if (room.hostId === userId) room.hostId = room.members[0].id;
    } else if (room.status === 'playing' && room.state) {
      room.state = forfeit(room.state, userId, this.#options.random);
    }
    this.#changed(room);
  }

  /** Any member can start once enough players are connected. Absent members are left out. */
  start(id: string, userId: string) {
    const room = this.get(id);
    if (!this.isMember(room, userId))
      throw new RoomError('unauthorized', 'Only players in this room can start it.');
    if (room.status !== 'lobby') throw new RoomError('conflict', 'This game has already started.');
    const present = room.members.filter((member) => this.isConnected(room, member.id));
    if (present.length < MIN_PLAYERS) {
      throw new RoomError(
        'conflict',
        `You need at least ${MIN_PLAYERS} connected players to start.`,
      );
    }
    room.members = present;
    room.state = newGame(
      present.map((member) => member.id),
      this.#options.random,
    );
    room.status = 'playing';
    room.startedAt = new Date();
    this.#changed(room);
  }

  bid(id: string, userId: string, bid: Bid) {
    this.#play(id, userId, (state) => placeBid(state, userId, bid));
  }

  challenge(id: string, userId: string) {
    this.#play(id, userId, (state) => challenge(state, userId, this.#options.random));
  }

  #play(id: string, userId: string, move: (state: LiarsDiceState) => LiarsDiceState) {
    const room = this.get(id);
    if (!this.isMember(room, userId))
      throw new RoomError('unauthorized', 'Spectators cannot play.');
    if (room.status !== 'playing' || !room.state)
      throw new RoomError('conflict', 'The game is not in progress.');
    try {
      room.state = move(room.state);
    } catch (error) {
      if (error instanceof RuleError) throw new RoomError('rule', error.message);
      throw error;
    }
    this.#changed(room);
  }

  isConnected(room: Room, userId: string): boolean {
    return (room.connections.get(userId) ?? 0) > 0;
  }

  /** A member's socket joined or left the room. */
  setPresence(id: string, userId: string, delta: 1 | -1) {
    const room = this.find(id);
    if (!room || !this.isMember(room, userId)) return;
    room.connections.set(userId, Math.max(0, (room.connections.get(userId) ?? 0) + delta));
    this.#changed(room);
  }

  /** After every change: watch for a missing player, finish the game, tell the hub. */
  #changed(room: Room) {
    if (room.status === 'playing' && room.state?.winnerId) {
      room.status = 'finished';
      this.#clearWaiting(room);
      setTimeout(() => this.#rooms.delete(room.id), FINISHED_ROOM_TTL_MS).unref();
      void Promise.resolve(this.#options.onFinished(room)).catch((error: unknown) =>
        console.error('Could not save the finished game', error),
      );
    } else {
      this.#watchTurn(room);
    }
    this.onChange(room);
  }

  /** Never wait forever: a disconnected player has a grace period on their turn, then forfeits. */
  #watchTurn(room: Room) {
    const turnId = room.status === 'playing' ? (room.state?.turnId ?? null) : null;
    const missing = turnId !== null && !this.isConnected(room, turnId) ? turnId : null;

    if (room.waiting && room.waiting.playerId === missing) return;
    this.#clearWaiting(room);
    if (!missing) return;

    const timer = setTimeout(() => {
      room.waiting = null;
      if (room.state) room.state = forfeit(room.state, missing, this.#options.random);
      this.#changed(room);
    }, this.#options.graceMs);
    timer.unref();
    room.waiting = { playerId: missing, deadline: Date.now() + this.#options.graceMs, timer };
  }

  #clearWaiting(room: Room) {
    if (room.waiting) clearTimeout(room.waiting.timer);
    room.waiting = null;
  }

  /** The room as `viewerId` may see it: their own dice only, everyone else's count. */
  viewFor(room: Room, viewerId: string | null): RoomView {
    const state = room.state;
    const diceOf = (id: string) => state?.players.find((player) => player.id === id)?.dice ?? [];
    const member = this.isMember(room, viewerId) ? viewerId : null;

    return {
      id: room.id,
      status: room.status,
      hostId: room.hostId,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      players: room.members.map((m) => ({
        id: m.id,
        username: m.username,
        hasAvatar: m.hasAvatar,
        connected: this.isConnected(room, m.id),
        diceCount: diceOf(m.id).length,
        out: state !== null && diceOf(m.id).length === 0,
      })),
      you: member ? { id: member, dice: [...diceOf(member)] } : null,
      round: state?.round ?? 0,
      turnId: state?.turnId ?? null,
      bids: state?.bids ?? [],
      totalDice: state ? totalDice(state) : 0,
      lastReveal: state?.lastReveal ?? null,
      winnerId: state?.winnerId ?? null,
      waitingFor: room.waiting
        ? {
            playerId: room.waiting.playerId,
            deadline: new Date(room.waiting.deadline).toISOString(),
          }
        : null,
    };
  }

  /** What the HTTP API shows about a room: who's in it, never any dice. */
  summary(room: Room) {
    return {
      id: room.id,
      status: room.status,
      hostId: room.hostId,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      players: room.members.map((m) => ({ ...m, connected: this.isConnected(room, m.id) })),
      createdAt: room.createdAt.toISOString(),
    };
  }
}

export type RoomSummary = ReturnType<RoomManager['summary']>;
