/**
 * protocol-a-websocket.js
 * -----------------------
 * PROTOCOL A: our custom JSON message format sent over WebSockets.
 *
 * Layers (bottom to top):
 *   TCP          - reliable, ordered byte stream (the "ws" library uses it for us)
 *   WebSocket    - turns the byte stream into separate "frames" and keeps the
 *                  connection open in BOTH directions
 *   Our protocol - each WebSocket text frame holds exactly ONE JSON message
 *                  in the shared format (see message-format.js)
 *
 * Rules of Protocol A:
 *   1. Connect:  ws://<server-ip>:<port>/ws?user=<your-name>
 *                (no name -> the server closes the connection)
 *   2. Send:     one JSON chat message per frame
 *   3. Server replies on the same connection with an "ack" (it got the message)
 *                or an "error" (the message was wrong).
 *   4. Messages for you arrive on the same connection at any time (full-duplex).
 *   5. When you receive a chat, send back {"type":"ack","id":<its id>}
 *      so the server knows it really reached you (see message-format.js).
 *   6. Heartbeat: every 4 s the server sends a WebSocket "ping". The client's
 *      browser answers "pong" automatically. No pong before the next ping means
 *      the phone is gone (e.g. airplane mode), so the server closes that
 *      connection. A dead phone is noticed within 8 s (2 rounds).
 *
 * This file only speaks the protocol. Deciding WHO gets a message
 * (routing, offline queue, ...) is the server's job: we hand every message to
 * the "hub" object that the server gives us.
 */

const { WebSocketServer } = require('ws');
const format = require('./message-format');
const metrics = require('../server/metrics');

const PROTOCOL_NAME = 'A';
const PATH = '/ws';
// How often we check that each client is still there. 4 s means a dead phone
// is noticed within 8 s (the grading asks for about 10 s).
const HEARTBEAT_MS = 4 * 1000;

/**
 * Start Protocol A on an existing HTTP server.
 *
 * @param httpServer  the Node.js http server (WebSockets start as an HTTP "upgrade" request)
 * @param hub         the server's message handler, with three functions:
 *                      hub.onConnect(user, send)            - a client connected
 *                      hub.onMessage(user, message, reply)  - a client sent a valid message
 *                      hub.onDisconnect(user, send)         - a client left
 *                    `send(message)` delivers a message to that client.
 *                    `reply(message)` answers the sender (for the ack / error).
 * @param heartbeatMs (optional) time between pings, 4 s by default
 */
function attach(httpServer, hub, heartbeatMs) {
  const wss = new WebSocketServer({ server: httpServer, path: PATH });

  // HEARTBEAT: find clients that disappeared without closing the connection.
  // If a phone loses Wi-Fi, no "close" ever arrives, so without this the server
  // would think it is still connected (and the metrics would be wrong).
  // Each round: a client that did not answer the LAST ping is cut off;
  // everyone else is marked "not alive yet" and gets a new ping.
  const heartbeat = setInterval(function () {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        socket.terminate(); // close it immediately -> the 'close' event below cleans up
        continue;
      }
      socket.isAlive = false; // becomes true again when the pong comes back
      socket.ping();
    }
  }, heartbeatMs || HEARTBEAT_MS);
  heartbeat.unref(); // this timer alone should not keep the program running
  wss.on('close', function () {
    clearInterval(heartbeat);
  });

  // This runs once for every new client.
  wss.on('connection', function (socket, request) {
    // Read the username from the address, e.g. /ws?user=alice
    const url = new URL(request.url, 'http://localhost');
    const user = url.searchParams.get('user');

    if (!user) {
      // 1008 = "policy violation" close code
      socket.close(1008, 'Missing ?user=<name> in the address');
      return;
    }

    metrics.connectionOpened(PROTOCOL_NAME);

    // Heartbeat: the client is alive now, and again every time it answers a ping.
    socket.isAlive = true;
    socket.on('pong', function () {
      socket.isAlive = true;
    });

    /** Deliver one message to THIS client. Returns false if the socket is closed. */
    function send(message) {
      if (socket.readyState !== socket.OPEN) {
        return false;
      }
      const text = format.encode(message);
      socket.send(text);
      metrics.messageSent(PROTOCOL_NAME, Buffer.byteLength(text));
      return true;
    }

    // Tell the server that this user is now online.
    hub.onConnect(user, send);

    // A frame arrived from the client.
    socket.on('message', function (data) {
      const rawText = data.toString();
      metrics.messageReceived(PROTOCOL_NAME, Buffer.byteLength(rawText));

      const result = format.decode(rawText);
      if (result.error) {
        send(format.createError(result.error)); // tell the client what was wrong
        return;
      }

      const message = result.message;
      message.from = user; // the sender is ALWAYS the connected user
      hub.onMessage(user, message, send); // on WebSocket, "reply" is the same as "send"
    });

    // The connection ended (client left, phone lost Wi-Fi, ...).
    // Only THIS client is affected; all other connections keep working.
    socket.on('close', function () {
      metrics.connectionClosed(PROTOCOL_NAME);
      hub.onDisconnect(user, send);
    });

    // Without this listener, a socket error would crash the whole server.
    // After an error the 'close' event above still runs and cleans up.
    socket.on('error', function (err) {
      console.log('[Protocol A] socket error for ' + user + ': ' + err.message);
    });
  });

  console.log('[Protocol A] WebSocket ready on path ' + PATH);
  return wss;
}

module.exports = { attach, PATH };
