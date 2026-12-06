/**
 * protocol-b-sse.js
 * -----------------
 * PROTOCOL B: HTTP requests + Server-Sent Events (SSE).
 *
 * Unlike Protocol A (one connection, both directions), Protocol B uses
 * separate HTTP channels, one for each direction:
 *
 *   Server -> Client:  one long-lived HTTP GET that never finishes
 *       GET /sse/events?user=<your-name>
 *       The server keeps the response open and writes events into it:
 *
 *           id: <message id>
 *           event: <message type>
 *           data: <the message as JSON>
 *           (empty line = end of this event)
 *
 *   Client -> Server:  a normal HTTP POST for every message
 *       POST /sse/send?user=<your-name>
 *       body:      one JSON message (shared format): a "chat", or an "ack"
 *                  for a chat this client received
 *       response:  the server's "ack" (status 200) or "error" (status 400) as JSON
 *
 *   Client -> Server:  "I am still here" (heartbeat), every 3 seconds
 *       POST /sse/alive?user=<your-name>      (empty body, response 204)
 *       Why? The server cannot notice by itself that a phone went into
 *       airplane mode: the SSE stream only goes server -> client. So the
 *       client must say "I'm alive" regularly. If the server hears nothing
 *       from a user for 8 seconds, it closes that user's stream.
 *       (Any POST from the user counts as "alive", not only /sse/alive.)
 *
 * Browsers support SSE natively with `new EventSource(url)`, and they
 * reconnect automatically if the connection drops.
 *
 * Same idea as Protocol A: this file only speaks the protocol, and gives
 * every message to the server's "hub" (see protocol-a-websocket.js for the
 * hub functions).
 */

const format = require('./message-format');
const metrics = require('../server/metrics');

const PROTOCOL_NAME = 'B';
const SEND_PATH = '/sse/send';
const EVENTS_PATH = '/sse/events';
const ALIVE_PATH = '/sse/alive';

const MAX_BODY_BYTES = 10 * 1024; // refuse POST bodies bigger than 10 KB

// Settings for the liveness check. They are in an object so the test can
// make them shorter; the server never needs to change them.
const settings = {
  aliveTimeoutMs: 8 * 1000, // close a stream if its user was silent this long
  checkEveryMs: 500,        // how often we look for silent users
};

// Every open event stream: { user, res, lastSeen }
const openStreams = new Set();

/**
 * Handle Protocol B requests.
 * Returns true if the request belonged to Protocol B (and was handled),
 * or false so the server can pass it to someone else.
 */
function handleRequest(req, res, hub) {
  const url = new URL(req.url, 'http://localhost');
  const user = url.searchParams.get('user');

  const isEvents = req.method === 'GET' && url.pathname === EVENTS_PATH;
  const isSend = req.method === 'POST' && url.pathname === SEND_PATH;
  const isAlive = req.method === 'POST' && url.pathname === ALIVE_PATH;

  if (!isEvents && !isSend && !isAlive) {
    return false; // not ours
  }

  if (!user) {
    sendJson(res, 400, format.createError('Missing ?user=<name> in the address'));
    return true;
  }

  if (isEvents) {
    openEventStream(req, res, user, hub);
  } else if (isSend) {
    markAlive(user);
    receiveMessage(req, res, user, hub);
  } else {
    markAlive(user);
    res.writeHead(204); // 204 = "OK, nothing to send back"
    res.end();
  }
  return true;
}

// ---------------------------------------------------------------------------
// Liveness: close the streams of users that went silent
// ---------------------------------------------------------------------------

/** The user just contacted us: all their streams are alive. */
function markAlive(user) {
  for (const stream of openStreams) {
    if (stream.user === user) {
      stream.lastSeen = Date.now();
    }
  }
}

/** Runs every `checkEveryMs`: close streams whose user has been silent too long. */
function closeSilentStreams() {
  const now = Date.now();
  for (const stream of openStreams) {
    if (now - stream.lastSeen > settings.aliveTimeoutMs) {
      // destroy() cuts the connection at once -> the 'close' handler cleans up
      stream.res.destroy();
    }
  }
}

