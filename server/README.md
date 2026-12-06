# server/

**Owner: Person 1 - Server & transport**

## How to run
- Start the server: `node server/server.js`
- It prints the address phones use, e.g. `http://192.168.1.8:3000`
- Run the tests (with the server running): `node server/test-server.js`

## Network / link layer
- Laptop and phones are on the same Wi-Fi (same local network)
- Server listens on `0.0.0.0:3000`, so other devices can reach it, not only the laptop
- On start it prints the laptop's local IPv4 address for the phones to use

## Transport layer
- One Node.js HTTP server; WebSocket (Protocol A) and HTTP + SSE (Protocol B) both run on it, over TCP
- `onlineUsers`: username -> set of open connections; a user can be on both protocols at once
- Many clients at the same time; every message is routed to the receiver's connections

## Design: the pending list (no loss, offline sync)
- Every chat is stored in the **receiver's pending list** before it is sent
- If the receiver is online it is delivered at once; if offline it waits
- The receiver sends an ACK -> the message is removed from their pending list
- When a user connects, everything still pending is sent immediately (no refresh needed)
- Also covers a phone that drops before the server notices: its un-ACKed messages are resent on reconnect

## No duplicates
- Every message has a unique `id` made by the sender
- If the sender resends (e.g. its ACK was lost), the server ACKs again but does **not** deliver it twice (`seenIds`)

## Graceful disconnects
- On `close`, the connection is removed from `onlineUsers`; other users are not affected
- Sending is wrapped in `try/catch`, so one broken connection cannot crash the server
- Dead phones (no proper close) are detected by Protocol A's ping/pong heartbeat

## Tests (`test-server.js`)
- Offline message delivered on reconnect, exactly once
- A resent message is ACKed but not duplicated
- Nothing is resent after the receiver ACKs
- Live delivery when both are online
- A crashed client (`terminate()`) does not affect other users

## Live metrics
- Written by Person 2: `metrics.js` and `metrics-page.html`, at `http://<laptop-ip>:3000/metrics`