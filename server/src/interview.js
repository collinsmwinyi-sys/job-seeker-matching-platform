'use strict';
/**
 * Server-side scoring for Introduction Interview Part 1.
 *
 * The server NEVER trusts a client-posted score, summary or keyword list:
 * all three are computed here, deterministically, from the submitted thread
 * text alone. The heuristic is deliberately simple and transparent:
 *
 *   score = completeness (up to 40) + answer depth (up to 35)
 *         + vocabulary signal (up to 25), capped at 100.
 *
 * Thread entries may be in either shape the clients use:
 *   { from: 'seeker'|'interviewer', text }  or  { question, answer }.
 * Only the seeker's own answers are scored.
 */

const STOPWORDS = new Set((
  'the a an and or but if then else for to of in on at by with from as is am are was were be been being ' +
  'i me my we our you your he she it its they them their this that these those have has had do does did ' +
  'will would can could should may might not no yes so very just also about into over under more most other ' +
  'some any than too when where which who whom what how all each many much own same only out up down off again once here there'
).split(/\s+/));

// Recognised work vocabulary: mentioning these counts as a vocabulary
// signal and they are preferred when extracting keywords.
const LEXICON = [
  'javascript', 'node', 'nodejs', 'react', 'python', 'java', 'php', 'sql', 'api', 'apis',
  'retail', 'sales', 'customer', 'customers', 'stock', 'inventory', 'management', 'manager',
  'team', 'leadership', 'mentoring', 'teaching', 'training', 'design', 'marketing', 'social media',
  'accounting', 'finance', 'bookkeeping', 'driving', 'driver', 'logistics', 'delivery',
  'healthcare', 'nursing', 'care', 'community', 'volunteering', 'volunteer', 'counselling',
  'communication', 'testing', 'support', 'operations', 'supervision', 'cashier', 'hospitality',
  'cooking', 'chef', 'education', 'data', 'analysis', 'excel', 'security', 'cleaning'
];

function answerTexts(thread) {
  if (!Array.isArray(thread)) return [];
  const out = [];
  for (const m of thread) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.answer === 'string' && m.answer.trim()) { out.push(m.answer.trim()); continue; }
    const from = String(m.from || m.role || m.side || '').toLowerCase();
    if (typeof m.text === 'string' && m.text.trim() &&
        (from === 'seeker' || from === 'user' || from === 'candidate' || from === '')) {
      // Entries with no explicit sender in {question,answer}-less threads are
      // only counted when they are not marked as the interviewer's.
      if (from !== '') out.push(m.text.trim());
      else if (typeof m.question !== 'string') out.push(m.text.trim());
    }
  }
  return out;
}

function tokenise(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/).filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

function scorePart1(thread) {
  const answers = answerTexts(thread);
  const allText = answers.join(' ');
  const words = allText ? allText.split(/\s+/).filter(Boolean) : [];
  const tokens = tokenise(allText);

  // Completeness: up to 5 substantive answers.
  const completeness = Math.min(40, answers.length * 8);
  // Depth: total answer length, full marks at ~200 words.
  const depth = Math.min(35, Math.round((words.length / 200) * 35));
  // Vocabulary: recognised work terms mentioned.
  const lower = ' ' + allText.toLowerCase() + ' ';
  const lexHits = LEXICON.filter(t => lower.includes(' ' + t) || lower.includes(t + ' ') || lower.includes(t + 's'));
  const vocab = Math.min(25, lexHits.length * 5);

  const score = Math.min(100, completeness + depth + vocab);

  // Keywords: lexicon hits first, then most frequent remaining tokens.
  const freq = new Map();
  for (const t of tokens) freq.set(t, (freq.get(t) || 0) + 1);
  const frequent = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([w]) => w).filter(w => !lexHits.includes(w));
  const keywords = [...new Set([...lexHits, ...frequent])].slice(0, 12);

  const summary = answers.length
    ? `Server-scored introduction interview: ${answers.length} answer${answers.length === 1 ? '' : 's'}, ${words.length} words. Top topics: ${keywords.slice(0, 5).join(', ') || 'none identified'}.`
    : 'Server-scored introduction interview: no answers submitted.';

  return { score, keywords, summary };
}

module.exports = { scorePart1, answerTexts };
