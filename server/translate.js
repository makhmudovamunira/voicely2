import { config, LANGUAGES } from './config.js';

// Translation providers are tried in order until one succeeds.
// - google:   official Google Cloud Translation API (needs GOOGLE_TRANSLATE_API_KEY, 500k chars/month free)
// - gtx:      Google's free public endpoint (no key, may be rate limited)
// - mymemory: MyMemory free API (no key; set MYMEMORY_EMAIL for a higher daily limit)
// - mock:     for tests, returns "[lang] text"

const TIMEOUT_MS = 8000;

async function fetchJson(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const providers = {
  async google(text, target, source) {
    if (!config.translate.googleApiKey) throw new Error('no key');
    const body = { q: text, target, format: 'text' };
    if (source) body.source = source;
    const data = await fetchJson(
      `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(config.translate.googleApiKey)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    );
    const t = data?.data?.translations?.[0];
    return { text: decodeEntities(t.translatedText), detected: t.detectedSourceLanguage || source };
  },

  async gtx(text, target, source) {
    const url = new URL('https://translate.googleapis.com/translate_a/single');
    url.search = new URLSearchParams({ client: 'gtx', sl: source || 'auto', tl: target, dt: 't', q: text }).toString();
    const data = await fetchJson(url);
    const translated = data[0].map((part) => part[0]).join('');
    return { text: translated, detected: data[2] || source };
  },

  async mymemory(text, target, source) {
    if (!source) throw new Error('mymemory needs a source language');
    const params = new URLSearchParams({ q: text.slice(0, 500), langpair: `${source}|${target}` });
    if (config.translate.myMemoryEmail) params.set('de', config.translate.myMemoryEmail);
    const data = await fetchJson(`https://api.mymemory.translated.net/get?${params}`);
    if (Number(data.responseStatus) !== 200) throw new Error(data.responseDetails || 'mymemory error');
    return { text: decodeEntities(data.responseData.translatedText), detected: source };
  },

  async mock(text, target) {
    return { text: `[${target}] ${text}`, detected: null };
  },
};

function providerChain() {
  const p = config.translate.provider;
  if (p !== 'auto') return [p];
  const chain = [];
  if (config.translate.googleApiKey) chain.push('google');
  chain.push('gtx', 'mymemory');
  return chain;
}

function decodeEntities(s) {
  return String(s)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function normalizeLang(code) {
  if (!code) return null;
  const base = String(code).toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.includes(base) ? base : base;
}

/**
 * Translate text into `target`. `sourceHint` is the sender's language and is
 * used when a provider cannot auto-detect.
 * Returns { text, detected, ok } and never throws: on failure the original
 * text is returned with ok=false so the chat keeps working.
 */
export async function translate(text, target, sourceHint) {
  if (!text.trim()) return { text, detected: sourceHint, ok: true };
  let lastError;
  for (const name of providerChain()) {
    try {
      // Let auto-detecting providers detect; mymemory needs the hint.
      const source = name === 'mymemory' ? sourceHint : undefined;
      if (name === 'mymemory' && sourceHint === target) return { text, detected: sourceHint, ok: true };
      const result = await providers[name](text, target, source);
      return { text: result.text, detected: normalizeLang(result.detected) || sourceHint, ok: true };
    } catch (err) {
      lastError = err;
    }
  }
  console.warn(`[translate] all providers failed (${target}):`, lastError?.message);
  return { text, detected: sourceHint, ok: false };
}
