// Listener-side handling of call phrases: browser translation fallback and
// the rule that words are never spoken with a voice of another language.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let up;
globalThis.fetch = async (url, options = {}) => {
  const u = new URL(url);
  const blocked = new Response('no', { status: 403 });
  if (u.host === 'translate.googleapis.com') {
    if (!up.google) return blocked;
    const q = u.searchParams.get('q');
    const out = up.google === 'echo' ? q : `${u.searchParams.get('tl')}:${q}`;
    return new Response(JSON.stringify([[[out, q]]]));
  }
  if (u.host === 'edge.microsoft.com') return up.microsoft ? new Response('tok') : blocked;
  if (u.host === 'api-edge.cognitive.microsofttranslator.com') {
    if (!up.microsoft) return blocked;
    const [{ Text }] = JSON.parse(options.body);
    return new Response(JSON.stringify([{ translations: [{ text: `${u.searchParams.get('to')}(ms):${Text}` }] }]));
  }
  throw new Error(`unexpected ${u.host}`);
};

const { translateInBrowser, resolvePhrase } = await import('../src/translate.js');

beforeEach(() => { up = { google: true, microsoft: true }; });

const phrase = (extra) => ({
  id: 1, callId: 'c', sender: { id: 2, name: 'Ali' }, original: 'Salom qalaysan', originalLang: 'uz',
  text: 'Salom qalaysan', lang: 'en', translated: false, translationFailed: true, mine: false, voice: 'female', ...extra,
});

test('server translated -> speak the server text in the listener language', async () => {
  const r = await resolvePhrase(phrase({ text: 'Hi, how are you', translated: true, translationFailed: false }));
  assert.deepEqual(r.speak, { text: 'Hi, how are you', lang: 'en' });
});

test('same language as the speaker -> original is spoken in that language', async () => {
  const r = await resolvePhrase(phrase({ lang: 'uz', translationFailed: false }));
  assert.deepEqual(r.speak, { text: 'Salom qalaysan', lang: 'uz' });
});

test('own phrase is shown but never spoken back', async () => {
  const r = await resolvePhrase(phrase({ mine: true, translationFailed: false }));
  assert.equal(r.speak, null);
});

test('server failed -> browser translates (Google) and speaks the translation', async () => {
  const r = await resolvePhrase(phrase());
  assert.deepEqual(r.speak, { text: 'en:Salom qalaysan', lang: 'en' });
  assert.equal(r.line.translated, true);
  assert.equal(r.line.translationFailed, false);
});

test('Google blocked in the browser -> Microsoft', async () => {
  up.google = false;
  assert.equal(await translateInBrowser('Salom qalaysan', 'ru', 'uz'), 'ru(ms):Salom qalaysan');
});

test('Google echoes the input -> not accepted, Microsoft used', async () => {
  up.google = 'echo';
  assert.equal(await translateInBrowser('Salom qalaysan', 'en', 'uz'), 'en(ms):Salom qalaysan');
});

test('nothing could translate -> original shown, NOTHING spoken (no Uzbek in an English voice)', async () => {
  up = { google: false, microsoft: false };
  const r = await resolvePhrase(phrase());
  assert.equal(r.speak, null);
  assert.equal(r.line.failedTranslation, true);
  assert.equal(r.line.text, 'Salom qalaysan');
});
