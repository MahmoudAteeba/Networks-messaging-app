# features/

**Owners: Person 3 (Feature 1) and Person 4 (Feature 2)**

- Feature 1 (Person 3): user registration + persistent database storage (`accounts.js`)
- Feature 2 (Person 4): symmetric end-to-end encryption (`e2ee.js`)

## Registration and persistent storage (`accounts.js`)

- Database: SQLite through Node's built-in `node:sqlite`, file `features/chat.db` (not committed; `DB_FILE` can point elsewhere)
- Tables: `users(name, salt, hash)`, `tokens(token, name)`, `messages(id, sender, receiver, text, timestamp, delivered)`
- `POST /register` and `POST /login` take `{ username, password }` and return a random 32-byte `token`
- Passwords are never stored: only a random 16-byte salt and a scrypt hash; login compares with `timingSafeEqual`
- The phone sends `user` + `token` on the WebSocket, the SSE stream and every POST; without a valid token the server answers 401
- `GET /history` returns all of a user's messages, so the full history appears on a second device
- Messages are saved before the server ACKs them, so no accepted message is lost when the server restarts
- Known limits: tokens never expire; no HTTPS, so passwords cross the Wi-Fi unencrypted; one database file on the laptop; history is loaded all at once

## End-to-end encryption (`e2ee.js`)

- Uses `crypto-js` (AES encryption + HMAC-SHA256 integrity tag)
- Wire format inside `message.text`: `E2EE:<16-hex-hmac>:<aes-ciphertext>`
- Encryption and decryption run only on the clients; the server forwards and logs ciphertext without seeing the key or plaintext
- The shared key is typed on both phones (agreed in person) and is never sent to the server
- `crypto-js` is used because the browser's `crypto.subtle` only works on HTTPS or localhost, not on plain `http://` Wi-Fi addresses
- Known limits: the key is shared by hand; one key for AES and HMAC; `crypto-js` is no longer maintained and its passphrase key derivation is weak; the server still sees who talks to whom, when, and the message length
- Run tests: `npm run test:e2ee`
