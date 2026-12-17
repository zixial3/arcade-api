# arcade-api

The backend for The Arcade: accounts, two-player **Battleship** over HTTP, and live **Liar's Dice** and **chat** over WebSocket. Built with [Hono](https://hono.dev) on Node, MongoDB, bcrypt and [`ws`](https://github.com/websockets/ws); the game rules and the socket protocol come from [`@zixial3/arcade-core`](https://www.npmjs.com/package/@zixial3/arcade-core). Everything is TypeScript in strict mode.

The server is the source of truth for every game. Over HTTP, only the SvelteKit server talks to this API. Browsers connect directly to its WebSocket at `/ws`, after getting a short-lived ticket through the SvelteKit server.

## Running it

```bash
npm install
cp .env.example .env      # then set MONGODB_URI
npm run dev               # http://localhost:3000

npm run dev:memory        # no database needed: uses a throwaway in-memory MongoDB
npm test                  # integration tests against an in-memory MongoDB
npm run build && npm start
```

**Render:** build command `npm install && npm run build`, start command `npm start`, environment `MONGODB_URI` and `NODE_VERSION=24`. Render's `PORT` is picked up automatically. `render.yaml` holds the same settings.

| Variable       | Purpose                              |
| -------------- | ------------------------------------ |
| `MONGODB_URI`  | MongoDB connection string (required) |
| `DB_NAME`      | Database name, default `arcade`      |
| `PORT`         | Port to listen on, default `3000`    |
| `SESSION_DAYS` | How long a login lasts, default `7`  |

Secrets live only in environment variables; `.env` is git-ignored.

## Authentication

`POST /api/auth/login` returns a random session token. The SvelteKit server stores it in an `httpOnly` cookie and sends it on every request as:

```
Authorization: Bearer <token>
```

The database stores only a SHA-256 hash of each token, in a `sessions` collection with a TTL index, so expired sessions disappear on their own. Logging out deletes the session, so the token stops working immediately.

## Errors

Every error is JSON: `{ "error": "message" }`. Validation failures (400) also list each problem:

```json
{
  "error": "Invalid request.",
  "issues": [{ "field": "x", "message": "Too big: expected number to be <=9" }]
}
```

| Status | Meaning                                                    |
| ------ | ---------------------------------------------------------- |
| 400    | The body, URL parameter or JSON doesn't match the schema   |
| 401    | Not logged in (or the session expired / was logged out)    |
| 403    | Logged in, but not allowed (e.g. not a player in the game) |
| 404    | No such game, user or route                                |
| 409    | Valid request that clashes with the current state          |
| 413    | Request body too large                                     |
| 500    | Unexpected server error (details are logged, not returned) |

## Endpoints

### Auth

#### `POST /api/auth/signup`

Create an account. The email is unique at the database level, and the password is hashed with bcrypt (12 rounds) before it is stored.

```json
{
  "email": "ada@example.com",
  "password": "at least 8 chars",
  "username": "ada",
  "avatar": { "contentType": "image/png", "data": "<base64, optional, ≤ 200 KB>" }
}
```

- **201** `{ "user": { "id", "email", "username", "hasAvatar" } }`
- **400** invalid email, password shorter than 8 or longer than 72 characters, username not 3–20 of `A–Z a–z 0–9 _ -`, bad avatar
- **409** email or username already taken

#### `POST /api/auth/login`

```json
{ "email": "ada@example.com", "password": "..." }
```

- **200** `{ "token": "...", "expiresAt": "2026-12-06T...", "user": { ... } }`
- **400** missing fields · **401** wrong email or password

#### `POST /api/auth/logout`

Ends the current session. **200** `{ "ok": true }` · **401** not logged in.

#### `GET /api/auth/me`

**200** `{ "user": { "id", "email", "username", "hasAvatar" } }` · **401** not logged in.

### Users

#### `GET /api/users/:id/avatar`

The user's avatar image. **200** image bytes · **400** malformed id · **404** no such user or no avatar.

### Games

A game, as returned by the endpoints below:

