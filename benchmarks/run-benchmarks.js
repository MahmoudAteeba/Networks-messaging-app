const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const format = require('../protocols/message-format');
const e2ee = require('../features/e2ee');

const PORT = 3100;
const BASE = process.env.BASE_URL || 'http://127.0.0.1:' + PORT;
const WS_BASE = BASE.replace(/^http/, 'ws');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (n) => Number(n.toFixed(2));

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    count: sorted.length,
    avgMs: round(sum / sorted.length),
    minMs: round(sorted[0]),
    p50Ms: round(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: round(sorted[p95Idx]),
    maxMs: round(sorted[sorted.length - 1]),
  };
}

async function getMetrics() {
  const res = await fetch(BASE + '/metrics/data');
  return res.json();
}

async function startServer() {
  if (process.env.BASE_URL) return null;
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    // Test mode: no login and a throw-away in-memory database, so the
    // benchmark clients can connect and the real chat.db is not touched.
    env: { ...process.env, PORT: String(PORT), AUTH: 'off', DB_FILE: ':memory:' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(BASE + '/metrics/data');
      if (res.ok) return proc;
    } catch (err) {}
    await wait(100);
  }
  proc.kill();
  throw new Error('Server did not start in time');
}

function connectA(user) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_BASE + '/ws?user=' + encodeURIComponent(user));
    const waiters = new Map();

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'chat') {
        const receivedAt = process.hrtime.bigint();
        const cb = waiters.get(msg.id);
        if (cb) {
          waiters.delete(msg.id);
          cb({ msg, receivedAt });
        }
        ws.send(format.encode(format.createAck(msg.id)));
      }
    });

    ws.on('open', () => {
      resolve({
        waitFor(id) {
          return new Promise((res) => waiters.set(id, res));
        },
        send(msg) {
          ws.send(format.encode(msg));
          return Promise.resolve();
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', res);
            ws.close();
          });
        },
      });
    });

    ws.on('error', reject);
  });
}

function connectB(user) {
  return new Promise(async (resolve, reject) => {
    const controller = new AbortController();
    const waiters = new Map();
    let aliveTimer = null;

    try {
      const response = await fetch(BASE + '/sse/events?user=' + encodeURIComponent(user), {
        signal: controller.signal,
      });

      aliveTimer = setInterval(() => {
        fetch(BASE + '/sse/alive?user=' + encodeURIComponent(user), { method: 'POST' })
          .then((r) => r.text())
          .catch(() => {});
      }, 3000);
      aliveTimer.unref();

      const client = {
        waitFor(id) {
          return new Promise((res) => waiters.set(id, res));
        },
        async send(msg) {
          const res = await fetch(BASE + '/sse/send?user=' + encodeURIComponent(user), {
            method: 'POST',
            body: format.encode(msg),
          });
          await res.text();
        },
        async close() {
          clearInterval(aliveTimer);
          controller.abort();
          await wait(50);
        },
      };

      let ready = false;
      (async () => {
        let buf = '';
        const dec = new TextDecoder();
        try {
          for await (const chunk of response.body) {
            buf += dec.decode(chunk, { stream: true });
            if (!ready) {
              ready = true;
              resolve(client);
            }
            let end;
            while ((end = buf.indexOf('\n\n')) !== -1) {
              const block = buf.slice(0, end);
              buf = buf.slice(end + 2);
              const line = block.split('\n').find((l) => l.startsWith('data: '));
              if (!line) continue;
              const msg = JSON.parse(line.slice(6));
              if (msg.type === 'chat') {
                const receivedAt = process.hrtime.bigint();
                const cb = waiters.get(msg.id);
                if (cb) {
                  waiters.delete(msg.id);
                  cb({ msg, receivedAt });
                }
                fetch(BASE + '/sse/send?user=' + encodeURIComponent(user), {
                  method: 'POST',
                  body: format.encode(format.createAck(msg.id)),
                })
                  .then((r) => r.text())
                  .catch(() => {});
              }
            }
          }
        } catch (err) {
          if (!ready) reject(err);
        }
      })();
    } catch (err) {
      reject(err);
    }
  });
}

