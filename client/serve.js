// client/serve.js - sends the chat page to a phone's browser (Person 3)
const fs = require('fs');
const path = require('path');

// Returns true if the request was for the chat page, false otherwise
function handleRequest(req, res) {
  if (req.method !== 'GET' || req.url.split('?')[0] !== '/') return false;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  return true;
}

module.exports = { handleRequest };
