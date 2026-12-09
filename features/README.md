# features/

**Owners: Person 3 (Feature 1) and Person 4 (Feature 2)**

- Feature 1 (Person 3): user registration + database storage (full message history)
- Feature 2 (Person 4): symmetric end-to-end encryption (`e2ee.js`)

## End-to-End Encryption (`e2ee.js`)

- Uses `crypto-js` (AES encryption + HMAC-SHA256 integrity tag)
- Wire format inside `message.text`: `E2EE:<16-hex-hmac>:<aes-ciphertext>`
- Encryption and decryption run only on the clients; the server forwards ciphertext without seeing the key or plaintext
- Works on plain `http://` LAN addresses on mobile browsers
- Run tests: `npm run test:e2ee`