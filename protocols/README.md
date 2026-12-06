# protocols/

**Owner: Person 2 - Protocols & metrics**

- Protocol A: custom JSON message format over WebSockets
- Protocol B: HTTP + Server-Sent Events (SSE)
- Shared message format agreed by the whole team
- Also owns the live server metrics (code in `server/metrics.js`)

## Files

| File | What it does |
|---|---|
| `message-format.js` | The shared message format: create, validate, encode, decode |
| `protocol-a-websocket.js` | Protocol A (WebSocket) |
| `protocol-b-sse.js` | Protocol B (HTTP POST + Server-Sent Events) |
| `demo-server.js` | Small test server that shows how to plug the protocols in |
| `test-protocols.js` | Automatic test of both protocols + metrics |
| `../server/metrics.js` | Live metrics (connections, message and byte rates) |
| `../server/metrics-page.html` | Live metrics web page |

## Shared message format

Every message, on both protocols, is one JSON object:

```json
{
  "type": "chat",
  "id": "3f9c2a7e-1b4e-4d2a-9c1e-2f7a8b6d5e10",
  "from": "alice",
  "to": "bob",
  "text": "hello!",
  "timestamp": 1765000000000
}
```

| Field | Meaning |
|---|---|
| `type` | `chat` (a message), `ack` (message received), `error` (something was wrong) |
| `id` | Unique id made by the sender. ACKs point to it; a repeated id = duplicate |
| `from` | Sender. Always set by the server from the connection, so it cannot be faked |
| `to` | Receiver's username |
| `text` | Message body, 1 to 1000 characters |
| `timestamp` | Creation time in milliseconds |

ACK: `{ "type": "ack", "id": "<id of the received message>", "timestamp": ... }`
Error: `{ "type": "error", "id": "<id or null>", "reason": "...", "timestamp": ... }`

## Protocol A - JSON over WebSocket

- Connect: `ws://<server-ip>:3000/ws?user=<name>`
- One connection, used in **both directions** (full-duplex).
- Each WebSocket text frame = exactly one JSON message.
- Client sends a `chat` -> server answers on the same connection with `ack` or `error`.
- Incoming messages arrive on the same connection at any time.
- Heartbeat: the server sends a WebSocket `ping` every 15 s; the browser answers `pong`
  automatically. A client that misses a pong (e.g. phone lost Wi-Fi) is disconnected,
  so the metrics never count "ghost" connections.

```
Phone A                          Server
   |--- WebSocket upgrade ---------->|
   |--- {"type":"chat",...} -------->|
   |<-- {"type":"ack","id":...} -----|
   |<-- {"type":"chat",...} ---------|  (message from someone else)
```

## Protocol B - HTTP + Server-Sent Events

- **Two channels, one per direction.**
- Receive: `GET /sse/events?user=<name>` stays open; the server writes one event per message:
  ```
  id: <message id>
  event: chat
  data: {"type":"chat","id":"...","from":"alice","to":"bob","text":"hi","timestamp":...}

  ```
- Send: `POST /sse/send?user=<name>` with one JSON message as the body.
  The HTTP response is the `ack` (status 200) or the `error` (status 400).
- In the browser: `new EventSource('/sse/events?user=bob')` (reconnects by itself).
- A `: ping` comment is sent every 15 s to keep the stream alive.

## A vs B (for the report)

| | Protocol A (WebSocket) | Protocol B (HTTP + SSE) |
|---|---|---|
| Connections | 1, both directions | 2 kinds: 1 stream (down) + 1 request per message (up) |
| Overhead per sent message | Small frame header (2-14 bytes) | Full HTTP request + headers every time |
| ACK travels | As a separate frame on the socket | As the HTTP response |
| Browser support | `WebSocket` | `EventSource` + `fetch` |
| Auto-reconnect | Client must code it | Built into `EventSource` |
| Dead-client detection | WebSocket ping/pong every 15 s | `: ping` comment every 15 s |

## Plugging the protocols into the server

Both protocols hand every message to a **hub** object that the server provides:

```js
const hub = {
  onConnect(user, send) {},            // user came online; send(msg) delivers to them
  onMessage(user, message, reply) {},  // valid message arrived; reply(msg) answers the sender
  onDisconnect(user, send) {},         // that connection closed
};

const server = http.createServer((req, res) => {
  if (metrics.handleRequest(req, res)) return;       // /metrics, /metrics/data
  if (protocolB.handleRequest(req, res, hub)) return; // /sse/events, /sse/send
  // ... the rest of the server
});
protocolA.attach(server, hub);                        // /ws
```

The protocols already record all metrics themselves. The server only does
routing, the offline queue and duplicate filtering. `demo-server.js` is a
complete small example.

## Live metrics

- `http://<server-ip>:3000/metrics` - live page, refreshes every second
- `http://<server-ip>:3000/metrics/data` - same numbers as JSON
- Per protocol: active connections, total connections, messages in/out,
  bytes in/out, and the per-second rates of each.

## Try it

```
npm install
npm run test:protocols    # automatic test of everything
npm run demo              # start the demo server on port 3000
```
