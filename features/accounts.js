// features/accounts.js - user registration + database storage (Person 3)
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite'); // SQLite is built into Node

const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'chat.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, salt TEXT, hash TEXT);
  CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, sender TEXT, receiver TEXT,
    text TEXT, timestamp INTEGER, delivered INTEGER DEFAULT 0);
`);

// Passwords are never stored: only a salted scrypt hash
const hashOf = (password, salt) => crypto.scryptSync(password, salt, 64);
const findUser = (name) => db.prepare('SELECT * FROM users WHERE name = ?').get(name);
const userExists = (name) => Boolean(findUser(name));

// A token proves "I already logged in as this user"
const tokenIsValid = (name, token) =>
  Boolean(db.prepare('SELECT 1 FROM tokens WHERE token = ? AND name = ?').get(token || '', name || ''));

// Returns false if this id was already saved (a resend)
function saveMessage(m) {
  return db.prepare('INSERT OR IGNORE INTO messages (id, sender, receiver, text, timestamp) VALUES (?, ?, ?, ?, ?)')
    .run(m.id, m.from, m.to, m.text, m.timestamp).changes === 1;
}

const toMessage = (r) => ({ type: 'chat', id: r.id, from: r.sender, to: r.receiver, text: r.text, timestamp: r.timestamp });

// Messages the receiver has not ACKed yet
const pendingFor = (name) =>
  db.prepare('SELECT * FROM messages WHERE receiver = ? AND delivered = 0 ORDER BY rowid').all(name).map(toMessage);

const markDelivered = (id, name) =>
  db.prepare('UPDATE messages SET delivered = 1 WHERE id = ? AND receiver = ?').run(id, name);

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

// Handles POST /register, POST /login and GET /history. Returns true if handled.
function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/history') {
    const name = url.searchParams.get('user');
    if (!tokenIsValid(name, url.searchParams.get('token'))) {
      sendJson(res, 401, { error: 'Please log in again' });
    } else {
      sendJson(res, 200, db.prepare('SELECT * FROM messages WHERE sender = ? OR receiver = ? ORDER BY rowid')
        .all(name, name).map(toMessage));
    }
    return true;
  }

  if (req.method !== 'POST' || (url.pathname !== '/register' && url.pathname !== '/login')) return false;

  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => { body += chunk; if (body.length > 1000) req.destroy(); });
  req.on('end', () => {
    let data;
    try { data = JSON.parse(body); } catch (err) { data = null; }
    const { username, password } = data || {};
    if (typeof username !== 'string' || !/^[a-z0-9_]{1,20}$/.test(username) ||
        typeof password !== 'string' || password.length < 6) {
      return sendJson(res, 400, { error: 'Name: letters, digits or _. Password: at least 6 characters.' });
    }
    const user = findUser(username);
    if (url.pathname === '/register') {
      if (user) return sendJson(res, 409, { error: 'That name is taken' });
      const salt = crypto.randomBytes(16).toString('hex');
      db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(username, salt, hashOf(password, salt).toString('hex'));
    } else if (!user || !crypto.timingSafeEqual(Buffer.from(user.hash, 'hex'), hashOf(password, user.salt))) {
      return sendJson(res, 401, { error: 'Wrong name or password' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO tokens VALUES (?, ?)').run(token, username);
    sendJson(res, 200, { token });
  });
  return true;
}

module.exports = { handleRequest, userExists, tokenIsValid, saveMessage, pendingFor, markDelivered };
