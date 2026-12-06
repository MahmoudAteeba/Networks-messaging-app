/**
 * protocol-b-sse.js
 * -----------------
 * PROTOCOL B: HTTP requests + Server-Sent Events (SSE).
 *
 * Unlike Protocol A (one connection, both directions), Protocol B uses
 * TWO separate HTTP channels, one for each direction:
 *
 *   Client -> Server:  a normal HTTP POST for every message
 *       POST /sse/send?user=<your-name>
 *       body:      one JSON chat message (shared format)
 *       response:  the "ack" (status 200) or "error" (status 400) as JSON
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
 * Browsers support this natively with `new EventSource(url)`, and they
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

const MAX_BODY_BYTES = 10 * 1024;   // refuse POST bodies bigger than 10 KB
const HEARTBEAT_MS = 15 * 1000;     // send a tiny "ping" every 15 s so dead connections are noticed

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

  if (!isEvents && !isSend) {
    return false; // not ours
  }

  if (!user) {
    sendJson(res, 400, format.createError('Missing ?user=<name> in the address'));
    return true;
  }

  if (isEvents) {
    openEventStream(req, res, user, hub);
  } else {
    receiveMessage(req, res, user, hub);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Server -> Client: the event stream (GET /sse/events)
// ---------------------------------------------------------------------------

function openEventStream(req, res, user, hub) {
  // These headers tell the browser: "this response is an event stream, keep it open".
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  res.write(': connected\n\n'); // lines starting with ":" are comments (ignored by the client)

  metrics.connectionOpened(PROTOCOL_NAME);

  /** Deliver one message to THIS client as an SSE event. */
  function send(message) {
    if (res.writableEnded || res.destroyed) {
      return false;
    }
    const frame =
      'id: ' + message.id + '\n' +
      'event: ' + message.type + '\n' +
      'data: ' + format.encode(message) + '\n\n';
    res.write(frame);
    metrics.messageSent(PROTOCOL_NAME, Buffer.byteLength(frame));
    return true;
  }

  // Keep the connection alive and detect clients that silently disappeared.
  const heartbeat = setInterval(function () {
    res.write(': ping\n\n');
  }, HEARTBEAT_MS);

  hub.onConnect(user, send);

  // The client closed the stream (left the page, lost Wi-Fi, ...).
  // Only this client is affected.
  res.on('close', function () {
    clearInterval(heartbeat);
    metrics.connectionClosed(PROTOCOL_NAME);
    hub.onDisconnect(user, send);
  });
}

// ---------------------------------------------------------------------------
// Client -> Server: one message per POST (POST /sse/send)
// ---------------------------------------------------------------------------

function receiveMessage(req, res, user, hub) {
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
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(text);
  metrics.messageSent(PROTOCOL_NAME, Buffer.byteLength(text));
}

module.exports = { handleRequest, SEND_PATH, EVENTS_PATH };