async function benchProtocol(proto, count) {
  const connect = proto === 'A' ? connectA : connectB;
  const senderName = 'p' + proto + '_sender_' + Date.now();
  const receiverName = 'p' + proto + '_recv_' + Date.now();
  const sender = await connect(senderName);
  const receiver = await connect(receiverName);

  for (let i = 0; i < 5; i++) {
    const m = format.createChatMessage(senderName, receiverName, 'warmup ' + i);
    const got = receiver.waitFor(m.id);
    await sender.send(m);
    await got;
  }
  await wait(100);

  const before = await getMetrics();
  const latencies = [];
  for (let i = 0; i < count; i++) {
    const text = 'Benchmark message #' + i + ' testing real-time delivery';
    const msg = format.createChatMessage(senderName, receiverName, text);
    const delivered = receiver.waitFor(msg.id);
    const t0 = process.hrtime.bigint();
    const sent = sender.send(msg);
    const { receivedAt } = await delivered;
    await sent;
    latencies.push(Number(receivedAt - t0) / 1e6);
  }
  await wait(150);
  const after = await getMetrics();

  const bytesDelta =
    (after.protocols[proto].bytesIn - before.protocols[proto].bytesIn) +
    (after.protocols[proto].bytesOut - before.protocols[proto].bytesOut);

  const burstMsgs = [];
  const burstWaiters = [];
  for (let i = 0; i < count; i++) {
    const msg = format.createChatMessage(senderName, receiverName, 'Burst #' + i + ' payload');
    burstMsgs.push(msg);
    burstWaiters.push(receiver.waitFor(msg.id));
  }
  const burstStart = process.hrtime.bigint();
  await Promise.all(burstMsgs.map((m) => sender.send(m)));
  await Promise.all(burstWaiters);
  const burstSec = Number(process.hrtime.bigint() - burstStart) / 1e9;

  await sender.close();
  await receiver.close();

  return {
    protocol: proto === 'A' ? 'Protocol A (WebSocket)' : 'Protocol B (HTTP + SSE)',
    messages: count,
    ...summarize(latencies),
    throughputMsgPerSec: round(count / burstSec),
    avgServerBytesPerMsg: round(bytesDelta / count),
  };
}

async function benchEncryption(count) {
  const key = 'csen503-benchmark-key';
  const senderName = 'enc_sender_' + Date.now();
  const receiverName = 'enc_recv_' + Date.now();
  const sender = await connectA(senderName);
  const receiver = await connectA(receiverName);

  for (let i = 0; i < 5; i++) {
    const m = format.createChatMessage(senderName, receiverName, e2ee.encrypt('warmup ' + i, key));
    const got = receiver.waitFor(m.id);
    await sender.send(m);
    const { msg } = await got;
    e2ee.decrypt(msg.text, key);
  }

  const plainLat = [];
  let plainBytes = 0;
  for (let i = 0; i < count; i++) {
    const text = 'CSEN 503 message payload for encryption comparison #' + i;
    const t0 = process.hrtime.bigint();
    const msg = format.createChatMessage(senderName, receiverName, text);
    plainBytes += Buffer.byteLength(format.encode(msg));
    const delivered = receiver.waitFor(msg.id);
    await sender.send(msg);
    await delivered;
    const t1 = process.hrtime.bigint();
    plainLat.push(Number(t1 - t0) / 1e6);
  }

  const encLat = [];
  let encBytes = 0;
  for (let i = 0; i < count; i++) {
    const text = 'CSEN 503 message payload for encryption comparison #' + i;
    const t0 = process.hrtime.bigint();
    const wire = e2ee.encrypt(text, key);
    const msg = format.createChatMessage(senderName, receiverName, wire);
    encBytes += Buffer.byteLength(format.encode(msg));
    const delivered = receiver.waitFor(msg.id);
    await sender.send(msg);
    const { msg: got } = await delivered;
    const dec = e2ee.decrypt(got.text, key);
    const t1 = process.hrtime.bigint();
    if (!dec.ok || dec.text !== text) throw new Error('E2EE decrypt mismatch');
    encLat.push(Number(t1 - t0) / 1e6);
  }

  await sender.close();
  await receiver.close();

  const plainStats = {
    mode: 'Unencrypted',
    ...summarize(plainLat),
    avgPayloadBytes: round(plainBytes / count),
  };
  const encStats = {
    mode: 'Encrypted (E2EE)',
    ...summarize(encLat),
    avgPayloadBytes: round(encBytes / count),
  };

  return {
    messages: count,
    unencrypted: plainStats,
    encrypted: encStats,
    latencyOverheadMs: round(encStats.avgMs - plainStats.avgMs),
    sizeOverheadBytes: round(encStats.avgPayloadBytes - plainStats.avgPayloadBytes),
    sizeOverheadPct: round(((encStats.avgPayloadBytes - plainStats.avgPayloadBytes) / plainStats.avgPayloadBytes) * 100),
  };
}

