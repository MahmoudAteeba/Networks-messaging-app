# server/

**Owner: Person 1 - Server & transport**

- Node.js server that accepts many phone clients at once
- Message IDs + ACKs (no loss, no duplication)
- Offline message queue, delivered on reconnect
- Graceful handling of closed sockets
- Live metrics (active connections, message rates) - written by Person 2
