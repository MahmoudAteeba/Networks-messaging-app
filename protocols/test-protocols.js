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
 *   - special characters (Arabic, quotes, \n, \t, several lines) arrive exactly as typed
 *   - a quick burst of 20 numbered messages arrives with no gaps, repeats or merging
 *   - receivers' ACKs reach the server on both protocols
 *   - a "ghost" client that stops answering pings is removed (Protocol A heartbeat)
 *   - a "sleepy" client that stops saying "I'm alive" is removed (Protocol B liveness)
 */

const http = require('http');
const WebSocket = require('ws');
const format = require('./message-format');
const protocolB = require('./protocol-b-sse');
const { startDemoServer, receiverAcks } = require('./demo-server');

const PORT = 3999;
const BASE = 'http://localhost:' + PORT;

// Much shorter times than the real ones (4 s / 8 s), so the test is quick.
const HEARTBEAT_MS = 300;                // Protocol A ping interval
protocolB.settings.aliveTimeoutMs = 1500; // Protocol B: silent this long -> stream closed
protocolB.settings.checkEveryMs = 100;
const ALIVE_EVERY_MS = 400;              // how often our test client says "I'm alive"

// The kind of message the TA types: Arabic, quotes, braces, pipe, backslash,
// a typed backslash-n and backslash-t (two characters each), and real line breaks.
const SPECIAL_TEXT = 'مرحبا يا صديقي "quoted" \'single\' {braces} [x] | pipe \\ backslash \\n \\t\nsecond line\n\tthird line';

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

/**
 * Connect to Protocol B's event stream and collect every event that arrives.
 * If `sendAlive` is true, it also says "I'm alive" regularly, like a real client must.
 */
async function connectSse(user, sendAlive) {
  const controller = new AbortController();
  const response = await fetch(BASE + '/sse/events?user=' + user, { signal: controller.signal });
  let aliveTimer = null;
  if (sendAlive) {
    aliveTimer = setInterval(() => {
      fetch(BASE + '/sse/alive?user=' + user, { method: 'POST' }).catch(() => {});
    }, ALIVE_EVERY_MS);
  }
  const stream = {
    received: [],
    close: () => {
      clearInterval(aliveTimer);
      controller.abort();
    },
  };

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

/** Send a message with Protocol B. Returns { status, body } (body is null for 204). */
async function postMessage(user, bodyText) {
  const response = await fetch(BASE + '/sse/send?user=' + user, { method: 'POST', body: bodyText });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

/**
 * Send a Protocol B message whose bytes arrive in TWO pieces, cut in the
 * middle of an Arabic letter (each Arabic letter is 2 bytes in UTF-8).
 */
function postSplitInsideALetter(user, bodyText) {
  return new Promise(function (resolve) {
    const bytes = Buffer.from(bodyText, 'utf8');
    const firstArabicByte = bytes.indexOf(Buffer.from('م', 'utf8'));
    const cut = firstArabicByte + 1; // between the 2 bytes of that letter

    const req = http.request(BASE + '/sse/send?user=' + user, { method: 'POST' }, function (res) {
      let answer = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (answer += c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(answer) }));
    });
    req.write(bytes.subarray(0, cut));
    setTimeout(() => req.end(bytes.subarray(cut)), 50); // second piece arrives later
  });
}

async function getMetrics() {
  const response = await fetch(BASE + '/metrics/data');
  return response.json();
}

