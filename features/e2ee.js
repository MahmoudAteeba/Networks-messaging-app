(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    const fs = require('fs');
    const CryptoJS = require('crypto-js');
    const api = factory(CryptoJS);

    api.handleRequest = function (req, res) {
      const urlPath = req.url.split('?')[0];
      if (req.method === 'GET' && urlPath === '/features/e2ee.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(fs.readFileSync(__filename));
        return true;
      }
      if (req.method === 'GET' && urlPath === '/features/crypto-js.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(fs.readFileSync(require.resolve('crypto-js/crypto-js')));
        return true;
      }
      return false;
    };

    module.exports = api;
  } else {
    root.E2EE = factory(root.CryptoJS);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (CryptoJS) {
  const PREFIX = 'E2EE:';

  function isEncrypted(text) {
    return typeof text === 'string' && text.startsWith(PREFIX);
  }

  function encrypt(plaintext, key) {
    if (!key) throw new Error('Key is required');
    const cipher = CryptoJS.AES.encrypt(plaintext, key).toString();
    const mac = CryptoJS.HmacSHA256(cipher, key).toString().slice(0, 16);
    return PREFIX + mac + ':' + cipher;
  }

  function decrypt(wireText, key) {
    if (!isEncrypted(wireText)) return { ok: true, text: wireText, encrypted: false };
    if (!key) return { ok: false, error: 'Missing key' };

    const body = wireText.slice(PREFIX.length);
    const sep = body.indexOf(':');
    if (sep !== 16) return { ok: false, error: 'Invalid format' };

    const mac = body.slice(0, sep);
    const cipher = body.slice(sep + 1);
    const expected = CryptoJS.HmacSHA256(cipher, key).toString().slice(0, 16);
    if (mac !== expected) return { ok: false, error: 'Wrong key or tampered message' };

    try {
      const text = CryptoJS.AES.decrypt(cipher, key).toString(CryptoJS.enc.Utf8);
      return { ok: true, text, encrypted: true };
    } catch (err) {
      return { ok: false, error: 'Decryption failed' };
    }
  }

  return { PREFIX, isEncrypted, encrypt, decrypt };
});