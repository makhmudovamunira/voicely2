// Speech recognisers sometimes turn noise, breathing or the other side's
// voice into stray numbers ("1", "2 3", "100") or single symbols. Those must
// not be translated, spoken or written into the transcript.

/** Returns the cleaned phrase, or '' when it should be dropped. */
export function cleanPhrase(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const letters = (text.match(/\p{L}/gu) || []).length;
  // No letters at all (only digits/punctuation), or a lone letter: noise.
  if (letters < 2) return '';
  // Mostly digits with a stray letter or two, e.g. "1 2 3 a".
  const digits = (text.match(/\p{N}/gu) || []).length;
  if (digits > letters * 2) return '';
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
