// Speech recognisers sometimes turn noise, breathing or the other side's
// voice into stray numbers ("1", "2 3", "100"), single symbols or filler
// sounds ("hmm", "ээ"). Those must not be translated, spoken or written into
// the transcript. This file is shared by the server and the browser
// (client/src/phrase-filter.js is a copy: keep them identical).

// Sounds that are not words in any of the four languages.
const FILLERS = new Set([
  'hm', 'hmm', 'mm', 'mmm', 'uh', 'um', 'uhm', 'ah', 'eh', 'er', 'erm', 'ee', 'aa', 'xm',
  'э', 'ээ', 'эм', 'мм', 'ммм', 'хм',
]);

/**
 * In Uzbek and Turkish "bir" (one) is also the everyday word for "a"
 * ("bir oz", "bir şey"). Recognisers write it as the digit "1", which then
 * shows up in the translation as a stray number ("1 a little"). Put the word back.
 */
function restoreBir(text, lang) {
  if (lang !== 'uz' && lang !== 'tr') return text;
  return text.replace(/(^|\s)1(?=\s+\p{L})/gu, '$1bir');
}

/** Returns the cleaned phrase, or '' when it should be dropped. */
export function cleanPhrase(raw, lang) {
  let text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const letters = (text.match(/\p{L}/gu) || []).length;
  // No letters at all (only digits/punctuation), or a lone letter: noise.
  if (letters < 2) return '';
  // Mostly digits with a stray letter or two, e.g. "1 2 3 a".
  const digits = (text.match(/\p{N}/gu) || []).length;
  if (digits > letters * 2) return '';
  // Only filler sounds and loose numbers ("hmm", "ээ, мм", "hmm 2 3").
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length && words.every((w) => FILLERS.has(w) || /^\p{N}+$/u.test(w))) return '';
  text = restoreBir(text, lang);
  return text;
}

/** Remembers recent phrases per speaker to drop duplicates (some phones send a phrase twice). */
export function makeDeduper(windowMs = 4000) {
  const recent = new Map();
  return (speakerId, text) => {
    const key = `${speakerId}|${text.toLowerCase()}`;
    const now = Date.now();
    for (const [k, at] of recent) if (now - at > windowMs) recent.delete(k);
    if (recent.has(key)) return true;
    recent.set(key, now);
    return false;
  };
}

/**
 * Android Chrome (continuous recognition) has a long-standing bug: each new
 * final result repeats everything said before it ("salom", "salom qalaysan",
 * "salom qalaysan yaxshimisan"). Sent as is, the listener hears the start of
 * the sentence two or three times. This keeps only the new part.
 * Returns a function: final text -> the part to send ('' when nothing is new).
 */
export function makeCumulativeTrimmer(windowMs = 8000) {
  let last = '';
  let lastAt = 0;
  const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '').replace(/\s+/g, ' ').trim();
  return (text) => {
    const now = Date.now();
    const prev = now - lastAt < windowMs ? last : '';
    const a = norm(prev);
    const b = norm(text);
    lastAt = now;
    last = text;
    if (!a || !b) return text;
    if (a === b || a.startsWith(`${b} `)) return ''; // repeated, or an older shorter version
    if (b.startsWith(`${a} `)) {
      // Drop as many leading words as the previous result had.
      const n = a.split(' ').length;
      return text.trim().split(/\s+/).slice(n).join(' ');
    }
    return text;
  };
}
