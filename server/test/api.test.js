// End-to-end API test. Needs a PostgreSQL database (DATABASE_URL) and runs
// with the mock translator so no network is used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioClient } from 'socket.io-client';

process.env.TRANSLATE_PROVIDER = 'mock';
process.env.TTS_PROVIDER = 'browser';
process.env.PORT = process.env.TEST_PORT || '3456';
delete process.env.SMTP_HOST;

const base = `http://localhost:${process.env.PORT}`;
let server, pool;
const uniq = Date.now();

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

const users = {};

before(async () => {
  ({ server } = await import('../index.js'));
  ({ pool } = await import('../db.js'));
  await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
});

after(async () => {
  server.close();
  await pool.end();
  setTimeout(() => process.exit(0), 100).unref();
});

test('register (no SMTP = auto verified) and login', async () => {
  for (const [key, lang] of [['ali', 'uz'], ['olga', 'ru'], ['john', 'en']]) {
    const r = await call('/api/auth/register', {
      method: 'POST',
      body: { name: key, email: `${key}${uniq}@test.dev`, password: 'secret12', language: lang },
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.token);
    users[key] = { ...r.data.user, token: r.data.token };
  }
  const dup = await call('/api/auth/register', { method: 'POST', body: { name: 'x', email: `ali${uniq}@test.dev`, password: 'secret12' } });
  assert.equal(dup.status, 409);
  const bad = await call('/api/auth/login', { method: 'POST', body: { email: `ali${uniq}@test.dev`, password: 'wrong' } });
  assert.equal(bad.status, 401);
  const ok = await call('/api/auth/login', { method: 'POST', body: { email: `ALI${uniq}@test.dev`, password: 'secret12' } });
  assert.equal(ok.status, 200);
});

test('direct chat translates per reader', async () => {
  const r = await call('/api/conversations/direct', { method: 'POST', token: users.ali.token, body: { email: users.olga.email } });
  assert.equal(r.status, 200);
  const again = await call('/api/conversations/direct', { method: 'POST', token: users.olga.token, body: { email: users.ali.email } });
  assert.equal(again.data.id, r.data.id, 'same direct conversation reused');

  const sent = await call(`/api/conversations/${r.data.id}/messages`, { method: 'POST', token: users.ali.token, body: { text: 'Salom' } });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.text, 'Salom');

  const olgaView = await call(`/api/conversations/${r.data.id}/messages`, { token: users.olga.token });
  assert.equal(olgaView.data.at(-1).text, '[ru] Salom');
  assert.equal(olgaView.data.at(-1).original, 'Salom');
  assert.equal(olgaView.data.at(-1).translated, true);

  const list = await call('/api/conversations', { token: users.olga.token });
  assert.equal(list.data[0].lastMessage.text, '[ru] Salom');
  assert.equal(list.data[0].unread, 1);

  const outsider = await call(`/api/conversations/${r.data.id}/messages`, { token: users.john.token });
  assert.equal(outsider.status, 404);
});

test('group via invite link + realtime delivery in each language', async () => {
  const g = await call('/api/conversations/group', { method: 'POST', token: users.ali.token, body: { name: 'Do\'stlar' } });
  const inv = await call('/api/invites', { method: 'POST', token: users.ali.token, body: { conversationId: g.data.id } });
  const token = inv.data.token;
  const preview = await call(`/api/invites/${token}`);
  assert.equal(preview.data.groupName, "Do'stlar");
  for (const u of ['olga', 'john']) {
    const a = await call(`/api/invites/${token}/accept`, { method: 'POST', token: users[u].token });
    assert.equal(a.data.conversationId, g.data.id);
  }

  const sockets = {};
  const received = {};
  await Promise.all(['olga', 'john', 'ali'].map((u) => new Promise((resolve, reject) => {
    const s = ioClient(base, { auth: { token: users[u].token }, transports: ['websocket'] });
    sockets[u] = s;
    s.on('connect', resolve);
    s.on('connect_error', reject);
    received[u] = new Promise((r) => s.on('message', r));
  })));

  const ack = await sockets.ali.timeout(5000).emitWithAck('message:send', { conversationId: g.data.id, text: 'Hammaga salom' });
  assert.equal(ack.ok, true);
  assert.equal((await received.olga).text, '[ru] Hammaga salom');
  assert.equal((await received.john).text, '[en] Hammaga salom');
  assert.equal((await received.ali).text, 'Hammaga salom');
  Object.values(sockets).forEach((s) => s.disconnect());

  const info = await call(`/api/conversations/${g.data.id}`, { token: users.john.token });
  assert.equal(info.data.members.length, 3);
});

test('personal invite opens a direct chat; bad invites rejected', async () => {
  const inv = await call('/api/invites', { method: 'POST', token: users.john.token, body: {} });
  const a = await call(`/api/invites/${inv.data.token}/accept`, { method: 'POST', token: users.olga.token });
  assert.equal(a.status, 200);
  const conv = await call(`/api/conversations/${a.data.conversationId}`, { token: users.john.token });
  assert.equal(conv.data.type, 'direct');
  const self = await call(`/api/invites/${inv.data.token}/accept`, { method: 'POST', token: users.john.token });
  assert.equal(self.status, 400);
  const bogus = await call('/api/invites/nope');
  assert.equal(bogus.status, 404);
});

