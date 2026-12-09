# Networks-messaging-app

Real-time client-server messaging app for CSEN 503 (Winter 2026). One laptop runs the Node.js server and mobile phones connect on the same local Wi-Fi through a web page.

## How to run

- Install packages: `npm install`
- Start the server: `node server/server.js` (prints the Wi-Fi link for phones, e.g. `http://192.168.1.8:3000`)
- Live metrics page: `http://<server-ip>:3000/metrics`
- Run tests: `npm run test:protocols`, `npm run test:e2ee`, and `node server/test-server.js` (while server is running)
- Run benchmarks: `npm run benchmark`

## Folders

- `server/` (Person 1) - Node.js server, routing, offline message queue, duplicate filtering, live metrics (`metrics.js` by Person 2)
- `protocols/` (Person 2) - shared JSON message format, Protocol A (WebSocket), Protocol B (HTTP + SSE), protocol tests
- `client/` (Person 3) - mobile web chat page with separate chat logs per user
- `features/` (Person 3 & Person 4) - user registration + database (Person 3), symmetric E2EE using `crypto-js` (Person 4)
- `benchmarks/` (Person 4) - benchmark script (`run-benchmarks.js`) and saved outputs (`results.json`, `results.md`)
- `docs/` (Person 4) - 3-page design document PDF (`Design_Document.pdf`)

## Protocols

- **Protocol A (WebSocket):** One persistent connection at `/ws?user=<name>` for both sending and receiving JSON messages, with a 4 s ping/pong heartbeat (8 s timeout).
- **Protocol B (HTTP + SSE):** Uses `GET /sse/events?user=<name>` to receive events, `POST /sse/send?user=<name>` to send chats/ACKs, and `POST /sse/alive?user=<name>` every 3 s (8 s timeout).
- Both use the same JSON format (`type`, `id`, `from`, `to`, `text`, `timestamp`) and two ACKs (server ACK + receiver ACK) so no messages are lost or duplicated.

## Additional Features

- **Feature 1 (Person 3):** User registration and persistent database storage for message history across devices.
- **Feature 2 (Person 4):** Symmetric End-to-End Encryption (`features/e2ee.js`) using `crypto-js` (AES + HMAC-SHA256) so only the clients with the shared key can read messages.

## Benchmark Summary

- **Protocol A vs B (100 msgs):** Protocol A averaged **0.09 ms** (19,198 msgs/s, 577.8 B/msg) vs Protocol B at **0.60 ms** (2,181 msgs/s, 638.8 B/msg).
- **Unencrypted vs E2EE (100 msgs):** E2EE added **+0.26 ms** per message (0.09 ms -> 0.35 ms) and **+76.1 bytes** (+35.74%, 212.9 -> 289.0 bytes).
- **Scalability:** 100% delivery at 4, 10, 20, and 50 active connections, staying at **0.69 ms** avg latency at 50 connections.