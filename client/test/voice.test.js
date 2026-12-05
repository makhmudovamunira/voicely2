// Browser voice logic (speech recognition + speaking), with the browser APIs stubbed.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// ---------- Fake browser ----------
const recognitions = [];
class FakeRecognition {
  constructor() { recognitions.push(this); this.started = false; }
  start() { this.started = true; }
  abort() { this.started = false; }
}
const spoken = [];
let voices = [];
let voicesChanged = null;
class FakeUtterance { constructor(text) { this.text = text; } }
const synth = {
  getVoices: () => voices,
  speak(u) { spoken.push(u); setTimeout(() => u.onend?.(), 0); },
  cancel() {},
  addEventListener(ev, fn) { if (ev === 'voiceschanged') voicesChanged = fn; },
};
const played = [];
class FakeAudio {
  play() { played.push(this.src); setTimeout(() => this.onended?.(), 0); return Promise.resolve(); }
  pause() {}
  removeAttribute() {}
}
let ttsRequests = [];
let ttsUp = true;
globalThis.window = { SpeechRecognition: FakeRecognition, speechSynthesis: synth };
globalThis.SpeechSynthesisUtterance = FakeUtterance;
globalThis.Audio = FakeAudio;
globalThis.localStorage = { getItem: () => 'tok', setItem() {}, removeItem() {} };
globalThis.fetch = async (url) => {
  ttsRequests.push(new URL(url, 'http://app.test'));
  return ttsUp ? new Response(new Blob(['mp3'])) : new Response('{}', { status: 503 });
};
URL.createObjectURL = () => 'blob:x';
URL.revokeObjectURL = () => {};

const voice = await import('../src/voice.js');

beforeEach(() => {
  spoken.length = 0;
  played.length = 0;
  ttsRequests = [];
  ttsUp = true;
  voice.setServerVoice(true);
});

test('speech recognition uses the speaker language (uz-UZ, ru-RU, en-US, tr-TR)', () => {
  for (const [lang, locale] of [['uz', 'uz-UZ'], ['ru', 'ru-RU'], ['en', 'en-US'], ['tr', 'tr-TR']]) {
    const l = new voice.Listener(lang, {});
    l.start();
    const rec = recognitions.at(-1);
    assert.equal(rec.lang, locale);
    assert.equal(rec.continuous, true);
    assert.equal(rec.started, true);
    l.destroy();
  }
});

test('recognised final text is sent as a phrase; interim text as a caption', () => {
  const phrases = [];
  const interims = [];
  const l = new voice.Listener('uz', { onPhrase: (t) => phrases.push(t), onInterim: (t) => interims.push(t) });
  l.start();
  const rec = recognitions.at(-1);
  rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'salom ' }], { isFinal: false })] });
  rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: ' salom dunyo ' }], { isFinal: true })] });
  assert.deepEqual(phrases, ['salom dunyo']);
  assert.equal(interims[0], 'salom');
  l.destroy();
});

test('listening pauses while a translation plays and resumes afterwards', () => {
  const states = [];
  const l = new voice.Listener('en', { onState: (s) => states.push(s) });
  l.start();
  l.pause();
  assert.equal(states.at(-1), 'paused');
  assert.equal(recognitions.at(-1).started, false);
  l.resume();
  assert.equal(states.at(-1), 'listening');
  assert.equal(recognitions.at(-1).started, true);
  l.destroy();
});

test('server voice is used first, with the listener language and chosen voice', async () => {
  await voice.speakPhrase('Hello there', 'en', 'male');
  const req = ttsRequests[0];
  assert.equal(req.pathname, '/api/tts');
  assert.equal(req.searchParams.get('lang'), 'en');
  assert.equal(req.searchParams.get('voice'), 'male');
  assert.equal(req.searchParams.get('text'), 'Hello there');
  assert.equal(played.length, 1);
  assert.equal(spoken.length, 0);
});