async function main() {
  const server = startDemoServer(PORT, HEARTBEAT_MS);
  await new Promise((resolve) => server.on('listening', resolve));

  const alice = await connectWebSocket('alice');
  const bob = await connectSse('bob', true); // bob says "I'm alive" like a real client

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

  console.log('\n5) Special characters arrive exactly as typed (Arabic, quotes, \\n, \\t, lines)');
  const s1 = format.createChatMessage('alice', 'bob', SPECIAL_TEXT);
  alice.send(format.encode(s1));
  const gotS1 = await waitFor(() => bob.received.find((m) => m.id === s1.id));
  check(gotS1 && gotS1.text === SPECIAL_TEXT, 'Protocol A -> B: text identical');
  const s2 = format.createChatMessage('bob', 'alice', SPECIAL_TEXT);
  await postMessage('bob', format.encode(s2));
  const gotS2 = await waitFor(() => alice.received.find((m) => m.id === s2.id));
  check(gotS2 && gotS2.text === SPECIAL_TEXT, 'Protocol B -> A: text identical');
  const s3 = format.createChatMessage('bob', 'alice', SPECIAL_TEXT);
  const split = await postSplitInsideALetter('bob', format.encode(s3));
  const gotS3 = await waitFor(() => alice.received.find((m) => m.id === s3.id));
  check(split.status === 200 && gotS3 && gotS3.text === SPECIAL_TEXT,
    'Protocol B: body split in the middle of an Arabic letter is still correct');

  console.log('\n6) Burst: 20 numbered messages sent quickly, each arrives once, none merged');
  const burstA = [];
  for (let n = 1; n <= 20; n++) {
    const m = format.createChatMessage('alice', 'bob', 'A' + n);
    burstA.push(m);
    alice.send(format.encode(m));
  }
  await waitFor(() => burstA.every((m) => bob.received.some((r) => r.id === m.id)));
  const seenA = bob.received.filter((r) => /^A\d+$/.test(r.text)).map((r) => r.text);
  check(seenA.join(',') === burstA.map((m) => m.text).join(','),
    'Protocol A -> B: A1..A20 all arrived, in order, no gaps or repeats');
  const burstB = [];
  for (let n = 1; n <= 20; n++) {
    burstB.push(format.createChatMessage('bob', 'alice', 'B' + n));
  }
  await Promise.all(burstB.map((m) => postMessage('bob', format.encode(m)))); // all at the same time
  await waitFor(() => burstB.every((m) => alice.received.some((r) => r.id === m.id)));
  const seenB = alice.received.filter((r) => /^B\d+$/.test(r.text)).map((r) => r.text).sort();
  check(seenB.join(',') === burstB.map((m) => m.text).sort().join(','),
    'Protocol B -> A: B1..B20 all arrived, no gaps or repeats');

  console.log('\n7) Receiver ACKs reach the server');
  alice.send(format.encode(format.createAck(m2.id)));
  const ackFromAlice = await waitFor(() => receiverAcks.find((a) => a.user === 'alice' && a.id === m2.id));
  check(ackFromAlice, 'Protocol A: alice\'s ACK for the message she received reached the hub');
  const bobAck = await postMessage('bob', format.encode(format.createAck(m1.id)));
  const ackFromBob = await waitFor(() => receiverAcks.find((a) => a.user === 'bob' && a.id === m1.id));
  check(bobAck.status === 204 && ackFromBob, 'Protocol B: bob\'s ACK reached the hub (HTTP 204)');

  console.log('\n8) alice disconnects; bob is not affected');
  alice.close();
  await new Promise((resolve) => setTimeout(resolve, 200)); // give the server a moment to see the close
  const afterClose = await getMetrics();
  check(afterClose.protocols.A.activeConnections === 0, 'Protocol A active connections went back to 0');
  const m4 = format.createChatMessage('bob', 'alice', 'are you there?');
  const answer4 = await postMessage('bob', format.encode(m4));
  check(answer4.status === 200 && answer4.body.type === 'ack', 'bob can still send after alice left');

  console.log('\n9) Protocol A heartbeat: a client that vanished without closing is removed');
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

  console.log('\n10) Protocol B liveness: a client that stops saying "I\'m alive" is removed');
  // "sleepy" opens a stream but never sends anything, like a phone in airplane mode.
  const sleepy = await connectSse('sleepy', false);
  const withSleepy = await getMetrics();
  check(withSleepy.protocols.B.activeConnections === 2, 'sleepy counted as connected at first');
  await new Promise((resolve) => setTimeout(resolve, protocolB.settings.aliveTimeoutMs + 500));
  const afterSleepy = await getMetrics();
  check(afterSleepy.protocols.B.activeConnections === 1, 'server closed sleepy\'s stream after the timeout');
  const m5 = format.createChatMessage('bob', 'alice', 'still here?');
  const answer5 = await postMessage('bob', format.encode(m5));
  check(answer5.status === 200, 'bob (who keeps saying "I\'m alive") is still connected and working');
  sleepy.close();

  bob.close();
  server.close();
  server.closeAllConnections();

  console.log(failures === 0 ? '\nAll checks passed.' : '\n' + failures + ' check(s) FAILED.');
  process.exit(failures === 0 ? 0 : 1);
}

main();
