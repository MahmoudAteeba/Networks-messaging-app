# server/

**Owner: Person 1 - Server & transport**

## How to run
- Start the server: `npm start` (or `node server/server.js`)
- It prints the address phones use, e.g. `http://192.168.1.8:3000`
- Test mode (login off, only for the automatic tests): `npm run start:test` (or `node server/server.js --no-auth`)
- Run the server tests while the test-mode server is running: `npm run test:server`

## Network / link layer
- Laptop and phones are on the same Wi-Fi (same local network)
- Server listens on `0.0.0.0:3000`, so other devices can reach it, not only the laptop
- On start it prints the laptop's local IPv4 address for the phones to use

## Transport layer
- One Node.js HTTP server; WebSocket (Protocol A) and HTTP + SSE (Protocol B) both run on it, over TCP
- `onlineUsers`: username -> set of open connections; a user can be on both protocols at once
- Many clients at the same time; every message is routed only to the receiver's connections
- Login check: WebSocket upgrades and `/sse/` requests need a valid `user` + `token` (from `features/accounts.js`)

## Design: database as the delivery queue (no loss, offline sync)
- Every chat is saved in the SQLite `messages` table with `delivered = 0` **before** the server ACKs the sender, so an accepted message survives a server restart
- If the receiver is online it is delivered at once; if offline it waits in the table
- The receiver sends an ACK -> `markDelivered` sets `delivered = 1`
- When a user connects, `pendingFor(user)` sends every message with `delivered = 0` immediately (no refresh needed)
- Also covers a phone that drops before the server notices: its un-ACKed messages are resent on reconnect

## No duplicates
- Every message has a unique `id` made by the sender; it is the table's primary key
- `INSERT OR IGNORE`: a resent message (e.g. its ACK was lost) is ACKed again but not saved or delivered twice
- The phone also shows each `id` only once

## Graceful disconnects
- On `close`, the connection is removed from `onlineUsers`; other users are not affected
- Sending is wrapped in `try/catch`, so one broken connection cannot crash the server
- Dead phones (no proper close) are dropped within 8 s by the heartbeat (Protocol A ping/pong, Protocol B "alive" POSTs)

## Server log
- Every chat is printed as `[server] from -> to: text`
- With E2EE on, the log shows only `E2EE:...` ciphertext, never the plaintext

## Tests (`test-server.js`, server in test mode)
- Offline message delivered on reconnect, exactly once
- A resent message is ACKed but not duplicated
- Nothing is resent after the receiver ACKs
- Live delivery when both are online
- A crashed client (`terminate()`) does not affect other users

## Live metrics
- Written by Person 2: `metrics.js` and `metrics-page.html`, at `http://<laptop-ip>:3000/metrics`
