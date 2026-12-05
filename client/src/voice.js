import { getToken } from './api.js';
import { langInfo } from './i18n.js';
import { cleanPhrase, makeCumulativeTrimmer } from './phrase-filter.js';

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
    this.code = langInfo(lang).code;
    this.lang = langInfo(lang).speech;
    this.trim = makeCumulativeTrimmer();
    this.phraseStart = 0; // when the words of the current phrase started coming in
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
      if (!this.phraseStart) this.phraseStart = Date.now();
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0].transcript.trim();
        if (r.isFinal) {
          const phrase = acceptFinal(text, r[0].confidence, this.code, this.trim);
          if (phrase) this.cb.onPhrase?.(phrase, { startedAt: this.phraseStart, endedAt: Date.now() });
          this.phraseStart = 0;
        } else if (cleanPhrase(text, this.code)) interim += `${text} `;
      }
      if (interim) this.phraseStart ||= Date.now();
      this.cb.onInterim?.(interim.trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') {
        this.wanted = false;
        this.cb.onError?.(e.error);
      } else if (e.error === 'audio-capture') {
        // Some phones cannot give the microphone to two users at once (live voice + recognition).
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
    this.phraseStart = 0;
    const rec = this.rec;
    this.rec = null;
    this.running = false;
    clearTimeout(this.restartTimer);
    if (rec) { rec.onresult = null; try { rec.abort(); } catch { /* ignore */ } }
    this.cb.onInterim?.('');
  }
}

/**
 * Decide whether a final recognition result is sent as a phrase. Returns the
 * text to send, or '' to drop it: noise and filler sounds, very unsure short
 * results (noise or the other side's voice heard as a word or two), and the
 * repeated start of a sentence that Android Chrome sends again with each result.
 */
export function acceptFinal(text, confidence, lang, trim = (t) => t) {
  const clean = cleanPhrase(text, lang);
  if (!clean) return '';
  if (typeof confidence === 'number' && confidence > 0) {
    const words = clean.split(/\s+/).length;
    if (confidence < 0.3 || (words <= 2 && confidence < 0.5)) return '';
  }
  return cleanPhrase(trim(clean), lang);
}

/**
 * Streams the microphone to the server as 16 kHz PCM for server-side
 * recognition (Azure). Same start/stop/pause/resume API as Listener.
 */
export class MicStreamer {
  constructor({ onChunk, onError, onState }) {
    this.cb = { onChunk, onError, onState };
    this.wanted = false;
    this.paused = false;
    this.ctx = null;
    this.stream = null;
    this.opening = null;
  }

  start() { this.wanted = true; this._sync(); }
  stop() { this.wanted = false; this._sync(); }
  pause() { this.paused = true; this._sync(); }
  resume() { this.paused = false; this._sync(); }

  destroy() {
    this.wanted = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.stream = null;
    this.ctx = null;
  }

  get sending() { return this.wanted && !this.paused; }

  _sync() {
    if (this.wanted && !this.ctx && !this.opening) this.opening = this._open().finally(() => { this.opening = null; });
    this.cb.onState?.(this.sending ? 'listening' : this.paused && this.wanted ? 'paused' : 'off');
  }

  async _open() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx();
      await this.ctx.audioWorklet.addModule('/pcm-worklet.js');
      const src = this.ctx.createMediaStreamSource(this.stream);
      const node = new AudioWorkletNode(this.ctx, 'pcm-worklet');
      node.port.onmessage = (e) => { if (this.sending) this.cb.onChunk?.(e.data); };
      src.connect(node);
      // The worklet must be pulled by the graph; route it to a muted output.
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(this.ctx.destination);
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      if (!this.wanted) this.destroy();
    } catch (err) {
      this.wanted = false;
      this.cb.onError?.(err?.name === 'NotAllowedError' ? 'not-allowed' : 'mic-error');
      this.cb.onState?.('off');
    }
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
    let done = false;
    const finish = () => { if (!done) { done = true; clearInterval(poll); resolve(); } };
    u.onend = finish;
    u.onerror = finish;
    window.speechSynthesis.speak(u);
    // Safety net: some browsers never fire onend. Do not give up while it is still
    // speaking, or the microphone would come back on and hear the translation.
    const startedAt = Date.now();
    const poll = setInterval(() => {
      const waited = Date.now() - startedAt;
      if ((!window.speechSynthesis.speaking && waited > 1500) || waited > 4000 + text.length * 200) finish();
    }, 250);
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

function playBlob(blob) {
  const src = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    audioEl.onended = resolve;
    audioEl.onerror = () => reject(new Error('audio error'));
    audioEl.src = src;
    audioEl.play().catch(reject);
  }).finally(() => URL.revokeObjectURL(src));
}

/** Speak one phrase; resolves when it has finished playing. `audio` is MP3 sent by the server, if any. */
export async function speakPhrase(text, lang, voice = 'female', audio = null) {
  if (audio && audioEl) {
    try {
      await playBlob(new Blob([audio], { type: 'audio/mpeg' }));
      return;
    } catch { /* fall through to the other ways */ }
  }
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
    this.tailMs = 300; // the room still echoes a moment after the speaker stops
    this.cb = { onStart, onIdle };
  }

  push(text, lang, voice, audio = null) {
    if (!this.enabled) return;
    this.items.push({ text, lang, voice, audio });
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
    try { await speakPhrase(item.text, item.lang, item.voice, item.audio); } catch { /* keep going */ }
    // Stay busy a moment after the last phrase: the room still echoes it.
    if (this.items.length === 0 && this.tailMs) await new Promise((r) => setTimeout(r, this.tailMs));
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
