// Browser end-to-end check of a real call between two Chromium windows with
// fake microphones: the live voice (WebRTC) connects both ways, and a phrase
// arrives translated on the other side. Needs PostgreSQL and a built client
// (npm run build). Run: npm run test:e2e
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

process.env.TRANSLATE_PROVIDER = 'mock';
process.env.TTS_PROVIDER = 'browser';
process.env.PORT = process.env.E2E_PORT || '3470';
delete process.env.SMTP_HOST;
const base = `http://localhost:${process.env.PORT}`;

const { server } = await import('../server/index.js');
const { pool } = await import('../server/db.js');
await new Promise((r) => (server.listening ? r() : server.once('listening', r)));

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

const uniq = Date.now();
const ali = await api('/api/auth/register', { method: 'POST', body: { name: 'Ali', email: `ali${uniq}@e2e.dev`, password: 'secret12', language: 'uz' } });
const john = await api('/api/auth/register', { method: 'POST', body: { name: 'John', email: `john${uniq}@e2e.dev`, password: 'secret12', language: 'en' } });
await api('/api/conversations/direct', { method: 'POST', token: ali.token, body: { email: john.user.email } });

const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
let failed = false;
try {
  const open = async (token) => {
    const ctx = await browser.newContext({ permissions: ['microphone'] });
    await ctx.addInitScript((t) => {
      localStorage.setItem('voicely_token', t);
      // Fake browser speech recognition: window.__say(text) delivers a final result.
      const live = new Set();
      class FakeRecognition {
        start() { live.add(this); }
        abort() { live.delete(this); setTimeout(() => this.onend?.(), 0); }
        stop() { this.abort(); }
      }
      // Keep the peer connections reachable to read their stats.
      const Real = window.RTCPeerConnection;
      window.__pcs = [];
      window.RTCPeerConnection = class extends Real { constructor(...a) { super(...a); window.__pcs.push(this); } };
      window.webkitSpeechRecognition = FakeRecognition;
      window.SpeechRecognition = FakeRecognition;
      window.__say = (text) => {
        for (const rec of live) {
          const alt = { transcript: text, confidence: 0.9 };
          const result = Object.assign([alt], { isFinal: true });
          rec.onresult?.({ resultIndex: 0, results: [result] });
        }
        return live.size;
      };
    }, token);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    await page.goto(base);
    return page;
  };
  const pa = await open(ali.token);
  const pb = await open(john.token);

  await pa.locator('.quick-call').first().click();
  await pb.locator('.round-btn.accept').click({ timeout: 10000, force: true });

  // Live voice connected on both sides (WebRTC through the server's signalling).
  await pa.locator('.live-badge', { hasText: 'jonli ovoz ulandi' }).waitFor({ timeout: 15000 });
  await pb.locator('.live-badge', { hasText: 'live voice connected' }).waitFor({ timeout: 15000 });
  console.log('ok - live voice connected both ways');
  await pa.waitForTimeout(1500);
  for (const [name, page] of [['Ali', pa], ['John', pb]]) {
    const bytes = await page.evaluate(async () => {
      let total = 0;
      for (const pc of window.__pcs) {
        if (pc.connectionState !== 'connected') continue;
        (await pc.getStats()).forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'audio') total += r.bytesReceived; });
      }
      return total;
    });
    assert.ok(bytes > 1000, `${name} received only ${bytes} bytes of voice`);
  }
  console.log('ok - voice audio is flowing both ways');

  // Ali's (fake) speech recogniser hears a phrase; John sees it in English.
  await pa.evaluate(() => window.__say('1 oz kutib turing'));
  await pb.locator('.call-transcript .said', { hasText: '[en] bir oz kutib turing' }).waitFor({ timeout: 10000 });
  console.log('ok - phrase arrives translated, "1" read as "bir"');

  // Filler noise is not delivered.
  await pa.evaluate(() => window.__say('hmm 2 3'));
  await pa.evaluate(() => window.__say('Ertaga uchrashamiz'));
  await pb.locator('.call-transcript .said', { hasText: '[en] Ertaga uchrashamiz' }).waitFor({ timeout: 10000 });
  assert.equal(await pb.locator('.call-transcript .said', { hasText: 'hmm' }).count(), 0);
  console.log('ok - noise is not delivered');

  // Turning the live voice off and on again keeps the call.
  await pb.locator('.round-btn', { hasText: '🗣️' }).click();
  await pb.locator('.round-btn', { hasText: '🗣️' }).click();
  assert.equal(await pb.locator('.call-screen').count(), 1);
  console.log('ok - live voice toggle keeps the call');

  // Group call with three people: everyone's voice reaches everyone (mesh), and a
  // Russian listener gets the phrase in Russian.
  await pa.locator('.round-btn.hangup').click();
  await pa.locator('.call-screen').waitFor({ state: 'detached', timeout: 10000 });
  await pb.locator('.call-screen').waitFor({ state: 'detached', timeout: 10000 });
  const olga = await api('/api/auth/register', { method: 'POST', body: { name: 'Olga', email: `olga${uniq}@e2e.dev`, password: 'secret12', language: 'ru' } });
  const g = await api('/api/conversations/group', { method: 'POST', token: ali.token, body: { name: 'Jamoa' } });
  const inv = await api('/api/invites', { method: 'POST', token: ali.token, body: { conversationId: g.id } });
  for (const u of [john, olga]) await api(`/api/invites/${inv.token}/accept`, { method: 'POST', token: u.token });
  const pc = await open(olga.token);
  await pa.reload();
  await pb.reload();
  await pa.locator('.conv-row', { hasText: 'Jamoa' }).locator('.quick-call').click();
  await pb.locator('.round-btn.accept').click({ timeout: 10000, force: true });
  await pc.locator('.round-btn.accept').click({ timeout: 10000, force: true });
  for (const page of [pa, pb, pc]) {
    await page.waitForFunction(() => window.__pcs.filter((x) => x.connectionState === 'connected').length >= 2, null, { timeout: 15000 });
  }
  console.log('ok - group call: live voice connected between all three');
  await pb.evaluate(() => window.__say('Hello everyone'));
  await pc.locator('.call-transcript .said', { hasText: '[ru] Hello everyone' }).waitFor({ timeout: 10000 });
  await pa.locator('.call-transcript .said', { hasText: '[uz] Hello everyone' }).waitFor({ timeout: 10000 });
  console.log('ok - group call: each listener gets their own language');
} catch (err) {
  failed = true;
  console.error('not ok -', err.message);
} finally {
  await browser.close();
  server.close();
  await pool.end();
  process.exit(failed ? 1 : 0);
}
