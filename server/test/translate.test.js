// Translation provider chain, with every external service mocked (no network).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.TRANSLATE_PROVIDER = 'auto';
delete process.env.AZURE_TRANSLATOR_KEY;
delete process.env.GOOGLE_TRANSLATE_API_KEY;

const { config } = await import('../config.js');
const { translate, diagnose, resetProviderState, looksUntranslated } = await import('../translate.js');

const LANGS = ['uz', 'ru', 'en', 'tr'];
const realFetch = globalThis.fetch;
let calls;
// Which services are "up". Each one translates to `${to}:${text}`.
let up;
// A guessing (auto-detect) service that thinks short Uzbek is English and echoes it back.
let misdetect;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeFetch(input, options = {}) {
  const url = new URL(String(input));
  calls.push({ host: url.host, url, options });
  const fail = () => Promise.resolve(new Response('blocked', { status: 403 }));
  if (url.host === 'edge.microsoft.com') return up.microsoft ? Promise.resolve(new Response('tok')) : fail();
  if (url.host === 'api-edge.cognitive.microsofttranslator.com' || url.host === 'api.cognitive.microsofttranslator.com') {
    const service = url.host.startsWith('api-edge') ? 'microsoft' : 'azure';
    if (!up[service]) return fail();
    const to = url.searchParams.get('to');
    const from = url.searchParams.get('from');
    const [{ Text }] = JSON.parse(options.body);
    if (!from && misdetect) return Promise.resolve(json([{ detectedLanguage: { language: 'en' }, translations: [{ text: Text }] }]));
    return Promise.resolve(json([{ ...(from ? {} : { detectedLanguage: { language: 'uz', score: 1 } }), translations: [{ text: `${to}:${Text}`, to }] }]));
  }
  if (url.host === 'translate.googleapis.com') {
    if (!up.gtx) return fail();
    const q = url.searchParams.get('q');
    return Promise.resolve(json([[[`${url.searchParams.get('tl')}:${q}`, q]], null, url.searchParams.get('sl') === 'auto' ? 'uz' : url.searchParams.get('sl')]));
  }
  if (url.host === 'api.mymemory.translated.net') {
    if (!up.mymemory) return fail();
    const q = url.searchParams.get('q');
    const [, to] = url.searchParams.get('langpair').split('|');
    // MyMemory's real failure mode: status 200 with the input handed back unchanged.
    if (up.mymemory === 'echo') return Promise.resolve(json({ responseStatus: 200, responseData: { translatedText: q } }));
    // Answers from someone else's translation memory: unrelated words and numbers.
    if (up.mymemory === 'memory') return Promise.resolve(json({ responseStatus: 200, responseData: { translatedText: 'Order 2471 shipped on 12 May', match: 0.3 } }));
    if (up.mymemory === 'numbers') return Promise.resolve(json({ responseStatus: 200, responseData: { translatedText: `${to}: 1 2 ${q}`, match: 0.9 } }));
    return Promise.resolve(json({ responseStatus: 200, responseData: { translatedText: `${to}:${q}` } }));
  }
  return Promise.reject(new Error(`unexpected request to ${url.host}`));
}

