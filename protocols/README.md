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

### Delivery rules (both protocols)

1. **Server ACK** - a phone sends a `chat`; the server answers `ack` with the same `id`
   ("the server has it"). No ACK -> the phone sends it again.
2. **Receiver ACK** - a phone receives a `chat`; it sends `{"type":"ack","id":"<that id>"}`
   back ("it reached me"). The server keeps each chat until the receiver ACKs it and resends
   unacknowledged chats when the receiver reconnects. **This prevents message loss** when a
   phone drops before the server notices.
3. **No duplicates** - resending can create copies, so a phone shows a chat only if it hasn't
   already shown that `id` (it still ACKs it).
4. **Encapsulation** - text is any Unicode (Arabic, quotes, `{}`, `|`, `\`, line breaks).
   `JSON.stringify` escapes it, so one message is always one JSON line and arrives exactly as typed.

## Protocol A - JSON over WebSocket

- Connect: `ws://<server-ip>:3000/ws?user=<name>`
- One connection, used in **both directions** (full-duplex).
- Each WebSocket text frame = exactly one JSON message.
- Client sends a `chat` -> server answers on the same connection with `ack` or `error`.
- Incoming messages arrive on the same connection at any time; the client answers each
  with a receiver `ack` on the same connection.
- Heartbeat: the server sends a WebSocket `ping` every 4 s; the browser answers `pong`
  automatically. A client that misses a pong (e.g. airplane mode) is disconnected within
  8 s, so the metrics never count "ghost" connections.
- The client must reconnect by itself when the socket closes (the WebSocket API does not).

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
  For a `chat` the HTTP response is the `ack` (status 200) or the `error` (status 400).
  For a receiver `ack` the response is empty (status 204).
- **I'm alive:** `POST /sse/alive?user=<name>` (empty body, status 204) **every 3 s**.
  The SSE stream only goes server -> client, so the server can't tell by itself that a phone
  went into airplane mode. If a user sends nothing for 8 s, the server closes their stream.
  Any POST from the user also counts as "alive".
- In the browser: `new EventSource('/sse/events?user=bob')` (reconnects by itself).

## A vs B (for the report)

| | Protocol A (WebSocket) | Protocol B (HTTP + SSE) |
|---|---|---|
| Connections | 1, both directions | 2 kinds: 1 stream (down) + 1 request per message (up) |
| Overhead per sent message | Small frame header (2-14 bytes) | Full HTTP request + headers every time |
| Server ACK travels | As a separate frame on the socket | As the HTTP response |
| Receiver ACK travels | As a frame on the same socket | As a new POST (response 204) |
| Browser support | `WebSocket` | `EventSource` + `fetch` |
| Auto-reconnect | Client must code it | Built into `EventSource` |
| Dead-client detection | Server pings every 4 s, browser pongs automatically (≤ 8 s) | Client POSTs "alive" every 3 s, server closes after 8 s of silence |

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
