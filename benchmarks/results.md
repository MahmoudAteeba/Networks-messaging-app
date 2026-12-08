# Benchmark Results

- Target: `http://127.0.0.1:3100` | Node: `v26.14.0` | Run at: `2026-12-08T15:30:10.949Z`

## 1. Latency & Protocol Comparison (100 messages)

| Protocol | Avg Latency (ms) | Min (ms) | P95 (ms) | Throughput (msgs/s) | Avg Server Bytes/Msg |
|---|---:|---:|---:|---:|---:|
| Protocol A (WebSocket) | 0.09 | 0.04 | 0.18 | 19198.28 | 577.8 |
| Protocol B (HTTP + SSE) | 0.6 | 0.28 | 0.94 | 2181.41 | 638.8 |

## 2. Additional Feature Comparison: Unencrypted vs. E2EE (100 messages, Protocol A)

| Mode | Avg Latency (ms) | P95 (ms) | Avg Payload Size (bytes) |
|---|---:|---:|---:|
| Unencrypted | 0.09 | 0.16 | 212.9 |
| Encrypted (E2EE) | 0.35 | 0.53 | 289 |

- E2EE latency overhead: **+0.26 ms** per message (encrypt + transmit + decrypt)
- E2EE payload size overhead: **+76.1 bytes (+35.74%)**

## 3. Scalability (Simultaneous Protocol A Connections)

| Active Connections | Total Messages | Delivered (%) | Avg Latency (ms) | P95 (ms) | Throughput (msgs/s) |
|---:|---:|---:|---:|---:|---:|
| 4 | 20 | 100% | 0.1 | 0.23 | 15118.3 |
| 10 | 50 | 100% | 0.2 | 0.4 | 21361.13 |
| 20 | 100 | 100% | 0.49 | 1.22 | 19046.53 |
| 50 | 250 | 100% | 0.69 | 0.86 | 32641.34 |