// The timer is started by the first stream, so just loading this file
// does not start anything.
let checkTimer = null;
function startLivenessCheck() {
  if (checkTimer) return;
  checkTimer = setInterval(closeSilentStreams, settings.checkEveryMs);
  checkTimer.unref(); // this timer alone should not keep the program running
}

// ---------------------------------------------------------------------------
// Server -> Client: the event stream (GET /sse/events)
// ---------------------------------------------------------------------------

function openEventStream(req, res, user, hub) {
  // These headers tell the browser: "this response is an event stream, keep it open".
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  res.write(': connected\n\n'); // lines starting with ":" are comments (ignored by the client)

  const stream = { user: user, res: res, lastSeen: Date.now() };
  openStreams.add(stream);
  startLivenessCheck();

  metrics.connectionOpened(PROTOCOL_NAME);

  /** Deliver one message to THIS client as an SSE event. */
  function send(message) {
    if (res.writableEnded || res.destroyed) {
      return false;
    }
    // JSON.stringify turns real line breaks inside the text into the two
    // characters \ and n, so the JSON is always ONE line and cannot break
    // the "data:" line of the SSE format.
    const frame =
      'id: ' + message.id + '\n' +
      'event: ' + message.type + '\n' +
      'data: ' + format.encode(message) + '\n\n';
    res.write(frame);
    metrics.messageSent(PROTOCOL_NAME, Buffer.byteLength(frame));
    return true;
  }

  hub.onConnect(user, send);

  // The stream ended: the client left the page, or we closed it because the
  // user went silent. Only this client is affected.
  res.on('close', function () {
    openStreams.delete(stream);
    metrics.connectionClosed(PROTOCOL_NAME);
    hub.onDisconnect(user, send);
  });
}

// ---------------------------------------------------------------------------
// Client -> Server: one message per POST (POST /sse/send)
// ---------------------------------------------------------------------------

function receiveMessage(req, res, user, hub) {
  // Decode the bytes as UTF-8 BEFORE joining the pieces. Arabic letters use
  // 2 bytes each; if one letter is split between two pieces, decoding each
  // piece on its own would break it. setEncoding handles that for us.
  req.setEncoding('utf8');

  let body = '';
  let tooBig = false;

  // The body arrives in pieces ("chunks"); collect them.
  req.on('data', function (chunk) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      tooBig = true;
    }
  });

  // The whole body has arrived.
  req.on('end', function () {
    metrics.messageReceived(PROTOCOL_NAME, Buffer.byteLength(body));

    if (tooBig) {
      sendJson(res, 400, format.createError('Message is too big'));
      return;
    }

    const result = format.decode(body);
    if (result.error) {
      sendJson(res, 400, format.createError(result.error));
      return;
    }

    const message = result.message;
    message.from = user; // the sender is ALWAYS the user in the address

    // A receiver's "ack" ("I got message <id>") needs no answer, but every
    // HTTP request must get a response, so we answer 204 right away.
    if (message.type === format.TYPES.ACK) {
      res.writeHead(204);
      res.end();
      hub.onMessage(user, message, function () { return false; }); // nothing to reply
      return;
    }

    // On Protocol B the answer to the sender goes back as the HTTP response.
    // An HTTP request gets exactly one response, so we only answer once.
    let answered = false;
    function reply(answer) {
      if (answered) return false;
      answered = true;
      sendJson(res, answer.type === format.TYPES.ERROR ? 400 : 200, answer);
      return true;
    }

    hub.onMessage(user, message, reply);
  });
}

/** Send a message as a JSON HTTP response and count it in the metrics. */
function sendJson(res, statusCode, message) {
  const text = format.encode(message);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
  metrics.messageSent(PROTOCOL_NAME, Buffer.byteLength(text));
}

module.exports = { handleRequest, settings, SEND_PATH, EVENTS_PATH, ALIVE_PATH };
