const e2ee = require('./e2ee');
const format = require('../protocols/message-format');

let failures = 0;
function check(ok, label) {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label);
  if (!ok) failures++;
}

const key = 'csen503-secret';
const sample = 'Hello! \u0645\u0631\u062d\u0628\u0627 "quotes" {braces}\nline 2';

const wire = e2ee.encrypt(sample, key);
check(e2ee.isEncrypted(wire), 'encrypted text has E2EE: prefix');
check(!wire.includes('Hello') && !wire.includes('\u0645\u0631\u062d\u0628\u0627'), 'plaintext is hidden');

const dec = e2ee.decrypt(wire, key);
check(dec.ok && dec.text === sample, 'decrypt restores exact text');

const c1 = e2ee.encrypt('same text', key);
const c2 = e2ee.encrypt('same text', key);
check(c1 !== c2, 'same message produces different ciphertext each time');

check(!e2ee.decrypt(wire, 'wrong-key').ok, 'wrong key is rejected');

const tampered = wire.slice(0, -4) + (wire.endsWith('AAAA') ? 'BBBB' : 'AAAA');
check(!e2ee.decrypt(tampered, key).ok, 'tampered message is rejected');

const msg = format.createChatMessage('alice', 'bob', wire);
check(format.validate(msg) === null, 'encrypted message passes shared format validation');

console.log(failures === 0 ? '\nAll E2EE checks passed.' : '\n' + failures + ' check(s) failed.');
process.exit(failures === 0 ? 0 : 1);