async function benchScalability(levels, msgsPerPair) {
  const rows = [];
  for (const totalClients of levels) {
    const pairs = totalClients / 2;
    const tag = 'scale_' + totalClients + '_' + Date.now() + '_';
    const clients = await Promise.all(
      Array.from({ length: totalClients }, (_, i) => connectA(tag + i))
    );

    const allLatencies = [];
    const start = process.hrtime.bigint();

    await Promise.all(
      Array.from({ length: pairs }, async (_, p) => {
        const sender = clients[p * 2];
        const receiver = clients[p * 2 + 1];
        const from = tag + (p * 2);
        const to = tag + (p * 2 + 1);
        for (let i = 0; i < msgsPerPair; i++) {
          const msg = format.createChatMessage(from, to, 'Scale msg ' + i);
          const delivered = receiver.waitFor(msg.id);
          const t0 = process.hrtime.bigint();
          await sender.send(msg);
          const { receivedAt } = await delivered;
          allLatencies.push(Number(receivedAt - t0) / 1e6);
        }
      })
    );

    const elapsedSec = Number(process.hrtime.bigint() - start) / 1e9;
    const totalMessages = pairs * msgsPerPair;
    const stats = summarize(allLatencies);

    rows.push({
      activeConnections: totalClients,
      totalMessages,
      deliveredPct: round((allLatencies.length / totalMessages) * 100),
      avgMs: stats.avgMs,
      p95Ms: stats.p95Ms,
      throughputMsgPerSec: round(allLatencies.length / elapsedSec),
    });

    await Promise.all(clients.map((c) => c.close()));
    await wait(150);
  }
  return rows;
}

function buildMarkdown(results) {
  const pA = results.protocolComparison.protocolA;
  const pB = results.protocolComparison.protocolB;
  const u = results.encryptionComparison.unencrypted;
  const e = results.encryptionComparison.encrypted;
  const enc = results.encryptionComparison;

  const lines = [
    '# Benchmark Results',
    '',
    '- Target: `' + results.target + '` | Node: `' + results.nodeVersion + '` | Run at: `' + results.timestamp + '`',
    '',
    '## 1. Latency & Protocol Comparison (100 messages)',
    '',
    '| Protocol | Avg Latency (ms) | Min (ms) | P95 (ms) | Throughput (msgs/s) | Avg Server Bytes/Msg |',
    '|---|---:|---:|---:|---:|---:|',
    `| ${pA.protocol} | ${pA.avgMs} | ${pA.minMs} | ${pA.p95Ms} | ${pA.throughputMsgPerSec} | ${pA.avgServerBytesPerMsg} |`,
    `| ${pB.protocol} | ${pB.avgMs} | ${pB.minMs} | ${pB.p95Ms} | ${pB.throughputMsgPerSec} | ${pB.avgServerBytesPerMsg} |`,
    '',
    '## 2. Additional Feature Comparison: Unencrypted vs. E2EE (100 messages, Protocol A)',
    '',
    '| Mode | Avg Latency (ms) | P95 (ms) | Avg Payload Size (bytes) |',
    '|---|---:|---:|---:|',
    `| ${u.mode} | ${u.avgMs} | ${u.p95Ms} | ${u.avgPayloadBytes} |`,
    `| ${e.mode} | ${e.avgMs} | ${e.p95Ms} | ${e.avgPayloadBytes} |`,
    '',
    `- E2EE latency overhead: **+${enc.latencyOverheadMs} ms** per message (encrypt + transmit + decrypt)`,
    `- E2EE payload size overhead: **+${enc.sizeOverheadBytes} bytes (+${enc.sizeOverheadPct}%)**`,
    '',
    '## 3. Scalability (Simultaneous Protocol A Connections)',
    '',
    '| Active Connections | Total Messages | Delivered (%) | Avg Latency (ms) | P95 (ms) | Throughput (msgs/s) |',
    '|---:|---:|---:|---:|---:|---:|',
    ...results.scalability.map(
      (r) => `| ${r.activeConnections} | ${r.totalMessages} | ${r.deliveredPct}% | ${r.avgMs} | ${r.p95Ms} | ${r.throughputMsgPerSec} |`
    ),
    '',
  ];
  return lines.join('\n');
}

async function main() {
  const proc = await startServer();
  try {
    console.log('Running Protocol A (WebSocket) benchmark...');
    const protocolA = await benchProtocol('A', 100);
    console.log('Running Protocol B (HTTP + SSE) benchmark...');
    const protocolB = await benchProtocol('B', 100);

    console.log('Running Unencrypted vs. E2EE benchmark...');
    const encryptionComparison = await benchEncryption(100);

    console.log('Running Scalability benchmark (4, 10, 20, 50 connections)...');
    const scalability = await benchScalability([4, 10, 20, 50], 10);

    const results = {
      timestamp: new Date().toISOString(),
      target: BASE,
      nodeVersion: process.version,
      protocolComparison: { protocolA, protocolB },
      encryptionComparison,
      scalability,
    };

    const md = buildMarkdown(results);
    fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(results, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(__dirname, 'results.md'), md, 'utf8');

    console.log('\n' + md);
    console.log('Saved benchmarks/results.json and benchmarks/results.md');
  } finally {
    if (proc) proc.kill();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Benchmark failed:', err.message);
  process.exit(1);
});
