// Server text-to-speech: one voice per language (Uzbek included), Azure mocked.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.TTS_PROVIDER = 'azure';
const { config } = await import('../config.js');
const { synthesize, VOICES, ttsAvailable } = await import('../tts.js');

const realFetch = globalThis.fetch;
let requests;
let azureUp;

beforeEach(() => {
  requests = [];
  azureUp = true;
  config.tts.provider = 'azure';
  config.tts.azureKey = 'speech-key';
  config.tts.azureRegion = 'westeurope';
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    if (!azureUp) return new Response('no', { status: 401 });
    return new Response(Buffer.from(`mp3:${options.body.length}`));
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const voiceOf = (body) => body.match(/<voice name='([^']+)'/)[1];
const localeOf = (body) => body.match(/xml:lang='([^']+)'/)[1];

test('every language has a native neural voice (both genders), incl. Uzbek', () => {
  for (const lang of ['uz', 'ru', 'en', 'tr']) {
    assert.ok(VOICES[lang].female.startsWith(lang), lang);
    assert.ok(VOICES[lang].male.startsWith(lang), lang);
  }
});

test('each listener language is spoken with that language voice and locale', async () => {
  const expected = { uz: 'uz-UZ', ru: 'ru-RU', en: 'en-US', tr: 'tr-TR' };
  for (const [lang, locale] of Object.entries(expected)) {
    for (const gender of ['female', 'male']) {
      requests = [];
      const audio = await synthesize(`phrase ${lang} ${gender}`, lang, gender);
      assert.ok(Buffer.isBuffer(audio));
      const { url, options } = requests[0];
      assert.equal(url, 'https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1');
      assert.equal(options.headers['Ocp-Apim-Subscription-Key'], 'speech-key');
      assert.equal(voiceOf(options.body), VOICES[lang][gender]);
      assert.equal(localeOf(options.body), locale);
    }
  }
});

test('text is XML-escaped in SSML', async () => {
  await synthesize(`Tom & "Jerry" <b>`, 'en');
  assert.match(requests[0].options.body, /Tom &amp; &quot;Jerry&quot; &lt;b&gt;/);
});

test('same phrase for several listeners is synthesized once (cache)', async () => {
  await synthesize('cached phrase', 'ru');
  await synthesize('cached phrase', 'ru');
  assert.equal(requests.length, 1);
});

test('unknown language or empty text -> null, no request', async () => {
  assert.equal(await synthesize('hello', 'de'), null);
  assert.equal(await synthesize('   ', 'en'), null);
  assert.equal(requests.length, 0);
});

test('provider failure -> null so the browser voice is used instead', async () => {
  azureUp = false;
  assert.equal(await synthesize('fails now', 'uz'), null);
});

test('TTS_PROVIDER=browser disables server voice', () => {
  config.tts.provider = 'browser';
  assert.equal(ttsAvailable(), false);
  config.tts.provider = 'auto';
  assert.equal(ttsAvailable(), true);
});
