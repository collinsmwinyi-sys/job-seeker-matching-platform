'use strict';
/**
 * Anti-bypass filter for the in-platform employer interview chat.
 *
 * Every chat message (either side) is scanned before delivery. Anything that
 * looks like private contact information is blocked: emails, phone numbers
 * (including spaced/dashed digit strings), URLs, social handles/names,
 * payment references, and disguised forms ("name at gmail dot com",
 * spelled-out digits). A blocked message is NOT delivered; a redacted copy
 * is kept for the admin, and the sender's strike count rises. At 3 strikes
 * the chat is paused (enforced by the chat routes, not here).
 */
const SPELLED = 'zero|one|two|three|four|five|six|seven|eight|nine|oh';

const PATTERNS = [
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,                                   // email
  /\b[a-z0-9._%+-]+\s*(?:at|@)\s*(?:gmail|yahoo|hotmail|outlook|icloud)\s*(?:dot|\.)\s*com\b/gi, // disguised email
  /(?:https?:\/\/|www\.)\S+/gi,                                                // URLs
  /\+?\d[\d\s\-()]{6,}\d/g,                                                    // phone-like digit runs
  new RegExp(`\\b(?:${SPELLED})(?:[\\s,]+(?:${SPELLED})){3,}\\b`, 'gi'),       // spelled-out digits
  /@[a-z0-9_]{2,}/g,                                                           // @handles
  /\b(?:whatsapp|telegram|instagram|facebook|signal|snapchat|tiktok|twitter)\b/gi, // social names
  /\b(?:m-?pesa|paypal|paybill|till\s*(?:no|number)|send\s*money)\b/gi         // payment references
];

function scanMessage(text) {
  const original = String(text || '');
  let blocked = false;
  let redacted = original;
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    if (re.test(original)) blocked = true;
    re.lastIndex = 0;
    redacted = redacted.replace(re, '[removed]');
  }
  return { blocked, redacted };
}

module.exports = { scanMessage };
