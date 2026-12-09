# benchmarks/

**Owner: Person 4 - Performance evaluation**

## How to run

- Local run (auto-starts `server/server.js` on port 3100): `npm run benchmark`
- Against a remote server on Wi-Fi: `BASE_URL=http://<server-ip>:3000 node benchmarks/run-benchmarks.js`
- Output files: `benchmarks/results.json` and `benchmarks/results.md`

## Metrics measured

- **Latency & Protocol comparison:** Protocol A (WebSocket) vs. Protocol B (HTTP POST + SSE) end-to-end latency, throughput, and server bytes per message
- **Additional-feature comparison:** Unencrypted vs. E2EE (AES + HMAC-SHA256) end-to-end latency and payload size overhead
- **Scalability:** 4, 10, 20, and 50 simultaneous active connections