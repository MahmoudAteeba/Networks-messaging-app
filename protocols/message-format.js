/**
 * message-format.js
 * -----------------
 * The SHARED message format of the app. Both protocols (A and B) use it,
 * so a message looks exactly the same no matter how it travels.
 *
 * Every message is a plain JavaScript object (sent as JSON text):
 *
 *   {
 *     "type":      "chat",          // kind of message: "chat", "ack" or "error"
 *     "id":        "3f9c...e1",     // unique id, made by whoever creates the message
 *     "from":      "alice",         // username of the sender
 *     "to":        "bob",           // username of the receiver
 *     "text":      "hello!",        // the message body
 *     "timestamp": 1765000000000    // creation time (milliseconds since 1970)
 *   }
 *
 * Message types:
 *   chat  - a real chat message from one user to another
 *   ack   - "I got your message" (carries the id of the message being acknowledged)
 *   error - "something was wrong with what you sent" (carries a reason)
 *
 * Why an "id" on every message?
 *   - ACKs refer to it, so the sender knows WHICH message arrived.
 *   - If the same id arrives twice, the receiver knows it is a duplicate.
 *
 * The two ACKs (rules for BOTH protocols):
 *   1. Server ACK:   phone sends a chat -> server answers {"type":"ack","id":<id>}
 *                    meaning "the server has your message". No ACK -> resend it.
 *   2. Receiver ACK: phone receives a chat -> phone sends {"type":"ack","id":<id>}
 *                    meaning "it reached me". The server keeps every chat until
 *                    the receiver ACKs it, and sends it again when the receiver
 *                    reconnects. This is what stops message LOSS when a phone
 *                    drops (e.g. airplane mode) before the server notices.
 *   Resending can create copies, so a phone shows a chat only if it has not
 *   already shown that id (but it still ACKs it). This stops DUPLICATES.
 */

const crypto = require('crypto');

// The allowed message types, in one place so nobody mistypes them.
const TYPES = {
  CHAT: 'chat',
  ACK: 'ack',
  ERROR: 'error',
};

// Longest chat text we accept (stops someone from sending huge messages).
const MAX_TEXT_LENGTH = 1000;

/** Make a new unique id, e.g. "1b4e28ba-2fa1-11d2-883f-0016d3cca427". */
function makeId() {
  return crypto.randomUUID();
}

/** Build a chat message from one user to another. */
function createChatMessage(from, to, text) {
  return {
    type: TYPES.CHAT,
    id: makeId(),
    from: from,
    to: to,
    text: text,
    timestamp: Date.now(),
  };
}

/** Build an ACK that says "message <id> was received". */
function createAck(id) {
  return {
    type: TYPES.ACK,
    id: id,
    timestamp: Date.now(),
  };
}

/** Build an error message. `id` is optional: the id of the message that caused it. */
function createError(reason, id) {
  return {
    type: TYPES.ERROR,
    id: id || null,
    reason: reason,
    timestamp: Date.now(),
  };
}

/**
 * Check that a message follows the format.
 * Returns null if the message is fine, or a short text explaining the problem.
 */
function validate(message) {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return 'Message must be a JSON object';
  }

  const allowedTypes = Object.values(TYPES);
  if (!allowedTypes.includes(message.type)) {
    return 'Unknown type "' + message.type + '" (allowed: ' + allowedTypes.join(', ') + ')';
  }

  // The id may only use letters, digits, "-" and "_" (max 100 characters).
  // This matters for Protocol B: an id with a line break inside would break the SSE format.
  if (typeof message.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(message.id)) {
    return 'Missing or invalid "id"';
  }

  // Extra checks that only apply to chat messages.
  // Note: we do not check "from" here, because the protocols always overwrite it
  // with the username of the connection (so nobody can pretend to be someone else).
  if (message.type === TYPES.CHAT) {
    if (typeof message.to !== 'string' || message.to.length === 0) {
      return 'Missing "to"';
    }
    if (typeof message.text !== 'string' || message.text.length === 0) {
      return 'Missing "text"';
    }
    if (message.text.length > MAX_TEXT_LENGTH) {
      return '"text" is longer than ' + MAX_TEXT_LENGTH + ' characters';
    }
    if (typeof message.timestamp !== 'number') {
      return '"timestamp" must be a number';
    }
  }

  return null; // no problems found
}

/**
 * ENCODE: turn a message object into text that can be sent on the network.
 * (This is the "encapsulation" step: our message goes inside the protocol's frame.)
 */
function encode(message) {
  return JSON.stringify(message);
}

/**
 * DECODE: turn received text back into a message object and check it.
 * Returns { message } when everything is OK, or { error } when it is not.
 * It never throws, so one bad message can never crash the server.
 */
function decode(rawText) {
  let message;
  try {
    message = JSON.parse(rawText);
  } catch (err) {
    return { error: 'Not valid JSON' };
  }

  const problem = validate(message);
  if (problem) {
    return { error: problem };
  }
  return { message: message };
}

module.exports = {
  TYPES,
  MAX_TEXT_LENGTH,
  makeId,
  createChatMessage,
  createAck,
  createError,
  validate,
  encode,
  decode,
};
