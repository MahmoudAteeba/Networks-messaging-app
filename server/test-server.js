// server/test-server.js - tests for Person 1's server
// 1) Start the server in TEST MODE (login off) in one terminal:
//      node server/server.js --no-auth      (or: npm run start:test)
// 2) Run this in a second terminal:
//      node server/test-server.js           (or: npm run test:server)
// The test clients connect without a login token, so the normal server
// (login on) would reject them.
const WebSocket = require('ws');
const crypto = require('crypto');

const URL = 'ws://localhost:3000/ws?user=';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;

function check(ok, text) {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + text);
  if (!ok) failures++;
}

// Connect as a user and keep everything the server sends us.
// Like a real phone, we ACK every chat we receive.
function connect(user) {
  return new Promise(function (resolve, reject) {
    const ws = new WebSocket(URL + user);
    ws.received = [];
    ws.on('message', function (data) {
      const msg = JSON.parse(data.toString());
      ws.received.push(msg);
      if (msg.type === 'chat') {
        ws.send(JSON.stringify({ type: 'ack', id: msg.id, timestamp: Date.now() }));
      }
    });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

function chat(from, to, text, id) {
  return JSON.stringify({ type: 'chat', id: id, from: from, to: to, text: text, timestamp: Date.now() });
}

const chatsWithId = (ws, id) => ws.received.filter((m) => m.type === 'chat' && m.id === id);
const acksWithId = (ws, id) => ws.received.filter((m) => m.type === 'ack' && m.id === id);

async function main() {
  // New names each run, so old pending messages don't interfere
  const A = 'alice' + Date.now();
  const B = 'bob' + Date.now();

  console.log('\n1) bob is offline, alice sends him a message');
  const alice = await connect(A);
  const id1 = crypto.randomUUID();
  alice.send(chat(A, B, 'hello offline bob', id1));
  await wait(300);
  check(acksWithId(alice, id1).length === 1, 'alice got a server ACK even though bob is offline');

  console.log('\n2) alice resends the same message (as if the ACK was lost)');
  alice.send(chat(A, B, 'hello offline bob', id1));
  await wait(300);
  check(acksWithId(alice, id1).length === 2, 'server ACKed the resend too');

  console.log('\n3) bob comes online');
  let bob = await connect(B);
  await wait(300);
  const got = chatsWithId(bob, id1);
  check(got.length === 1, 'bob got the offline message instantly, exactly once (got ' + got.length + ')');
  check(got.length === 1 && got[0].text === 'hello offline bob', 'the text arrived unchanged');

  console.log('\n4) bob disconnects and reconnects after ACKing');
  bob.close();
  await wait(300);
  bob = await connect(B);
  await wait(300);
  check(bob.received.filter((m) => m.type === 'chat').length === 0, 'nothing is sent again after bob ACKed');

  console.log('\n5) both online: live delivery');
  const id2 = crypto.randomUUID();
  alice.send(chat(A, B, 'live message', id2));
  await wait(300);
  check(chatsWithId(bob, id2).length === 1, 'bob received it immediately, once');
  console.log('\n6) carol crashes (connection killed without closing properly)');
  const C = 'carol' + Date.now();
  const carol = await connect(C);
  carol.terminate(); // like a phone losing Wi-Fi or the app being killed
  await wait(300);
  const id3 = crypto.randomUUID();
  alice.send(chat(A, B, 'still working?', id3));
  await wait(300);
  check(chatsWithId(bob, id3).length === 1, 'alice and bob can still chat after carol crashed');

  console.log('\n7) a message to carol while she is gone is kept for her');
  const id4 = crypto.randomUUID();
  alice.send(chat(A, C, 'see this when you are back', id4));
  await wait(300);
  check(acksWithId(alice, id4).length === 1, 'server accepted the message for carol');
  const carolAgain = await connect(C);
  await wait(300);
  check(chatsWithId(carolAgain, id4).length === 1, 'carol got it as soon as she reconnected');
  carolAgain.close();
  alice.close();
  bob.close();
  console.log(failures === 0 ? '\nAll checks passed.' : '\n' + failures + ' check(s) failed.');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.log('Test crashed: ' + err.message + ' (is the server running?)');
  process.exit(1);
});
