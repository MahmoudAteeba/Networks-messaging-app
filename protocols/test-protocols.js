/**
 * test-protocols.js
 * -----------------
 * Checks that both protocols and the metrics work, using the demo server.
 *
 * Run it:   npm run test:protocols
 *
 * What it does:
 *   - "alice" connects with Protocol A (WebSocket)
 *   - "bob" connects with Protocol B (HTTP + SSE)
 *   - they send messages to each other (so we test both protocols, both directions)
 *   - we send a broken message and expect an error (not a crash)
 *   - we check the metrics numbers
 *   - alice disconnects, and bob must still work (closed sockets handled gracefully)
 *   - a "ghost" client that stops answering pings is removed (heartbeat)
 */

const WebSocket = require('ws');
const format = require('./message-format');
const { startDemoServer } = require('./demo-server');

const PORT = 3999;
const HEARTBEAT_MS = 300; // much shorter than the real 15 s, so the test is quick
const BASE = 'http://localhost:' + PORT;

let failures = 0;
function check(condition, description) {
  console.log((condition ? '  PASS  ' : '  FAIL  ') + description);
  if (!condition) failures += 1;
}

/** Wait until `test()` returns something, checking every 20 ms (give up after 3 s). */
async function waitFor(test) {
  for (let i = 0; i < 150; i++) {
    const value = test();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

/** Connect to Protocol A and collect every message that arrives. */
function connectWebSocket(user) {
  return new Promise(function (resolve) {
    const socket = new WebSocket('ws://localhost:' + PORT + '/ws?user=' + user);
    socket.received = [];
    socket.on('message', (data) => socket.received.push(JSON.parse(data.toString())));
    socket.on('open', () => resolve(socket));
  });
}

/** Connect to Protocol B's event stream and collect every event that arrives. */
async function connectSse(user) {
  const controller = new AbortController();
  const response = await fetch(BASE + '/sse/events?user=' + user, { signal: controller.signal });
  const stream = { received: [], close: () => controller.abort() };

  // Read the stream in the background. Events are separated by an empty line.
  (async function () {
    let buffer = '';
    const decoder = new TextDecoder();
    try {
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const dataLine = event.split('\n').find((line) => line.startsWith('data: '));
          if (dataLine) stream.received.push(JSON.parse(dataLine.slice(6)));
        }
      }
    } catch (err) {
      // the stream was closed by us: that is expected
    }
  })();

  return stream;
}

/** Send a message with Protocol B. Returns { status, body }. */
async function postMessage(user, bodyText) {
  const response = await fetch(BASE + '/sse/send?user=' + user, { method: 'POST', body: bodyText });
  return { status: response.status, body: await response.json() };
}

async function getMetrics() {
  const response = await fetch(BASE + '/metrics/data');
  return response.json();
}

async function main() {
  const server = startDemoServer(PORT, HEARTBEAT_MS);
  await new Promise((resolve) => server.on('listening', resolve));

  const alice = await connectWebSocket('alice');
  const bob = await connectSse('bob');

  console.log('\n1) Protocol A -> Protocol B (alice sends to bob)');
  const m1 = format.createChatMessage('alice', 'bob', 'Hi Bob, this is Protocol A');
  alice.send(format.encode(m1));
  const ack1 = await waitFor(() => alice.received.find((m) => m.type === 'ack' && m.id === m1.id));
  check(ack1, 'alice got an ACK with the same id');
  const got1 = await waitFor(() => bob.received.find((m) => m.id === m1.id));
  check(got1 && got1.text === m1.text, 'bob received the exact message over SSE');
  check(got1 && got1.from === 'alice', 'the "from" field is alice');

  console.log('\n2) Protocol B -> Protocol A (bob sends to alice)');
  const m2 = format.createChatMessage('bob', 'alice', 'Hi Alice, this is Protocol B');
  const answer = await postMessage('bob', format.encode(m2));
  check(answer.status === 200 && answer.body.type === 'ack' && answer.body.id === m2.id,
    'bob got an ACK as the HTTP response');
  const got2 = await waitFor(() => alice.received.find((m) => m.id === m2.id));
  check(got2 && got2.text === m2.text, 'alice received the exact message over WebSocket');

  console.log('\n3) Bad messages are rejected, nothing crashes');
  alice.send('this is not json');
  const err1 = await waitFor(() => alice.received.find((m) => m.type === 'error'));
  check(err1 && err1.reason === 'Not valid JSON', 'Protocol A answers broken JSON with an error');
  const bad = await postMessage('bob', JSON.stringify({ type: 'chat', id: 'x1', to: 'alice' }));
  check(bad.status === 400 && bad.body.type === 'error', 'Protocol B answers a message with no text with 400 + error');
  const fake = format.createChatMessage('mallory', 'bob', 'pretending to be someone else');
  alice.send(format.encode(fake));
  const got3 = await waitFor(() => bob.received.find((m) => m.id === fake.id));
  check(got3 && got3.from === 'alice', 'a client cannot fake the "from" field');

  console.log('\n4) Metrics');
  await new Promise((resolve) => setTimeout(resolve, 1100)); // let the per-second rates update once
  const stats = await getMetrics();
  check(stats.totalActiveConnections === 2, '2 active connections (got ' + stats.totalActiveConnections + ')');
  check(stats.protocols.A.activeConnections === 1, '1 on Protocol A');
  check(stats.protocols.B.activeConnections === 1, '1 on Protocol B');
  check(stats.protocols.A.messagesIn === 3, 'Protocol A received 3 messages (got ' + stats.protocols.A.messagesIn + ')');
  check(stats.protocols.B.messagesIn === 2, 'Protocol B received 2 messages (got ' + stats.protocols.B.messagesIn + ')');
  check(stats.protocols.A.bytesIn > 0 && stats.protocols.B.bytesOut > 0, 'byte counters are counting');

  console.log('\n5) alice disconnects; bob is not affected');
  alice.close();
  await new Promise((resolve) => setTimeout(resolve, 200)); // give the server a moment to see the close
  const afterClose = await getMetrics();
  check(afterClose.protocols.A.activeConnections === 0, 'Protocol A active connections went back to 0');
  const m4 = format.createChatMessage('bob', 'alice', 'are you there?');
  const answer4 = await postMessage('bob', format.encode(m4));
  check(answer4.status === 200 && answer4.body.type === 'ack', 'bob can still send after alice left');

  console.log('\n6) Heartbeat: a client that vanished without closing is removed');
  // "ghost" connects but never answers pings (autoPong: false), like a phone that lost Wi-Fi.
  const ghost = new WebSocket('ws://localhost:' + PORT + '/ws?user=ghost', { autoPong: false });
  ghost.on('error', () => {}); // the server will cut it off; that is expected
  await new Promise((resolve) => ghost.on('open', resolve));
  const withGhost = await getMetrics();
  check(withGhost.protocols.A.activeConnections === 1, 'ghost counted as connected at first');
  await new Promise((resolve) => setTimeout(resolve, HEARTBEAT_MS * 3 + 200)); // a few heartbeat rounds
  const afterGhost = await getMetrics();
  check(afterGhost.protocols.A.activeConnections === 0, 'server removed ghost after it missed a ping');
  check(afterGhost.protocols.B.activeConnections === 1, 'bob (Protocol B) still connected');

  bob.close();
  server.close();
  server.closeAllConnections();

  console.log(failures === 0 ? '\nAll checks passed.' : '\n' + failures + ' check(s) FAILED.');
  process.exit(failures === 0 ? 0 : 1);
}

main();
