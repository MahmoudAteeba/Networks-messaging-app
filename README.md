# Networks-messaging-app

Real-time client-server messaging app for CSEN 503 (Winter 2026). One laptop runs the Node.js server and mobile phones connect on the same local Wi-Fi through a web page.

## How to run

- Requirements: Node.js 22.13 or newer, we use v26 (the database uses Node's built-in `node:sqlite`)
- Install packages (again after every pull): `npm install`
- Start the server: `npm start` (or `node server/server.js`)
- It prints the Wi-Fi link for the phones, e.g. `http://192.168.1.8:3000`
- On each phone: open that link, **Register** a user, then log in
- Live metrics page: `http://<server-ip>:3000/metrics`

## Tests and benchmarks

- Protocol tests (start their own test server): `npm run test:protocols`
- E2EE tests: `npm run test:e2ee`
- Server tests: start the server in test mode (login off) with `npm run start:test`, then in a second terminal run `npm run test:server`
- Benchmarks (start their own test-mode server with a temporary database): `npm run benchmark`
- Windows PowerShell may block `npm`: use Command Prompt, or run the `node ...` commands shown in `package.json`

## Folders

- `server/` (Person 1) - Node.js server: routing, login checks, offline delivery, duplicate filtering, live metrics (`metrics.js` by Person 2)
- `protocols/` (Person 2) - shared JSON message format, Protocol A (WebSocket), Protocol B (HTTP + SSE), protocol tests
- `client/` (Person 3) - mobile web chat page with login and a separate chat log per user
- `features/` (Person 3 & Person 4) - registration + SQLite database (`accounts.js`, Person 3), symmetric E2EE (`e2ee.js`, Person 4)
- `benchmarks/` (Person 4) - benchmark script (`run-benchmarks.js`) and saved results (`results.json`, `results.md`)
- `docs/` - 3-page design document (`Design_Document.pdf`)

## Protocols

- **Protocol A (WebSocket):** one persistent connection at `/ws?user=<name>&token=<token>` for sending and receiving JSON messages, with a 4 s ping/pong heartbeat (8 s timeout)
- **Protocol B (HTTP + SSE):** `GET /sse/events` to receive, `POST /sse/send` to send chats/ACKs, `POST /sse/alive` every 3 s (8 s timeout)
- Both use the same JSON format (`type`, `id`, `from`, `to`, `text`, `timestamp`) and two ACKs (server ACK + receiver ACK), so no message is lost or duplicated
- Switch protocol with the dropdown on the chat page

## Additional features

- **Feature 1 - Registration and persistent storage (Person 3):** register/log in (salted scrypt password hashes), full history on any device, messages survive a server restart
- **Feature 2 - Symmetric end-to-end encryption (Person 4):** AES + HMAC-SHA256 with `crypto-js`; the key is typed on both phones and never sent to the server, which only sees and logs ciphertext

## Benchmark summary (loopback, same laptop)

- **Protocol A vs B (100 msgs):** A averaged **0.09 ms** (19,198 msgs/s, 577.8 B/msg) vs B at **0.60 ms** (2,181 msgs/s, 638.8 B/msg)
- **Unencrypted vs E2EE (100 msgs):** E2EE added **+0.26 ms** per message and **+76.1 bytes** (+35.74%)
- **Scalability:** 100% delivery at 4, 10, 20 and 50 active connections, 0.69 ms average latency at 50
- Full tables and method: `benchmarks/results.md` and `docs/Design_Document.pdf`
