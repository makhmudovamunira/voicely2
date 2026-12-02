import crypto from 'node:crypto';
import WebSocket from 'ws';
import { config } from './config.js';

// Text-to-speech, so a listener hears each phrase in their own language.
// Providers, tried in order:
// - azure: Azure AI Speech (AZURE_SPEECH_KEY + AZURE_SPEECH_REGION). Free tier: 500k characters/month. Most reliable.
// - edge:  Microsoft Edge "Read aloud" voices. Free, no key, same neural voices (Uzbek included),
//          but unofficial: Microsoft may change or limit it at any time.
// If every provider fails the browser speaks with its own voices instead.

export const VOICES = {
  uz: { female: 'uz-UZ-MadinaNeural', male: 'uz-UZ-SardorNeural' },
  ru: { female: 'ru-RU-SvetlanaNeural', male: 'ru-RU-DmitryNeural' },
  en: { female: 'en-US-AriaNeural', male: 'en-US-GuyNeural' },
  tr: { female: 'tr-TR-EmelNeural', male: 'tr-TR-AhmetNeural' },
};

const LOCALES = { uz: 'uz-UZ', ru: 'ru-RU', en: 'en-US', tr: 'tr-TR' };
const MAX_CHARS = 1000;
const TIMEOUT_MS = 10000;

function escapeXml(s) {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function ssml(text, lang, voice) {
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${LOCALES[lang]}'>`
    + `<voice name='${voice}'><prosody rate='+5%'>${escapeXml(text)}</prosody></voice></speak>`;
}

// ---------- Azure ----------
async function azure(text, lang, voice) {
  if (!config.tts.azureKey) throw new Error('no azure key');
  const res = await fetch(`https://${config.tts.azureRegion}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': config.tts.azureKey,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'voicely',
    },
    body: ssml(text, lang, voice),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`azure HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// ---------- Edge read-aloud ----------
const EDGE_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_VERSION = '130.0.2849.68';

function secMsGec() {
  let ticks = BigInt(Math.floor(Date.now() / 1000)) + 11644473600n;
  ticks -= ticks % 300n;
  ticks *= 10000000n;
  return crypto.createHash('sha256').update(`${ticks}${EDGE_TOKEN}`, 'ascii').digest('hex').toUpperCase();
}

function edge(text, lang, voice) {
  return new Promise((resolve, reject) => {
    const connId = crypto.randomUUID().replace(/-/g, '');
    const url = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
      + `?TrustedClientToken=${EDGE_TOKEN}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=1-${EDGE_VERSION}&ConnectionId=${connId}`;
    const ws = new WebSocket(url, {
      headers: {
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_VERSION.split('.')[0]}.0.0.0 Safari/537.36 Edg/${EDGE_VERSION.split('.')[0]}.0.0.0`,
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const chunks = [];
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('edge timeout')); }, TIMEOUT_MS);
    const finish = (err) => {
      clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      if (err) reject(err);
      else if (chunks.length === 0) reject(new Error('edge returned no audio'));
      else resolve(Buffer.concat(chunks));
    };
    ws.on('open', () => {
      const ts = new Date().toString();
      ws.send(`X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n`
        + '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},'
        + '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n');
      ws.send(`X-RequestId:${connId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml(text, lang, voice)}`);
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const headerLen = data.readUInt16BE(0);
        const header = data.subarray(2, 2 + headerLen).toString();
        if (header.includes('Path:audio')) chunks.push(data.subarray(2 + headerLen));
      } else if (data.toString().includes('Path:turn.end')) {
        finish();
      }
    });
    ws.on('error', (err) => finish(err));
    ws.on('unexpected-response', (_req, res) => finish(new Error(`edge HTTP ${res.statusCode}`)));
    ws.on('close', () => finish(chunks.length ? null : new Error('edge closed')));
  });
}

const providers = { azure, edge };

function chain() {
  const p = config.tts.provider;
  if (p === 'browser') return [];
  if (p !== 'auto') return [p];
  return config.tts.azureKey ? ['azure', 'edge'] : ['edge'];
}

// Small in-memory cache: the same phrase in a group call is often needed by several listeners.
const cache = new Map();
const CACHE_MAX = 300;
// Skip a provider for a while after it fails, so calls do not wait on a dead service.
const downUntil = new Map();

export function ttsAvailable() {
  return chain().length > 0;
}

/** Returns an MP3 buffer, or null when no server voice is available (the browser then speaks). */
export async function synthesize(text, lang, gender = 'female') {
  text = String(text || '').trim().slice(0, MAX_CHARS);
  if (!text || !VOICES[lang]) return null;
  const voice = VOICES[lang][gender === 'male' ? 'male' : 'female'];
  const key = `${voice}|${text}`;
  if (cache.has(key)) return cache.get(key);

  for (const name of chain()) {
    if ((downUntil.get(name) || 0) > Date.now()) continue;
    try {
      const audio = await providers[name](text, lang, voice);
      cache.set(key, audio);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      return audio;
    } catch (err) {
      console.warn(`[tts] ${name} failed:`, err.message);
      downUntil.set(name, Date.now() + 2 * 60 * 1000);
    }
  }
  return null;
}

export async function diagnoseTts() {
  const results = {};
  for (const name of chain()) {
    const started = Date.now();
    try {
      const audio = await providers[name]('Salom', 'uz', VOICES.uz.female);
      results[name] = { ok: true, bytes: audio.length, ms: Date.now() - started };
    } catch (err) {
      results[name] = { ok: false, error: String(err.message).slice(0, 160), ms: Date.now() - started };
    }
  }
  return results;
}
