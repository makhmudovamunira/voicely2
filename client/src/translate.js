// Fallback translation in the listener's own browser, used only when the
// server could not translate (for example when a free service blocks the
// server's data-centre IP but not ordinary home/mobile connections).

const TIMEOUT_MS = 6000;

async function googleFree(text, target, source) {
  const params = new URLSearchParams({ client: 'gtx', sl: source || 'auto', tl: target, dt: 't', q: text });
  const res = await fetch(`https://translate.googleapis.com/translate_a/single?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`google ${res.status}`);
  const data = await res.json();
  return data[0].map((part) => part[0]).join('');
}

let msToken = null;
let msTokenAt = 0;
async function microsoftFree(text, target, source) {
  if (!msToken || Date.now() - msTokenAt > 8 * 60 * 1000) {
    const auth = await fetch('https://edge.microsoft.com/translate/auth', { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!auth.ok) throw new Error(`ms auth ${auth.status}`);
    msToken = (await auth.text()).trim();
    msTokenAt = Date.now();
  }
  const params = new URLSearchParams({ 'api-version': '3.0', to: target });
  if (source) params.set('from', source);
  const res = await fetch(`https://api-edge.cognitive.microsofttranslator.com/translate?${params}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${msToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ Text: text }]),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) { msToken = null; throw new Error(`ms ${res.status}`); }
  const data = await res.json();
  return data[0].translations[0].text;
}

const bare = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** A "translation" that is just the input again (several words, different languages). */
export function looksUntranslated(input, output, source, target) {
  if (!source || source === target) return false;
  const a = bare(input);
  return a.split(' ').length >= 2 && a === bare(output);
}

/** Returns the translated text, or null if no service worked. */
export async function translateInBrowser(text, target, source) {
  for (const fn of [googleFree, microsoftFree]) {
    try {
      const out = await fn(text, target, source);
      if (out && out.trim() && !looksUntranslated(text, out, source, target)) return out;
    } catch { /* try the next one */ }
  }
  return null;
}

/**
 * Decide what a listener hears for a phrase from the server.
 * Returns { line, speak }: `line` is shown in the transcript and `speak` is
 * { text, lang } to play, or null. Words are only ever spoken with a voice of
 * the language they are in: if neither the server nor this browser could
 * translate, the original is shown but not spoken.
 */
export async function resolvePhrase(payload, translateFn = translateInBrowser) {
  if (payload.mine) return { line: payload, speak: null };
  if (!payload.translationFailed) return { line: payload, speak: { text: payload.text, lang: payload.lang } };
  const translated = await translateFn(payload.original, payload.lang, payload.originalLang);
  if (!translated) return { line: { ...payload, text: payload.original, failedTranslation: true }, speak: null };
  return {
    line: { ...payload, text: translated, translated: true, translationFailed: false },
    speak: { text: translated, lang: payload.lang },
  };
}
