// server/server.js - the real server (Person 1)
const http = require('http');
const os = require('os');
const protocolA = require('../protocols/protocol-a-websocket');
const protocolB = require('../protocols/protocol-b-sse');
const format = require('../protocols/message-format');
const metrics = require('./metrics');
const client = require('../client/serve');
const e2ee = require('../features/e2ee');

const PORT = Number(process.env.PORT) || 3000;

// username -> Set of send functions (one per open connection)
const onlineUsers = new Map();

// username -> Map(id -> message): messages sent TO this user that
// they have not ACKed yet. Covers offline users (#4) and messages
// lost when a phone drops before the server notices (#3).
const pending = new Map();

// ids of chats the server already accepted, to spot resends (#3)
const seenIds = new Set();

// Send a message to every open connection of a user.
// If the user is offline, nothing happens: it stays in pending.
function deliver(user, message) {
  const connections = onlineUsers.get(user);
  if (!connections) return;
  for (const send of connections) {
    try {
      send(message);
    } catch (err) {
      console.log('[server] send to ' + user + ' failed: ' + err.message);
    }
  }
}

const hub = {
  onConnect(user, send) {
    if (!onlineUsers.has(user)) onlineUsers.set(user, new Set());
    onlineUsers.get(user).add(send);
    console.log('[server] ' + user + ' connected');

    // Instant sync: send everything they missed while offline (#4)
    const waiting = pending.get(user);
    if (waiting) {
      for (const message of waiting.values()) send(message);
      console.log('[server] sent ' + waiting.size + ' pending message(s) to ' + user);
    }
  },

  onDisconnect(user, send) {
    const connections = onlineUsers.get(user);
    if (connections) {
      connections.delete(send);
      if (connections.size === 0) onlineUsers.delete(user);
    }
    console.log('[server] ' + user + ' disconnected');
  },

  onMessage(user, message, reply) {
    // Receiver ACK: "user got message <id>" -> stop keeping it
    if (message.type === format.TYPES.ACK) {
      const waiting = pending.get(user);
      if (waiting) {
        waiting.delete(message.id);
        if (waiting.size === 0) pending.delete(user);
      }
      return;
    }

    if (message.type !== format.TYPES.CHAT) {
      reply(format.createError('Clients can only send "chat" or "ack" messages', message.id));
      return;
    }

    // Resend of a chat we already have: ACK again, don't deliver twice
    if (seenIds.has(message.id)) {
      reply(format.createAck(message.id));
      return;
    }
    seenIds.add(message.id);

    // Keep it until the receiver ACKs, then try to deliver now
    if (!pending.has(message.to)) pending.set(message.to, new Map());
    pending.get(message.to).set(message.id, message);
    deliver(message.to, message);

    // Server ACK to the sender: "the server has it"
    reply(format.createAck(message.id));
  },
};

const server = http.createServer(function (req, res) {
  if (client.handleRequest(req, res)) return;
  if (e2ee.handleRequest(req, res)) return;
  if (metrics.handleRequest(req, res)) return;
  if (protocolB.handleRequest(req, res, hub)) return;
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

protocolA.attach(server, hub);

// '0.0.0.0' = accept phones on the Wi-Fi, not only this laptop
server.listen(PORT, '0.0.0.0', function () {
  console.log('[server] running on port ' + PORT);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list) {
      if (addr.family === 'IPv4' && !addr.internal) {
        console.log('[server] phones connect at http://' + addr.address + ':' + PORT);
      }
    }
  }
});