beforeEach(() => {
  calls = [];
  up = { microsoft: true, gtx: true, mymemory: true, azure: true };
  misdetect = false;
  config.translate.provider = 'auto';
  config.translate.azureKey = undefined;
  config.translate.googleApiKey = undefined;
  resetProviderState();
  globalThis.fetch = fakeFetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

test('every source/target pair (incl. Uzbek) is translated into the listener language', async () => {
  for (const from of LANGS) {
    for (const to of LANGS) {
      if (from === to) continue;
      const r = await translate('bir ikki uch', to, from, { strict: true });
      assert.equal(r.ok, true, `${from}->${to}`);
      assert.equal(r.text, `${to}:bir ikki uch`);
      assert.equal(r.detected, from);
      assert.equal(r.provider, 'microsoft');
    }
  }
});

test('strict mode sends the speaker language to the provider (from=uz)', async () => {
  await translate('Salom qalaysan', 'en', 'uz', { strict: true });
  const req = calls.find((c) => c.host === 'api-edge.cognitive.microsofttranslator.com');
  assert.equal(req.url.searchParams.get('from'), 'uz');
  assert.equal(req.url.searchParams.get('to'), 'en');
});

test('strict mode with the same language is a no-op (no network)', async () => {
  const r = await translate('Salom qalaysan', 'uz', 'uz', { strict: true });
  assert.deepEqual([r.ok, r.text], [true, 'Salom qalaysan']);
  assert.equal(calls.length, 0);
});

test('regression: a misdetecting service cannot make Uzbek pass as English', async () => {
  misdetect = true;
  // Without the known source the service "detects" English and echoes the Uzbek words back.
  const guessed = await translate('Salom qalaysan', 'en', 'uz');
  assert.equal(guessed.provider, 'microsoft');
  assert.equal(guessed.detected, 'en');
  // With the known source (as calls use it) the request carries from=uz and is really translated.
  resetProviderState();
  const r = await translate('Salom qalaysan', 'en', 'uz', { strict: true });
  assert.equal(r.text, 'en:Salom qalaysan');
});

test('Microsoft blocked -> Google free endpoint is used next', async () => {
  up.microsoft = false;
  const r = await translate('Salom qalaysan', 'en', 'uz', { strict: true });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'gtx');
  assert.equal(r.text, 'en:Salom qalaysan');
  const g = calls.find((c) => c.host === 'translate.googleapis.com');
  assert.equal(g.url.searchParams.get('sl'), 'uz');
});

test('Microsoft and Google blocked -> MyMemory with the uz|en pair', async () => {
  up.microsoft = false;
  up.gtx = false;
  const r = await translate('Salom qalaysan', 'en', 'uz', { strict: true });
  assert.equal(r.provider, 'mymemory');
  assert.equal(calls.at(-1).url.searchParams.get('langpair'), 'uz|en');
});

test('all providers down -> ok=false with the original text (never claimed as translated)', async () => {
  up = { microsoft: false, gtx: false, mymemory: false, azure: false };
  const r = await translate('Salom qalaysan', 'en', 'uz', { strict: true });
  assert.deepEqual(r, { text: 'Salom qalaysan', detected: 'uz', ok: false });
});

test('a provider that hands the input back unchanged counts as a failure', async () => {
  up.microsoft = false;
  up.gtx = false;
  up.mymemory = 'echo';
  const r = await translate('Salom qalaysan do\'stim', 'en', 'uz', { strict: true });
  assert.equal(r.ok, false);
  // ...but a single word (a name) may legitimately stay the same.
  const name = await translate('Anvar', 'en', 'uz', { strict: true });
  assert.equal(name.ok, true);
});

test('a failed provider is skipped for a while so calls stay fast', async () => {
  up.microsoft = false;
  await translate('Salom qalaysan', 'en', 'uz', { strict: true });
  calls = [];
  up.microsoft = true; // back up, but still in its cool-down
  const r = await translate('Yaxshi rahmat', 'ru', 'uz', { strict: true });
  assert.equal(r.provider, 'gtx');
  assert.ok(!calls.some((c) => c.host === 'edge.microsoft.com'));
});

test('Azure key configured -> official Azure Translator is tried first with key and region', async () => {
  config.translate.azureKey = 'k123';
  config.translate.azureRegion = 'westeurope';
  const r = await translate('Salom qalaysan', 'tr', 'uz', { strict: true });
  assert.equal(r.provider, 'azure');
  const req = calls.find((c) => c.host === 'api.cognitive.microsofttranslator.com');
  assert.equal(req.options.headers['Ocp-Apim-Subscription-Key'], 'k123');
  assert.equal(req.options.headers['Ocp-Apim-Subscription-Region'], 'westeurope');
  // Azure failing falls through to the free services.
  resetProviderState();
  up.azure = false;
  const r2 = await translate('Salom qalaysan', 'tr', 'uz', { strict: true });
  assert.equal(r2.provider, 'microsoft');
});

test('typed text: detected language is reported', async () => {
  const r = await translate('Salom qalaysan', 'en', 'ru');
  assert.equal(r.detected, 'uz');
});

test('diagnose reports each provider and flags untranslated answers', async () => {
  up.gtx = false;
  up.mymemory = 'echo';
  const d = await diagnose();
  assert.equal(d.microsoft.ok, true);
  assert.equal(d.gtx.ok, false);
  assert.equal(d.mymemory.ok, false);
  assert.match(d.mymemory.error, /untranslated/);
});

test('looksUntranslated', () => {
  assert.equal(looksUntranslated('Salom qalaysan', 'salom, qalaysan!', 'uz', 'en'), true);
  assert.equal(looksUntranslated('Salom qalaysan', 'Hi, how are you', 'uz', 'en'), false);
  assert.equal(looksUntranslated('Salom qalaysan', 'Salom qalaysan', 'uz', 'uz'), false);
  assert.equal(looksUntranslated('OK', 'OK', 'uz', 'en'), false);
});

test('MyMemory answers with loosely matching memory text or invented numbers are rejected', async () => {
  up.microsoft = false;
  up.gtx = false;
  for (const mode of ['memory', 'numbers']) {
    up.mymemory = mode;
    resetProviderState();
    const r = await translate('Salom qalaysan', 'en', 'uz', { strict: true });
    assert.equal(r.ok, false, mode);
    assert.equal(r.text, 'Salom qalaysan');
  }
});
