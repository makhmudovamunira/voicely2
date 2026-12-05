// End-to-end call pipeline: recognised phrase -> translated per listener ->
// delivered over socket.io. Runs the real provider chain ("auto") against a
// mocked fetch, so no external service is contacted. Needs PostgreSQL (DATABASE_URL).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioClient } from 'socket.io-client';

process.env.TRANSLATE_PROVIDER = 'auto';
process.env.TTS_PROVIDER = 'browser';
process.env.PORT = process.env.TEST_PORT_PIPELINE || '3457';
delete process.env.SMTP_HOST;
delete process.env.AZURE_TRANSLATOR_KEY;
delete process.env.GOOGLE_TRANSLATE_API_KEY;

const base = `http://localhost:${process.env.PORT}`;
const realFetch = globalThis.fetch;
const uniq = `${Date.now()}p`;

// ---------- Mocked translation services ----------
let up;
let misdetect;
let translatorRequests;

const json = (data) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'localhost') return realFetch(input, options);
  const blocked = new Response('blocked', { status: 403 });
  if (url.host === 'edge.microsoft.com') return up.microsoft ? new Response('tok') : blocked;
  if (url.host === 'api-edge.cognitive.microsofttranslator.com') {
    if (!up.microsoft) return blocked;
    const to = url.searchParams.get('to');
    const from = url.searchParams.get('from');
    translatorRequests.push({ from, to });
    const [{ Text }] = JSON.parse(options.body);
    if (!from && misdetect) return json([{ detectedLanguage: { language: misdetect }, translations: [{ text: Text }] }]);
    return json([{ translations: [{ text: `${to}:${Text}` }] }]);
  }
  if (url.host === 'translate.googleapis.com') {
    if (!up.gtx) return blocked;
    return json([[[`${url.searchParams.get('tl')}(g):${url.searchParams.get('q')}`]], null, url.searchParams.get('sl')]);
  }
  if (url.host === 'api.mymemory.translated.net') {
    if (!up.mymemory) return blocked;
    // Status 200 but the input handed back unchanged: MyMemory's real failure mode.
    return json({ responseStatus: 200, responseData: { translatedText: url.searchParams.get('q') } });
  }
  throw new Error(`unexpected request to ${url.host}`);
};

let server, pool, resetProviderState;
const users = {};
const sockets = [];

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

function connect(name) {
  return new Promise((resolve, reject) => {
    const s = ioClient(base, { auth: { token: users[name].token }, transports: ['websocket'], forceNew: true });
    sockets.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}
const once = (s, ev, ms = 5000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`timeout waiting for ${ev}`)), ms);
  s.once(ev, (p) => { clearTimeout(timer); resolve(p); });
});
const emit = (s, ev, payload) => s.timeout(5000).emitWithAck(ev, payload);
const nothing = (s, ev, ms = 300) => new Promise((resolve, reject) => {
  const fn = (p) => reject(new Error(`unexpected ${ev}: ${JSON.stringify(p)}`));
  s.once(ev, fn);
  setTimeout(() => { s.off(ev, fn); resolve(); }, ms);
});

