/**
 * metrics.js
 * ----------
 * Live server metrics: how many clients are connected and how fast
 * messages are flowing, measured separately for each protocol.
 *
 * How it works:
 *   1. The protocol code calls the "record" functions below whenever
 *      something happens (a client connects, a message arrives, ...).
 *      Each call just adds 1 (or some bytes) to a counter.
 *   2. Once every second we compare the counters with their values one
 *      second ago. The difference is the RATE (per second).
 *   3. Anyone can look at the numbers:
 *        GET /metrics       -> a small live web page (refreshes every second)
 *        GET /metrics/data  -> the same numbers as JSON
 */

const fs = require('fs');
const path = require('path');

// Names of the protocols we measure. "A" = WebSocket, "B" = HTTP + SSE.
const PROTOCOLS = ['A', 'B'];

/** Make a fresh set of counters, all starting at zero. */
function emptyCounters() {
  return {
    activeConnections: 0, // clients connected RIGHT NOW
    totalConnections: 0,  // clients that ever connected since the server started
    messagesIn: 0,        // messages received from clients
    messagesOut: 0,       // messages sent to clients
    bytesIn: 0,           // bytes received from clients
    bytesOut: 0,          // bytes sent to clients
  };
}

// One set of counters per protocol: counters.A and counters.B
const counters = {};
// The per-second rates, recalculated every second.
const rates = {};
// A copy of the counters from one second ago (used to compute the rates).
const lastSecond = {};

for (const p of PROTOCOLS) {
  counters[p] = emptyCounters();
  rates[p] = { messagesInPerSec: 0, messagesOutPerSec: 0, bytesInPerSec: 0, bytesOutPerSec: 0 };
  lastSecond[p] = emptyCounters();
}

const startedAt = Date.now();

// ---------------------------------------------------------------------------
// Record functions (called by the protocol code)
// ---------------------------------------------------------------------------

function connectionOpened(protocol) {
  counters[protocol].activeConnections += 1;
  counters[protocol].totalConnections += 1;
}

function connectionClosed(protocol) {
  counters[protocol].activeConnections -= 1;
}

function messageReceived(protocol, bytes) {
  counters[protocol].messagesIn += 1;
  counters[protocol].bytesIn += bytes;
}

function messageSent(protocol, bytes) {
  counters[protocol].messagesOut += 1;
  counters[protocol].bytesOut += bytes;
}

// ---------------------------------------------------------------------------
// Rates: once per second, "now minus one second ago" = per-second rate
// ---------------------------------------------------------------------------

function updateRates() {
  for (const p of PROTOCOLS) {
    const now = counters[p];
    const before = lastSecond[p];

    rates[p].messagesInPerSec = now.messagesIn - before.messagesIn;
    rates[p].messagesOutPerSec = now.messagesOut - before.messagesOut;
    rates[p].bytesInPerSec = now.bytesIn - before.bytesIn;
    rates[p].bytesOutPerSec = now.bytesOut - before.bytesOut;

    lastSecond[p] = { ...now }; // remember the current values for next second
  }
}

// .unref() means "this timer alone should not keep the program running".
setInterval(updateRates, 1000).unref();

// ---------------------------------------------------------------------------
// Reading the metrics
// ---------------------------------------------------------------------------

/** All metrics in one object (this is what /metrics/data returns). */
function getStats() {
  const perProtocol = {};
  let totalActive = 0;

  for (const p of PROTOCOLS) {
    perProtocol[p] = { ...counters[p], ...rates[p] };
    totalActive += counters[p].activeConnections;
  }

  return {
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    totalActiveConnections: totalActive,
    protocols: perProtocol,
  };
}

/**
 * Handle the metrics web addresses.
 * Returns true if this request was for the metrics (and has been answered),
 * or false so the server can let someone else handle it.
 */
function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/metrics/data') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getStats()));
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/metrics') {
    const page = fs.readFileSync(path.join(__dirname, 'metrics-page.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page);
    return true;
  }

  return false;
}

module.exports = {
  connectionOpened,
  connectionClosed,
  messageReceived,
  messageSent,
  getStats,
  handleRequest,
};