test('language change re-translates history; auth required', async () => {
  const patch = await call('/api/me', { method: 'PATCH', token: users.olga.token, body: { language: 'tr' } });
  assert.equal(patch.data.user.language, 'tr');
  const list = await call('/api/conversations', { token: users.olga.token });
  const direct = list.data.find((c) => c.type === 'direct' && c.other?.id === users.ali.id);
  const msgs = await call(`/api/conversations/${direct.id}/messages`, { token: users.olga.token });
  assert.equal(msgs.data.at(-1).text, '[tr] Salom');
  const bad = await call('/api/me', { method: 'PATCH', token: users.olga.token, body: { language: 'xx' } });
  assert.equal(bad.status, 400);
  const anon = await call('/api/conversations');
  assert.equal(anon.status, 401);
});

function connect(u) {
  return new Promise((resolve, reject) => {
    const s = ioClient(base, { auth: { token: users[u].token }, transports: ['websocket'] });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}
const once = (s, ev) => new Promise((r) => s.once(ev, r));

test('translated voice call: ring, accept, phrases in each language, hang up', async () => {
  const conv = await call('/api/conversations/direct', { method: 'POST', token: users.ali.token, body: { email: users.john.email } });
  const ali = await connect('ali');
  const offline = await ali.timeout(5000).emitWithAck('call:start', { conversationId: conv.data.id });
  assert.equal(offline.error, 'nobody_online');

  const john = await connect('john');
  const ringing = once(john, 'call:incoming');
  const start = await ali.timeout(5000).emitWithAck('call:start', { conversationId: conv.data.id });
  assert.equal(start.ok, true, JSON.stringify(start));
  const invite = await ringing;
  assert.equal(invite.from.name, 'ali');

  const list = await call('/api/conversations', { token: users.john.token });
  assert.ok(list.data.find((c) => c.id === conv.data.id).activeCall);

  const connected = once(ali, 'call:state');
  const acc = await john.timeout(5000).emitWithAck('call:accept', { callId: invite.callId });
  assert.equal(acc.call.participants.length, 2);
  assert.equal((await connected).participants.length, 2);

  const johnHears = once(john, 'call:phrase');
  const aliOwn = once(ali, 'call:phrase');
  await ali.timeout(5000).emitWithAck('call:phrase', { callId: invite.callId, text: 'Qalaysan' });
  const heard = await johnHears;
  assert.equal(heard.text, '[en] Qalaysan');
  assert.equal(heard.lang, 'en');
  assert.equal(heard.voice, 'female');
  assert.equal((await aliOwn).mine, true);

  // Noise like stray numbers is never delivered.
  let noiseDelivered = false;
  const onNoise = (m) => { if (m.original === '1 2 3') noiseDelivered = true; };
  ali.on('call:phrase', onNoise);
  await john.timeout(5000).emitWithAck('call:phrase', { callId: invite.callId, text: '1 2 3' });
  const aliHears = once(ali, 'call:phrase');
  await john.timeout(5000).emitWithAck('call:phrase', { callId: invite.callId, text: 'I am fine' });
  assert.equal((await aliHears).text, '[uz] I am fine');
  assert.equal(noiseDelivered, false);
  ali.off('call:phrase', onNoise);

  const outsider = await connect('olga');
  const denied = await outsider.timeout(5000).emitWithAck('call:phrase', { callId: invite.callId, text: 'hi' });
  assert.equal(denied.ok, false);

  const ended = once(john, 'call:ended');
  await ali.timeout(5000).emitWithAck('call:leave', { callId: invite.callId });
  assert.equal((await ended).reason, 'hangup');

  const tts = await fetch(`${base}/api/tts?lang=uz&text=salom`, { headers: { Authorization: `Bearer ${users.ali.token}` } });
  assert.equal(tts.status, 503);
  [ali, john, outsider].forEach((s) => s.disconnect());
});

test('group call: everyone hears each phrase in their own language', async () => {
  const list = await call('/api/conversations', { token: users.ali.token });
  const group = list.data.find((c) => c.type === 'group');
  const [ali, olga, john] = await Promise.all(['ali', 'olga', 'john'].map(connect));
  const rings = [once(olga, 'call:incoming'), once(john, 'call:incoming')];
  const start = await ali.timeout(5000).emitWithAck('call:start', { conversationId: group.id });
  assert.equal(start.ok, true, JSON.stringify(start));
  const [inv] = await Promise.all(rings);
  await olga.timeout(5000).emitWithAck('call:accept', { callId: inv.callId });
  const acc = await john.timeout(5000).emitWithAck('call:accept', { callId: inv.callId });
  assert.equal(acc.call.participants.length, 3);

  const heard = [once(ali, 'call:phrase'), once(john, 'call:phrase')];
  await olga.timeout(5000).emitWithAck('call:phrase', { callId: inv.callId, text: 'Privet' });
  const [a, j] = await Promise.all(heard);
  assert.equal(a.text, '[uz] Privet');
  assert.equal(j.text, '[en] Privet');

  const state = once(ali, 'call:state');
  await john.timeout(5000).emitWithAck('call:leave', { callId: inv.callId });
  assert.equal((await state).participants.length, 2);
  const ended = once(ali, 'call:ended');
  await olga.timeout(5000).emitWithAck('call:leave', { callId: inv.callId });
  await ended;
  [ali, olga, john].forEach((s) => s.disconnect());
});