```json
{
  "id": "6650...", "status": "waiting | active | finished", "version": 7,
  "players": [{ "userId": "...", "username": "ada", "isAi": false, "hasAvatar": true }, ...],
  "viewerSeat": 0,
  "turn": 1,
  "winner": null,
  "boards": [
    { "size": 10, "ships": [{ "name": "carrier", "size": 5, "cells": [{ "x": 2, "y": 3 }, ...] }, ...],
      "shots": [{ "x": 4, "y": 0, "hit": false }] },
    { "size": 10, "ships": [{ "name": "carrier", "size": 5, "cells": [] }, ...], "shots": [...] }
  ],
  "createdAt": "...", "updatedAt": "..."
}
```

`boards[i]` is player `i`'s own fleet and the shots fired at it. `viewerSeat` says which seat is you (`null` if you're not playing).

**Hidden information:** you get your own board in full. On your opponent's board, ships that are still afloat come back with `"cells": []`; a ship's position is revealed only once it is sunk. Non-players get `boards: [null, null]` until the game ends, and when a game is finished both boards are revealed to everyone.

#### `GET /api/games`

Works logged in or out.

- **200** `{ "open": [...], "mine": [...], "finished": [...] }`: games waiting for a second player (excluding your own), every game you're in, and the 10 most recent results. List entries have no `boards`.

#### `POST /api/games`

Create a game and place both fleets at random. Body: `{}`.

- **201** `{ "game": { ... } }` with `status: "waiting"` · **400** unexpected fields · **401** not logged in

#### `GET /api/games/:id`

- **200** `{ "game": { ... } }`
- **400** malformed id · **401** logged out and the game isn't over · **403** game in progress and you're not a player · **404** no such game

#### `POST /api/games/:id/players`

Join a waiting game as the second player. Whoever goes first is picked at random.

```json
{ "type": "human" }
```

The creator of a waiting game can send `{ "type": "ai" }` instead to play the computer. The AI takes the second seat, so no one else can join, and its moves are decided only on the server.

