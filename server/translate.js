import { config } from './config.js';

// Translation providers are tried in order until one succeeds.
// - google:   official Google Cloud Translation API (needs GOOGLE_TRANSLATE_API_KEY, 500k chars/month free)
// - azure:    official Azure AI Translator (needs AZURE_TRANSLATOR_KEY, 2M chars/month free)
// - microsoft: Microsoft Edge's free translator (no key, unofficial)
// - gtx:      Google's free public endpoint (no key, may be rate limited)
// - mymemory: MyMemory free API (no key; set MYMEMORY_EMAIL for a higher daily limit)
// - mock:     for tests, returns "[lang] text"

const TIMEOUT_MS = 8000;

async function fetchJson(url, options = {}) {
  const res = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Last result of every provider, for /api/diag.
export const providerStatus = {};
const downUntil = new Map();

let edgeToken = null;
let edgeTokenAt = 0;
async function edgeAuth() {
  if (edgeToken && Date.now() - edgeTokenAt < 8 * 60 * 1000) return edgeToken;
  const res = await fetch('https://edge.microsoft.com/translate/auth', {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`edge auth HTTP ${res.status}`);
  edgeToken = (await res.text()).trim();
  edgeTokenAt = Date.now();
  return edgeToken;
}

async function microsoftTranslate(text, target, source, headers, host) {
  const params = new URLSearchParams({ 'api-version': '3.0', to: target });
  if (source) params.set('from', source);
  const data = await fetchJson(`https://${host}/translate?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify([{ Text: text }]),
  });
  const item = data[0];
  return { text: item.translations[0].text, detected: item.detectedLanguage?.language || source };
}

const providers = {
  async azure(text, target, source) {
    if (!config.translate.azureKey) throw new Error('no key');
    return microsoftTranslate(text, target, source, {
      'Ocp-Apim-Subscription-Key': config.translate.azureKey,
      'Ocp-Apim-Subscription-Region': config.translate.azureRegion,
    }, 'api.cognitive.microsofttranslator.com');
  },

  async microsoft(text, target, source) {
    const token = await edgeAuth();
    try {
      return await microsoftTranslate(text, target, source, { Authorization: `Bearer ${token}` }, 'api-edge.cognitive.microsofttranslator.com');
    } catch (err) {
      edgeToken = null; // token may have expired
      throw err;
    }
  },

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
    if (Number(data.responseStatus) !== 200 || /MYMEMORY WARNING/i.test(data.responseData?.translatedText || '')) {
      throw new Error(data.responseDetails || 'mymemory error');
    }
    const out = decodeEntities(data.responseData.translatedText);
    // MyMemory may answer from its translation memory with a loosely matching
    // sentence from someone else's text: extra words and numbers that were never said.
    const match = Number(data.responseData.match);
    if (Number.isFinite(match) && match > 0 && match < 0.5) throw new Error(`mymemory weak match ${match}`);
    if (addsNumbers(text, out)) throw new Error('mymemory added numbers');
    return { text: out, detected: source };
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
  if (config.translate.azureKey) chain.push('azure');
  chain.push('microsoft', 'gtx', 'mymemory');
  return chain;
}

/** True when the translation contains numbers that the original did not have. */
export function addsNumbers(input, output) {
  const nums = (s) => new Set(String(s).match(/\d+/g) || []);
  const before = nums(input);
  return [...nums(output)].some((n) => !before.has(n));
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
  return base || null;
}

// Lowercased letters/digits only, to compare a "translation" with its input.
function bare(s) {
  return String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Free services sometimes "succeed" but hand back the input unchanged (MyMemory
 * does this for pairs it does not know). Speaking that text with the listener's
 * voice is exactly the "I hear Uzbek instead of English" bug, so such a result
 * counts as a failure. One-word phrases are allowed through: names and words
 * like "OK" are legitimately the same in every language.
 */
export function looksUntranslated(input, output, source, target) {
  if (!source || source === target) return false;
  const a = bare(input);
  return a.split(' ').length >= 2 && a === bare(output);
}

/**
 * Translate text into `target`. `sourceHint` is the sender's language and is
 * used when a provider cannot auto-detect. With `strict` the source language is
 * known for sure (speech recognised in the speaker's language) and is passed to
 * every provider instead of letting it guess: short Uzbek phrases are easily
 * auto-detected as Turkish or English, which made the provider return the
 * Uzbek words unchanged.
 * Returns { text, detected, ok } and never throws: on failure the original
 * text is returned with ok=false so the chat keeps working.
 */
export async function translate(text, target, sourceHint, { strict = false } = {}) {
  if (!text.trim()) return { text, detected: sourceHint, ok: true };
  if (strict && sourceHint === target) return { text, detected: sourceHint, ok: true };
  let lastError;
  const chain = providerChain();
  for (const name of chain) {
    // Skip a provider that just failed (unless it is the last resort), so calls stay fast.
    if ((downUntil.get(name) || 0) > Date.now() && name !== chain[chain.length - 1]) continue;
    try {
      // Let auto-detecting providers detect unless the source is known; mymemory always needs it.
      const source = strict || name === 'mymemory' ? sourceHint : undefined;
      if (name === 'mymemory' && sourceHint === target) return { text, detected: sourceHint, ok: true };
      const result = await providers[name](text, target, source);
      if (!result?.text) throw new Error('empty translation');
      const detected = strict ? sourceHint : normalizeLang(result.detected) || sourceHint;
      if (name !== 'mock' && looksUntranslated(text, result.text, detected, target)) {
        throw Object.assign(new Error('returned the text untranslated'), { keepUp: true });
      }
      providerStatus[name] = { ok: true, at: new Date().toISOString() };
      downUntil.delete(name);
      return { text: result.text, detected, ok: true, provider: name };
    } catch (err) {
      lastError = err;
      providerStatus[name] = { ok: false, error: String(err.message).slice(0, 120), at: new Date().toISOString() };
      // A provider that answered (just badly, for this phrase) is not down.
      if (!err.keepUp) downUntil.set(name, Date.now() + 60 * 1000);
      console.warn(`[translate] ${name} failed: ${err.message}`);
    }
  }
  console.warn(`[translate] all providers failed (${target}):`, lastError?.message);
  return { text, detected: sourceHint, ok: false };
}

/** Forget which providers recently failed (used by tests). */
export function resetProviderState() {
  downUntil.clear();
  edgeToken = null;
  for (const k of Object.keys(providerStatus)) delete providerStatus[k];
}

/** Try every provider once with a sample phrase, the way calls use them (for /api/diag). */
export async function diagnose() {
  const results = {};
  const sample = 'Salom, qalaysan?';
  for (const name of providerChain()) {
    const started = Date.now();
    try {
      const r = await providers[name](sample, 'en', 'uz');
      const ok = name === 'mock' || !looksUntranslated(sample, r.text, 'uz', 'en');
      results[name] = { ok, sample: r.text, ...(ok ? {} : { error: 'returned the text untranslated' }), ms: Date.now() - started };
    } catch (err) {
      results[name] = { ok: false, error: String(err.message).slice(0, 160), ms: Date.now() - started };
    }
  }
  return results;
}
