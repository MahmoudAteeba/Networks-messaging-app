// server/server.js - the real server (Person 1)
const http = require('http');
const os = require('os');
const protocolA = require('../protocols/protocol-a-websocket');
const protocolB = require('../protocols/protocol-b-sse');
const format = require('../protocols/message-format');
const metrics = require('./metrics');
const accounts = require('../features/accounts');

// Login is required. Start with --no-auth (npm run start:test) or AUTH=off only
// for the automatic tests and benchmarks, which connect without logging in.
const AUTH = process.env.AUTH !== 'off' && !process.argv.includes('--no-auth');
function allowed(req) {
  const q = new URL(req.url, 'http://localhost').searchParams;
  return !AUTH || accounts.tokenIsValid(q.get('user'), q.get('token'));
}
const client = require('../client/serve');
const e2ee = require('../features/e2ee');

const PORT = Number(process.env.PORT) || 3000;

// username -> Set of send functions (one per open connection)
const onlineUsers = new Map();

// Send a message to every open connection of a user.
// If the user is offline, nothing happens: it stays in the database (delivered = 0).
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
    for (const message of accounts.pendingFor(user)) send(message);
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
    // Receiver ACK: "user got message <id>" -> stop resending it
    if (message.type === format.TYPES.ACK) {
      accounts.markDelivered(message.id, user);
      return;
    }

    if (message.type !== format.TYPES.CHAT) {
      reply(format.createError('Clients can only send "chat" or "ack" messages', message.id));
      return;
    }

    if (AUTH && !accounts.userExists(message.to)) {
      reply(format.createError('No such user', message.id));
      return;
    }

    // Log every chat. With E2EE on, this shows the server only ever sees ciphertext.
    console.log('[server] ' + message.from + ' -> ' + message.to + ': ' + message.text);

    // Save first, then deliver. A resend is not saved or delivered twice.
    if (accounts.saveMessage(message)) deliver(message.to, message);

    // Server ACK to the sender: "the server has it"
    reply(format.createAck(message.id));
  },
};

const server = http.createServer(function (req, res) {
  if (client.handleRequest(req, res)) return;
  if (e2ee.handleRequest(req, res)) return;
  if (metrics.handleRequest(req, res)) return;
  if (accounts.handleRequest(req, res)) return;
  if (req.url.startsWith('/sse/') && !allowed(req)) { // Protocol B login check
    res.writeHead(401);
    res.end();
    return;
  }
  if (protocolB.handleRequest(req, res, hub)) return;
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

const wss = protocolA.attach(server, hub);
wss.options.verifyClient = (info) => allowed(info.req); // Protocol A login check

// '0.0.0.0' = accept phones on the Wi-Fi, not only this laptop
server.listen(PORT, '0.0.0.0', function () {
  console.log('[server] running on port ' + PORT + (AUTH ? '' : ' (TEST MODE: login is off)'));
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list) {
      if (addr.family === 'IPv4' && !addr.internal) {
        console.log('[server] phones connect at http://' + addr.address + ':' + PORT);
      }
    }
  }
});