- **201** `{ "game": { ... }, "aiShot": null }` (`aiShot` is the AI's first shot if it moved first)
- **400** bad body or id · **401** not logged in · **403** `ai` requested by someone other than the creator · **404** no such game · **409** game already has two players, or you're already in it

#### `POST /api/games/:id/shots`

Fire at the opponent's board. `x` is the column, `y` the row, both `0`–`9`.

```json
{ "x": 3, "y": 7 }
```

- **201** `{ "shot": { "x": 3, "y": 7, "square": "H4", "hit": true, "sunk": "cruiser" | null }, "aiShot": { ... } | null, "game": { ... } }`. Against the AI, its reply shot is included.
- **400** coordinates missing, not whole numbers, or off the board · **401** not logged in · **403** not a player · **404** no such game
- **409** the game hasn't started or is over, it's not your turn, the square was already fired at, or the game changed underneath you (each game has a `version` and only one shot per version is accepted)

The last shot that sinks the final ship sets `status: "finished"` and `winner` to the shooter's seat.

### Liar's Dice rooms

Live rooms are kept in memory by `RoomManager`; finished games are saved to the `diceGames` collection, so results survive a restart (games in progress do not).

#### `GET /api/rooms`

**200** `{ "rooms": [RoomSummary] }`: rooms still waiting for players. A summary lists the players and who is online, never any dice.

#### `POST /api/rooms`

Body `{}`. **201** `{ "room": RoomSummary }` with a six-character code, e.g. `k7mq2x`; the creator is the first player. **401** not logged in.

#### `GET /api/rooms/:code`

**200** `{ "room": RoomSummary }` · **400** malformed code · **404** no such room.

#### `POST /api/rooms/:code/players`

Take a seat. Body `{}`. **201** `{ "room": RoomSummary }` (joining twice is harmless) · **401** not logged in · **404** no such room · **409** the game has already started, or the room is full (6 players).

### Socket tickets

#### `POST /api/socket-tickets`

**201** `{ "ticket": "...", "expiresIn": 30 }`. With a session, the ticket says who the user is (`role: "player"`); without one it's a spectator ticket. A ticket is HMAC-signed with `TICKET_SECRET`, expires after 30 seconds, and can be used once.

### High scores

#### `GET /api/high-scores`

**200** `{ "scores": [{ "userId", "username", "hasAvatar", "wins", "liarsDice", "battleship" }] }`: the 20 players with the most wins. Names and avatars come from one batched query.

## Real-time (WebSocket)

Connect to `ws(s)://<host>/ws`. Every message, both ways, is JSON `{ "type": ..., "payload": ... }`. The types are `ClientMessage` and `ServerMessage` in arcade-core, and every incoming message is validated with a zod schema typed against them (`src/realtime/messages.ts`); anything else gets an `error`.

### Client → server

| type             | payload                               | what it does                                          |
| ---------------- | ------------------------------------- | ----------------------------------------------------- |
| `auth`           | `{ ticket }`                          | Must be first. A bad ticket closes the socket (4401). |
| `room:join`      | `{ roomId }`                          | Watch a room; players are marked online.              |
| `room:leave`     | `{ roomId }`                          | Leave the lobby, or forfeit a game in progress.       |
| `game:start`     | `{ roomId }`                          | Any player, once 3+ players are connected.            |
| `game:bid`       | `{ roomId, bid: { quantity, face } }` | Raise the bid on your turn (face 2–6).                |
| `game:challenge` | `{ roomId }`                          | Call the last bid a lie on your turn.                 |
| `chat:join`      | `{}`                                  | Receive the chat history and new messages.            |
| `chat:send`      | `{ text }`                            | 1–300 characters; logged-in users only.               |

### Server → client

| type           | payload                       | when                                                                                |
| -------------- | ----------------------------- | ----------------------------------------------------------------------------------- |
| `auth:ok`      | `{ role, userId, username }`  | The ticket was accepted.                                                            |
| `room:state`   | `RoomView`                    | On joining, and after every change in the room.                                     |
| `chat:history` | `{ messages: ChatMessage[] }` | After `chat:join`: the latest 50 messages.                                          |
| `chat:message` | `ChatMessage`                 | Someone sent a message.                                                             |
| `error`        | `{ code, message }`           | A refused message (`unauthorized`, `bad_message`, `not_found`, `conflict`, `rule`). |

### Hidden information

`room:state` is built separately for each socket by `RoomManager.viewFor`: you get `you.dice` for yourself, and only `diceCount` for everyone else. Spectators get `you: null`. All dice appear only in `lastReveal`, after a challenge, when they are public anyway.

### Rules (variant)

Three to six players, five dice each, re-rolled every round. **Ones are wild**, so bids name a face from 2 to 6. A bid must name more dice, or the same number of a higher face. On a challenge, if at least that many dice match (ones included), the challenger loses a die; otherwise the bidder does. The loser opens the next round; a player with no dice is out; the last player with dice wins.

### Presence, disconnects and reconnection

- A socket's `close` event fires as soon as a tab closes, so the player shows as offline right away; a heartbeat ping every 15 seconds drops connections that vanish without closing.
- A room can't start with fewer than 3 **connected** players; absent players are left out when it starts.
- If the player whose turn it is disconnects, everyone sees a 30-second countdown. If they're back in time, play continues; otherwise they forfeit (lose their dice), the round restarts, and the game goes on. Players who are offline when it isn't their turn keep their dice until their turn comes. So the game never waits forever, and it ends when one player is left.
- Reconnecting (with a new ticket) and sending `room:join` again returns the full state, including your own dice.

### Simultaneous moves

Node processes one message at a time, and every room action (`RoomManager`) runs synchronously from validation to the new state. Two moves that arrive together are therefore applied one after the other in arrival order: the second is checked against the state the first produced (e.g. "it's not your turn").

## Project layout

```
src/
  index.ts            starts the server
  app.ts              routes, 404 and onError fallback
  config.ts, db.ts    environment variables, MongoDB collections and indexes
  auth/               session tokens and the middleware that identifies the user
  routes/             auth, games and users routes
  games/service.ts    game rules on top of arcade-core (create, join, fire)
  games/view.ts       what each viewer is allowed to see
  games/ai.ts         the AI opponent (hunt and target)
  rooms/manager.ts    live Liar's Dice rooms: rules, presence, forfeits, per-viewer state
  rooms/results.ts    saves finished games
  realtime/hub.ts     the WebSocket server: auth, routing, broadcasts, heartbeat
  realtime/tickets.ts signed, expiring, single-use socket tickets
  realtime/chat.ts    chat history in MongoDB
  validation.ts       zod schemas for every body and parameter
test/api.test.ts      HTTP tests against an in-memory MongoDB
test/realtime.test.ts WebSocket tests: rooms, hidden dice, reconnects, forfeits, chat
```
