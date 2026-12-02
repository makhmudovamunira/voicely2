import { config, LANGUAGES } from './config.js';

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
  if (config.translate.azureKey) chain.push('azure');
  chain.push('microsoft', 'gtx', 'mymemory');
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
  const chain = providerChain();
  for (const name of chain) {
    // Skip a provider that just failed (unless it is the last resort), so calls stay fast.
    if ((downUntil.get(name) || 0) > Date.now() && name !== chain[chain.length - 1]) continue;
    try {
      // Let auto-detecting providers detect; mymemory needs the hint.
      const source = name === 'mymemory' ? sourceHint : undefined;
      if (name === 'mymemory' && sourceHint === target) return { text, detected: sourceHint, ok: true };
      const result = await providers[name](text, target, source);
      if (!result?.text) throw new Error('empty translation');
      providerStatus[name] = { ok: true, at: new Date().toISOString() };
      downUntil.delete(name);
      return { text: result.text, detected: normalizeLang(result.detected) || sourceHint, ok: true, provider: name };
    } catch (err) {
      lastError = err;
      providerStatus[name] = { ok: false, error: String(err.message).slice(0, 120), at: new Date().toISOString() };
      downUntil.set(name, Date.now() + 60 * 1000);
      console.warn(`[translate] ${name} failed: ${err.message}`);
    }
  }
  console.warn(`[translate] all providers failed (${target}):`, lastError?.message);
  return { text, detected: sourceHint, ok: false };
}

/** Try every provider once with a sample phrase (for /api/diag). */
export async function diagnose() {
  const results = {};
  for (const name of providerChain()) {
    const started = Date.now();
    try {
      const source = name === 'mymemory' ? 'uz' : undefined;
      const r = await providers[name]('Salom, qalaysan?', 'en', source);
      results[name] = { ok: true, sample: r.text, ms: Date.now() - started };
    } catch (err) {
      results[name] = { ok: false, error: String(err.message).slice(0, 160), ms: Date.now() - started };
    }
  }
  return results;
}