test('server voice down -> browser voice in the right language', async () => {
  ttsUp = false;
  voices = [
    { lang: 'en-US', name: 'English' },
    { lang: 'ru_RU', name: 'Russian' },
    { lang: 'tr-TR', name: 'Turkish' },
  ];
  voicesChanged?.();
  await voice.speakPhrase('Privet', 'ru');
  assert.equal(spoken.at(-1).voice.name, 'Russian');
  // The server is not asked again for a minute.
  ttsRequests = [];
  await voice.speakPhrase('Hello', 'en');
  assert.equal(ttsRequests.length, 0);
  assert.equal(spoken.at(-1).voice.name, 'English');
});

test('no Uzbek browser voice -> a Turkish voice reads the Uzbek text', async () => {
  voice.setServerVoice(false);
  voices = [{ lang: 'en-US', name: 'English' }, { lang: 'tr-TR', name: 'Turkish' }];
  voicesChanged?.();
  assert.equal(voice.pickVoice('uz').name, 'Turkish');
  await voice.speakPhrase('Salom', 'uz');
  assert.equal(spoken.at(-1).voice.name, 'Turkish');
  assert.equal(ttsRequests.length, 0, 'server without voice service is not asked');
  // A real Uzbek voice is preferred when the device has one.
  voices = [{ lang: 'tr-TR', name: 'Turkish' }, { lang: 'uz-UZ', name: 'Uzbek' }];
  voicesChanged?.();
  assert.equal(voice.pickVoice('uz').name, 'Uzbek');
  // Never an unrelated language's voice for Russian: no voice -> the browser default for ru-RU.
  voices = [{ lang: 'en-US', name: 'English' }];
  voicesChanged?.();
  assert.equal(voice.pickVoice('ru'), null);
  await voice.speakPhrase('Privet', 'ru');
  assert.equal(spoken.at(-1).lang, 'ru-RU');
});

test('speech queue plays phrases in order and reports start/idle', async () => {
  const events = [];
  const idle = new Promise((resolve) => {
    const q = new voice.SpeechQueue({ onStart: () => events.push('start'), onIdle: () => { events.push('idle'); resolve(); } });
    q.push('one', 'en', 'female');
    q.push('two', 'en', 'female');
  });
  await idle;
  assert.equal(played.length, 2);
  assert.deepEqual(events, ['start', 'start', 'idle']);
});

// ---------- Stray words from the browser recogniser ----------
const { acceptFinal, SpeechQueue } = voice;
const { makeCumulativeTrimmer } = await import('../src/phrase-filter.js');

test('final results: noise, unsure short words and Android repeats are not sent', () => {
  assert.equal(acceptFinal('hmm', 0.9, 'uz'), '');
  assert.equal(acceptFinal('12 3', 0.9, 'uz'), '');
  assert.equal(acceptFinal('yes okay', 0.4, 'en'), ''); // short and unsure: noise or the other side
  assert.equal(acceptFinal('Ertaga soat beshda uchrashamiz', 0.4, 'uz'), 'Ertaga soat beshda uchrashamiz');
  assert.equal(acceptFinal('Salom', 0, 'uz'), 'Salom'); // Android reports no confidence
  assert.equal(acceptFinal('1 oz kuting', 0.9, 'uz'), 'bir oz kuting');
  const trim = makeCumulativeTrimmer();
  assert.equal(acceptFinal('Salom', 0.9, 'uz', trim), 'Salom');
  assert.equal(acceptFinal('Salom qalaysan', 0.9, 'uz', trim), 'qalaysan');
  assert.equal(acceptFinal('Salom qalaysan', 0.9, 'uz', trim), '');
});

test('speech queue reports idle once, after the echo tail, not between phrases', async () => {
  const events = [];
  const q = new SpeechQueue({ onStart: () => events.push('start'), onIdle: () => events.push('idle') });
  q.tailMs = 30;
  q.push('Hello', 'en', 'female');
  await new Promise((r) => setTimeout(r, 5));
  q.push('World', 'en', 'female');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(events.filter((e) => e === 'idle').length, 1);
  assert.equal(events.at(-1), 'idle');
});
