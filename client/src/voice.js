import { getToken } from './api.js';
import { langInfo } from './i18n.js';

const Recognition = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);

export const canRecognize = Boolean(Recognition);
export const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

/**
 * Continuous speech recognition that keeps itself running (browsers stop it
 * after silence) and can be paused while a translation is being played, so the
 * microphone does not pick up the translated voice.
 */
export class Listener {
  constructor(lang, { onInterim, onPhrase, onError, onState }) {
    this.lang = langInfo(lang).speech;
    this.cb = { onInterim, onPhrase, onError, onState };
    this.wanted = false; // should be listening (call active, not muted)
    this.paused = false; // temporarily paused while translation plays
    this.rec = null;
    this.running = false;
    this.restartTimer = null;
  }

  start() { this.wanted = true; this._sync(); }
  stop() { this.wanted = false; this._sync(); }
  pause() { this.paused = true; this._sync(); }
  resume() { this.paused = false; this._sync(); }
  destroy() { this.wanted = false; this.paused = false; clearTimeout(this.restartTimer); this._halt(); }

  _sync() {
    const shouldRun = this.wanted && !this.paused;
    if (shouldRun && !this.running) this._begin();
    if (!shouldRun && this.running) this._halt();
    this.cb.onState?.(shouldRun ? 'listening' : this.paused && this.wanted ? 'paused' : 'off');
  }

  _begin() {
    if (!Recognition) return;
    const rec = new Recognition();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0].transcript.trim();
        if (r.isFinal) { if (text) this.cb.onPhrase?.(text); } else interim += `${text} `;
      }
      this.cb.onInterim?.(interim.trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') {
        this.wanted = false;
        this.cb.onError?.(e.error);
      }
    };
    rec.onend = () => {
      this.running = false;
      if (this.rec !== rec) return;
      this.rec = null;
      // Restart after silence/timeouts while the call is still on.
      if (this.wanted && !this.paused) this.restartTimer = setTimeout(() => this._sync(), 250);
      else this._sync();
    };
    this.rec = rec;
    this.running = true;
    try { rec.start(); } catch { this.running = false; this.rec = null; }
  }

  _halt() {
    const rec = this.rec;
    this.rec = null;
    this.running = false;
    clearTimeout(this.restartTimer);
    if (rec) { rec.onresult = null; try { rec.abort(); } catch { /* ignore */ } }
    this.cb.onInterim?.('');
  }
}

// ---------- Speaking translated phrases ----------

let serverVoice = true; // turned off for a while if the server has no voice service
let serverVoiceRetryAt = 0;
const audioEl = typeof Audio !== 'undefined' ? new Audio() : null;

/** From /api/config: when the server has no voice service at all, do not keep asking it. */
export function setServerVoice(enabled) {
  serverVoice = enabled;
  serverVoiceRetryAt = enabled ? 0 : Infinity;
}

function silentWav() {
  const samples = 800; // 0.1 s at 8 kHz, 8-bit mono
  const buf = new Uint8Array(44 + samples);
  const view = new DataView(buf.buffer);
  const str = (o, t) => [...t].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); view.setUint32(4, 36 + samples, true); str(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 8000, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  str(36, 'data'); view.setUint32(40, samples, true); buf.fill(128, 44);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

/** Call from a click/tap so the browser allows audio playback later. */
export function unlockAudio() {
  if (audioEl) {
    audioEl.src = silentWav();
    audioEl.play().catch(() => {});
  }
  if (canSpeak) {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    window.speechSynthesis.speak(u);
  }
}

// Chrome returns an empty voice list until 'voiceschanged' fires, so keep the
// latest list instead of asking at the moment the first phrase arrives.
let voiceList = [];
if (canSpeak) {
  const loadVoices = () => { voiceList = window.speechSynthesis.getVoices() || []; };
  loadVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
}

export function pickVoice(lang) {
  const voices = voiceList.length ? voiceList : window.speechSynthesis.getVoices() || [];
  const find = (code) => voices.find((v) => v.lang?.toLowerCase().replace('_', '-').startsWith(code));
  // Few devices have an Uzbek voice; a Turkish one reads Uzbek Latin text quite well.
  return find(lang) || (lang === 'uz' ? find('tr') : null) || null;
}

function speakWithBrowser(text, lang) {
  return new Promise((resolve) => {
    if (!canSpeak) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = langInfo(lang).speech;
    const voice = pickVoice(lang);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = 1.05;
    u.onend = resolve;
    u.onerror = resolve;
    window.speechSynthesis.speak(u);
    // Safety net: some browsers never fire onend.
    setTimeout(resolve, 2000 + text.length * 120);
  });
}

async function speakWithServer(text, lang, voice) {
  const url = `/api/tts?lang=${lang}&voice=${voice}&text=${encodeURIComponent(text)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error(`tts ${res.status}`);
  const blob = await res.blob();
  const src = URL.createObjectURL(blob);
  try {
    await new Promise((resolve, reject) => {
      audioEl.onended = resolve;
      audioEl.onerror = () => reject(new Error('audio error'));
      audioEl.src = src;
      audioEl.play().catch(reject);
    });
  } finally {
    URL.revokeObjectURL(src);
  }
}

/** Speak one phrase; resolves when it has finished playing. */
export async function speakPhrase(text, lang, voice = 'female') {
  if (audioEl && (serverVoice || Date.now() > serverVoiceRetryAt)) {
    try {
      await speakWithServer(text, lang, voice);
      serverVoice = true;
      return;
    } catch {
      serverVoice = false;
      serverVoiceRetryAt = Date.now() + 60_000;
    }
  }
  await speakWithBrowser(text, lang);
}

export function stopSpeaking() {
  if (audioEl) { audioEl.pause(); audioEl.removeAttribute('src'); }
  if (canSpeak) window.speechSynthesis.cancel();
}

/** Plays phrases one after another and reports when speaking starts/stops. */
export class SpeechQueue {
  constructor({ onStart, onIdle }) {
    this.items = [];
    this.busy = false;
    this.enabled = true;
    this.cb = { onStart, onIdle };
  }

  push(text, lang, voice) {
    if (!this.enabled) return;
    this.items.push({ text, lang, voice });
    this._next();
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) { this.items = []; stopSpeaking(); }
  }

  clear() { this.items = []; stopSpeaking(); }

  async _next() {
    if (this.busy) return;
    const item = this.items.shift();
    if (!item) { this.cb.onIdle?.(); return; }
    this.busy = true;
    this.cb.onStart?.();
    try { await speakPhrase(item.text, item.lang, item.voice); } catch { /* keep going */ }
    this.busy = false;
    this._next();
  }
}

// ---------- Ringtone ----------
let ringCtx = null;
let ringTimer = null;

export function startRingtone() {
  stopRingtone();
  try {
    ringCtx = new (window.AudioContext || window.webkitAudioContext)();
    const beep = () => {
      const now = ringCtx.currentTime;
      for (const [offset, freq] of [[0, 880], [0.25, 660]]) {
        const osc = ringCtx.createOscillator();
        const gain = ringCtx.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.2, now + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.22);
        osc.connect(gain).connect(ringCtx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.25);
      }
    };
    beep();
    ringTimer = setInterval(beep, 1800);
  } catch { /* audio not available */ }
}

export function stopRingtone() {
  clearInterval(ringTimer);
  ringTimer = null;
  ringCtx?.close().catch(() => {});
  ringCtx = null;
}
