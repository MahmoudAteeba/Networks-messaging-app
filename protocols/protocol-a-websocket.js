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
 */
function attach(httpServer, hub) {
  const wss = new WebSocketServer({ server: httpServer, path: PATH });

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
