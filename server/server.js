// server/server.js - the real server (Person 1)
const http = require('http');
const os = require('os');
const protocolA = require('../protocols/protocol-a-websocket');
const protocolB = require('../protocols/protocol-b-sse');
const format = require('../protocols/message-format');
const metrics = require('./metrics');

const PORT = Number(process.env.PORT) || 3000;

// username -> Set of send functions (one per open connection)
const onlineUsers = new Map();

const hub = {
  onConnect(user, send) {
    if (!onlineUsers.has(user)) onlineUsers.set(user, new Set());
    onlineUsers.get(user).add(send);
    console.log('[server] ' + user + ' connected');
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
    // Step 8: routing, pending list, duplicates
  },
};

const server = http.createServer(function (req, res) {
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