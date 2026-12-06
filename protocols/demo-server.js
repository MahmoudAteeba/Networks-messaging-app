/**
 * demo-server.js
 * --------------
 * A SMALL TEST SERVER for the protocols and the metrics.
 * It is NOT the real server (that lives in server/). It only exists so
 * Protocol A, Protocol B and the metrics can be tried before the real
 * server is ready, and it shows the server exactly how to plug them in.
 *
 * Run it:   npm run demo
 * Then:     http://localhost:3000/metrics   (live metrics page)
 *
 * The "hub" here is as simple as possible: it forwards a chat message to the
 * receiver if they are online right now, and ACKs the sender. (No offline
 * queue, no resending and no duplicate filtering: that is the real server's job.)
 */

const http = require('http');
const protocolA = require('./protocol-a-websocket');
const protocolB = require('./protocol-b-sse');
const format = require('./message-format');
const metrics = require('../server/metrics');

/**
 * The hub: where both protocols hand their messages.
 * A user can be connected with Protocol A, Protocol B, or both, so for every
 * username we keep a Set of "send" functions (one per open connection).
 */
const onlineUsers = new Map(); // username -> Set of send functions
const receiverAcks = [];       // every receiver ACK that arrived: { user, id }

const hub = {
  onConnect(user, send) {
    if (!onlineUsers.has(user)) {
      onlineUsers.set(user, new Set());
    }
    onlineUsers.get(user).add(send);
    console.log('[demo] ' + user + ' connected');
  },

  onDisconnect(user, send) {
    const connections = onlineUsers.get(user);
    if (connections) {
      connections.delete(send);
      if (connections.size === 0) {
        onlineUsers.delete(user);
      }
    }
    console.log('[demo] ' + user + ' disconnected');
  },

  onMessage(user, message, reply) {
    // A receiver ACK: "<user> got message <id>". The real server uses this to
    // remove the message from its "not delivered yet" list. The demo only
    // remembers it, so the test can check that it arrived.
    if (message.type === format.TYPES.ACK) {
      receiverAcks.push({ user: user, id: message.id });
      return;
    }

    if (message.type !== format.TYPES.CHAT) {
      reply(format.createError('Clients can only send "chat" or "ack" messages', message.id));
      return;
    }

    // Deliver to every open connection of the receiver. It does not matter
    // which protocol they use: each send() function speaks its own protocol.
    const receiverConnections = onlineUsers.get(message.to);
    if (receiverConnections) {
      for (const send of receiverConnections) {
        send(message);
      }
    }

    reply(format.createAck(message.id));
  },
};

/**
 * Start the demo server on the given port. Returns the http server.
 * `heartbeatMs` is optional (the test uses a short one so it doesn't wait 15 s).
 */
function startDemoServer(port, heartbeatMs) {
  const server = http.createServer(function (req, res) {
    // Ask each part in turn: "is this request yours?"
    if (metrics.handleRequest(req, res)) return;
    if (protocolB.handleRequest(req, res, hub)) return;

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });

  // Protocol A listens for WebSocket "upgrade" requests on the same server.
  protocolA.attach(server, hub, heartbeatMs);

  server.listen(port, function () {
    console.log('[demo] listening on http://localhost:' + port);
    console.log('[demo] metrics page: http://localhost:' + port + '/metrics');
  });
  return server;
}

// Only start automatically when run directly (node protocols/demo-server.js),
// not when another file (like the test) requires this one.
if (require.main === module) {
  startDemoServer(Number(process.env.PORT) || 3000);
}

module.exports = { startDemoServer, receiverAcks };