before(async () => {
  ({ server } = await import('../index.js'));
  ({ pool } = await import('../db.js'));
  ({ resetProviderState } = await import('../translate.js'));
  await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
  for (const [name, language] of [['ali', 'uz'], ['john', 'en'], ['olga', 'ru'], ['mehmet', 'tr']]) {
    const r = await api('/api/auth/register', {
      method: 'POST', body: { name, email: `${name}${uniq}@test.dev`, password: 'secret12', language },
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    users[name] = { ...r.data.user, token: r.data.token };
  }
});

beforeEach(() => {
  up = { microsoft: true, gtx: true, mymemory: true };
  misdetect = null;
  translatorRequests = [];
  resetProviderState();
});

after(async () => {
  sockets.forEach((s) => s.disconnect());
  server.close();
  await pool.end();
  setTimeout(() => process.exit(0), 100).unref();
});

// ---------- Auth and language persistence ----------

test('sign-up stores the chosen language; invalid input rejected; defaults to Uzbek', async () => {
  assert.equal(users.mehmet.language, 'tr');
  const me = await api('/api/me', { token: users.olga.token });
  assert.equal(me.data.user.language, 'ru');
  assert.equal(me.data.user.verified, true);

  const noLang = await api('/api/auth/register', { method: 'POST', body: { name: 'x', email: `x${uniq}@test.dev`, password: 'secret12', language: 'de' } });
  assert.equal(noLang.data.user.language, 'uz');
  const weak = await api('/api/auth/register', { method: 'POST', body: { name: 'y', email: `y${uniq}@test.dev`, password: '123' } });
  assert.equal(weak.data.error, 'weak_password');
  const badEmail = await api('/api/auth/register', { method: 'POST', body: { name: 'y', email: 'nope', password: 'secret12' } });
  assert.equal(badEmail.data.error, 'invalid_email');
  const noName = await api('/api/auth/register', { method: 'POST', body: { email: `z${uniq}@test.dev`, password: 'secret12' } });
  assert.equal(noName.data.error, 'name_required');
  const badToken = await api('/api/me', { token: 'garbage' });
  assert.equal(badToken.status, 401);
});

test('language and voice changes persist across logins', async () => {
  const r = await api('/api/me', { method: 'PATCH', token: users.mehmet.token, body: { language: 'en', voice: 'male' } });
  assert.equal(r.data.user.language, 'en');
  const login = await api('/api/auth/login', { method: 'POST', body: { email: users.mehmet.email, password: 'secret12' } });
  assert.equal(login.data.user.language, 'en');
  assert.equal(login.data.user.voice, 'male');
  const back = await api('/api/me', { method: 'PATCH', token: users.mehmet.token, body: { language: 'tr', voice: 'female' } });
  assert.equal(back.data.user.language, 'tr');
  const badVoice = await api('/api/me', { method: 'PATCH', token: users.mehmet.token, body: { voice: 'robot' } });
  assert.equal(badVoice.status, 400);
});

test('socket connection without a valid token is refused', async () => {
  const s = ioClient(base, { auth: { token: 'bad' }, transports: ['websocket'], forceNew: true });
  sockets.push(s);
  const err = await once(s, 'connect_error');
  assert.equal(err.message, 'unauthorized');
});

// ---------- 1-to-1 call ----------

async function directCall(a, b) {
  const conv = await api('/api/conversations/direct', { method: 'POST', token: users[a].token, body: { email: users[b].email } });
  const sa = await connect(a);
  const sb = await connect(b);
  const ring = once(sb, 'call:incoming');
  const start = await emit(sa, 'call:start', { conversationId: conv.data.id });
  assert.equal(start.ok, true, JSON.stringify(start));
  const invite = await ring;
  const acc = await emit(sb, 'call:accept', { callId: invite.callId });
  assert.equal(acc.ok, true);
  return { sa, sb, callId: invite.callId, conversationId: conv.data.id };
}

test('1-to-1: Uzbek speaker -> English listener hears English (source uz sent to translator)', async () => {
  const { sa, sb, callId } = await directCall('ali', 'john');
  const heard = once(sb, 'call:phrase');
  const own = once(sa, 'call:phrase');
  await emit(sa, 'call:phrase', { callId, text: 'Salom, qalaysan?' });
  const p = await heard;
  assert.equal(p.text, 'en:Salom, qalaysan?');
  assert.equal(p.lang, 'en');
  assert.equal(p.original, 'Salom, qalaysan?');
  assert.equal(p.originalLang, 'uz');
  assert.equal(p.translated, true);
  assert.equal(p.translationFailed, false);
  assert.equal(p.kind, 'speech');
  assert.deepEqual(translatorRequests, [{ from: 'uz', to: 'en' }]);
  const mine = await own;
  assert.equal(mine.mine, true);
  assert.equal(mine.text, 'Salom, qalaysan?');
  assert.equal(mine.lang, 'uz');

  // And back: English speaker -> Uzbek listener.
  const aliHears = once(sa, 'call:phrase');
  await emit(sb, 'call:phrase', { callId, text: 'I am fine, thanks' });
  const back = await aliHears;
  assert.equal(back.text, 'uz:I am fine, thanks');
  assert.equal(back.originalLang, 'en');

  const ended = once(sb, 'call:ended');
  await emit(sa, 'call:leave', { callId });
  assert.equal((await ended).reason, 'hangup');
});

test('regression: translator misdetecting Uzbek as English cannot deliver Uzbek as "English"', async () => {
  misdetect = 'en';
  const { sa, sb, callId } = await directCall('ali', 'john');
  const heard = once(sb, 'call:phrase');
  await emit(sa, 'call:phrase', { callId, text: 'Bugun havo juda yaxshi' });
  const p = await heard;
  assert.equal(p.text, 'en:Bugun havo juda yaxshi');
  assert.equal(p.originalLang, 'uz', 'speech keeps the speaker language as source');
  assert.equal(p.translationFailed, false);
  await emit(sa, 'call:leave', { callId });
});

test('fallback: Microsoft blocked -> Google; all blocked -> listener told translation failed', async () => {
  up.microsoft = false;
  const { sa, sb, callId } = await directCall('ali', 'john');
  let heard = once(sb, 'call:phrase');
  await emit(sa, 'call:phrase', { callId, text: 'Ishlar qalay' });
  let p = await heard;
  assert.equal(p.text, 'en(g):Ishlar qalay');

  // Google also blocked; MyMemory only echoes the input -> must NOT be presented as English.
  up.gtx = false;
  heard = once(sb, 'call:phrase');
  await emit(sa, 'call:phrase', { callId, text: 'Men uyga ketyapman' });
  p = await heard;
  assert.equal(p.translationFailed, true, 'client must translate in the browser or stay silent');
  assert.equal(p.translated, false);
  assert.equal(p.original, 'Men uyga ketyapman');
  assert.equal(p.originalLang, 'uz');
  assert.equal(p.lang, 'en');

  // History for the listener keeps the flag too (re-translation is attempted on load).
  const conv = await api('/api/conversations', { token: users.john.token });
  const direct = conv.data.find((c) => c.other?.id === users.ali.id);
  const msgs = await api(`/api/conversations/${direct.id}/messages`, { token: users.john.token });
  assert.equal(msgs.data.at(-1).translationFailed, true);
  // Once a service works again, history is translated.
  up.microsoft = true;
  resetProviderState();
  const again = await api(`/api/conversations/${direct.id}/messages`, { token: users.john.token });
  assert.equal(again.data.at(-1).text, 'en:Men uyga ketyapman');
  await emit(sa, 'call:leave', { callId });
});

test('1-to-1: declining ends the call; the other side hanging up/disconnecting ends it', async () => {
  const conv = await api('/api/conversations/direct', { method: 'POST', token: users.olga.token, body: { email: users.mehmet.email } });
  const so = await connect('olga');
  const sm = await connect('mehmet');
  const ring = once(sm, 'call:incoming');
  await emit(so, 'call:start', { conversationId: conv.data.id });
  const inv = await ring;
  const ended = once(so, 'call:ended');
  await emit(sm, 'call:decline', { callId: inv.callId });
  assert.equal((await ended).reason, 'declined');

  const ring2 = once(sm, 'call:incoming');
  await emit(so, 'call:start', { conversationId: conv.data.id });
  const inv2 = await ring2;
  await emit(sm, 'call:accept', { callId: inv2.callId });
  const ended2 = once(so, 'call:ended');
  sm.disconnect();
  assert.equal((await ended2).reason, 'disconnected');
});

// ---------- Group call ----------

test('group call via invite: every listener hears the phrase in their own language', async () => {
  const g = await api('/api/conversations/group', { method: 'POST', token: users.ali.token, body: { name: "Do'stlar" } });
  const inv = await api('/api/invites', { method: 'POST', token: users.ali.token, body: { conversationId: g.data.id } });
  for (const u of ['john', 'olga', 'mehmet']) {
    const a = await api(`/api/invites/${inv.data.token}/accept`, { method: 'POST', token: users[u].token });
    assert.equal(a.data.conversationId, g.data.id);
  }
  const s = {};
  for (const u of ['ali', 'john', 'olga', 'mehmet']) s[u] = await connect(u);

  const rings = ['john', 'olga', 'mehmet'].map((u) => once(s[u], 'call:incoming'));
  const start = await emit(s.ali, 'call:start', { conversationId: g.data.id });
  assert.equal(start.call.type, 'group');
  const [invite] = await Promise.all(rings);
  assert.equal(invite.conversation.type, 'group');
  for (const u of ['john', 'olga', 'mehmet']) assert.equal((await emit(s[u], 'call:accept', { callId: invite.callId })).ok, true);
  const callId = invite.callId;

  // Uzbek speaker -> en, ru, tr listeners.
  let got = Object.fromEntries(['ali', 'john', 'olga', 'mehmet'].map((u) => [u, once(s[u], 'call:phrase')]));
  await emit(s.ali, 'call:phrase', { callId, text: 'Hammaga salom' });
  assert.equal((await got.john).text, 'en:Hammaga salom');
  assert.equal((await got.olga).text, 'ru:Hammaga salom');
  assert.equal((await got.mehmet).text, 'tr:Hammaga salom');
  assert.equal((await got.ali).mine, true);
  assert.deepEqual(translatorRequests.map((r) => `${r.from}>${r.to}`).sort(), ['uz>en', 'uz>ru', 'uz>tr']);

  // Russian speaker -> uz, en, tr.
  got = Object.fromEntries(['ali', 'john', 'mehmet'].map((u) => [u, once(s[u], 'call:phrase')]));
  await emit(s.olga, 'call:phrase', { callId, text: 'Privet vsem' });
  assert.equal((await got.ali).text, 'uz:Privet vsem');
  assert.equal((await got.john).text, 'en:Privet vsem');
  assert.equal((await got.mehmet).text, 'tr:Privet vsem');

  // Language change mid-call: Mehmet switches tr -> en. State shows it and he now hears English.
  const stateSeen = once(s.ali, 'call:state');
  await api('/api/me', { method: 'PATCH', token: users.mehmet.token, body: { language: 'en' } });
  const st = await stateSeen;
  assert.equal(st.participants.find((p) => p.id === users.mehmet.id).language, 'en');
  got = { mehmet: once(s.mehmet, 'call:phrase'), olga: once(s.olga, 'call:phrase') };
  await emit(s.ali, 'call:phrase', { callId, text: 'Yana salom' });
  assert.equal((await got.mehmet).text, 'en:Yana salom');
  assert.equal((await got.olga).text, 'ru:Yana salom');
  // Switching to the speaker's own language: hears the original, no translation call.
  await api('/api/me', { method: 'PATCH', token: users.mehmet.token, body: { language: 'uz' } });
  translatorRequests = [];
  const same = once(s.mehmet, 'call:phrase');
  await emit(s.ali, 'call:phrase', { callId, text: 'Ozbekcha gap' });
  const sp = await same;
  assert.equal(sp.text, 'Ozbekcha gap');
  assert.equal(sp.lang, 'uz');
  assert.equal(sp.translationFailed, false);
  assert.ok(!translatorRequests.some((r) => r.to === 'uz'));
  await api('/api/me', { method: 'PATCH', token: users.mehmet.token, body: { language: 'tr' } });

  // Leave and rejoin: John leaves, the call continues for three, he does not get phrases.
  const left = once(s.ali, 'call:state');
  await emit(s.john, 'call:leave', { callId });
  assert.equal((await left).participants.length, 3);
  const quiet = nothing(s.john, 'call:phrase');
  const olgaHears = once(s.olga, 'call:phrase');
  await emit(s.ali, 'call:phrase', { callId, text: 'Jon ketdi' });
  await olgaHears;
  await quiet;
  // An outsider cannot speak into the call.
  const outsiderDenied = await emit(s.john, 'call:phrase', { callId, text: 'hi' });
  assert.equal(outsiderDenied.error, 'not_in_call');

  // Rejoining (pressing "call" on the group again joins the running call).
  const rejoined = once(s.ali, 'call:state');
  const re = await emit(s.john, 'call:start', { conversationId: g.data.id });
  assert.equal(re.call.callId, callId);
  assert.equal((await rejoined).participants.length, 4);
  const johnAgain = once(s.john, 'call:phrase');
  await emit(s.mehmet, 'call:phrase', { callId, text: 'Tekrar hoş geldin' });
  assert.equal((await johnAgain).text, 'en:Tekrar hoş geldin');

  // Mute is broadcast.
  const muted = once(s.ali, 'call:state');
  await emit(s.olga, 'call:mute', { callId, muted: true });
  assert.equal((await muted).participants.find((p) => p.id === users.olga.id).muted, true);

  // Everyone leaves; the call ends when one person is left.
  await emit(s.john, 'call:leave', { callId });
  await emit(s.olga, 'call:leave', { callId });
  const ended = once(s.ali, 'call:ended');
  await emit(s.mehmet, 'call:leave', { callId });
  await ended;
});

test('/api/diag reports translation services and the last real results', async () => {
  up.gtx = false;
  const d = await api('/api/diag');
  assert.equal(d.status, 200);
  assert.equal(d.data.translation.microsoft.ok, true);
  assert.equal(d.data.translation.gtx.ok, false);
  assert.equal(d.data.translation.mymemory.ok, false, 'echoed input is flagged');
  assert.equal(typeof d.data.lastTranslations, 'object');
  assert.equal(d.data.keys.azureTranslator, false);
});

// ---------- Live voice signalling and stray words ----------

test('live voice: WebRTC signals are passed only between participants of the call', async () => {
  const { sa, sb, callId } = await directCall('ali', 'olga');
  const got = once(sb, 'call:signal');
  const ok = await emit(sa, 'call:signal', { callId, to: users.olga.id, data: { type: 'offer', sid: 's1', sdp: 'v=0' } });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const sig = await got;
  assert.deepEqual(sig, { callId, from: users.ali.id, data: { type: 'offer', sid: 's1', sdp: 'v=0' } });

  const back = once(sa, 'call:signal');
  await emit(sb, 'call:signal', { callId, to: users.ali.id, data: { type: 'answer', sid: 's1', sdp: 'v=0' } });
  assert.equal((await back).data.type, 'answer');

  // Someone outside the call cannot send signals into it, nor to a non-participant.
  const outsider = await connect('mehmet');
  const denied = await emit(outsider, 'call:signal', { callId, to: users.ali.id, data: { type: 'offer', sdp: 'x' } });
  assert.equal(denied.ok, false);
  const nobody = await emit(sa, 'call:signal', { callId, to: users.mehmet.id, data: { type: 'offer', sdp: 'x' } });
  assert.equal(nobody.error, 'not_in_call');
  const huge = await emit(sa, 'call:signal', { callId, to: users.olga.id, data: { sdp: 'x'.repeat(30000) } });
  assert.equal(huge.error, 'invalid_signal');
  await emit(sa, 'call:leave', { callId });
});

test('stray words: noise is not delivered and the speaking caption is cleared; "1" is read as "bir"', async () => {
  const { sa, sb, callId } = await directCall('ali', 'john');
  await emit(sa, 'call:interim', { callId, text: 'hmm' });
  const cleared = once(sb, 'call:interim');
  const noPhrase = nothing(sb, 'call:phrase', 400);
  // Wait for the first (non-empty) interim, then expect the clearing one.
  await emit(sa, 'call:phrase', { callId, text: 'hmm 2 3' });
  const first = await cleared;
  const clearing = first.text === '' ? first : await once(sb, 'call:interim');
  assert.equal(clearing.text, '');
  await noPhrase;

  const heard = once(sb, 'call:phrase');
  await emit(sa, 'call:phrase', { callId, text: '1 oz kutib turing' });
  const p = await heard;
  assert.equal(p.original, 'bir oz kutib turing');
  assert.equal(p.text, 'en:bir oz kutib turing');
  await emit(sa, 'call:leave', { callId });
});
