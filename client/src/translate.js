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

/** Returns the translated text, or null if no service worked. */
export async function translateInBrowser(text, target, source) {
  for (const fn of [googleFree, microsoftFree]) {
    try {
      const out = await fn(text, target, source);
      if (out && out.trim()) return out;
    } catch { /* try the next one */ }
  }
  return null;
}
