// Live voice helpers (WebRTC itself is tested in a real browser by e2e/live-voice.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOfferer, originalVolume, ActivityLog } from '../src/rtc.js';

test('exactly one side of each pair sends the offer', () => {
  assert.equal(isOfferer(3, 7), true);
  assert.equal(isOfferer(7, 3), false);
  assert.equal(isOfferer('3', 12), true); // ids compared as numbers, not text
});

test('original voice is quieter than the translation and almost silent while it plays', () => {
  assert.equal(originalVolume({ enabled: false, ducked: false }), 0);
  const normal = originalVolume({ enabled: true, ducked: false });
  const ducked = originalVolume({ enabled: true, ducked: true });
  assert.ok(normal > ducked && normal < 1 && ducked > 0);
});

test('activity log: how much of a phrase overlapped the other side talking', () => {
  const log = new ActivityLog();
  log.set(true, 1000);
  log.set(false, 3000);
  assert.equal(log.overlap(1000, 3000, 5000), 1); // said entirely while they talked: an echo
  assert.equal(log.overlap(2000, 4000, 5000), 0.5);
  assert.equal(log.overlap(3500, 6000, 7000), 0); // after they stopped: really us
  log.set(true, 8000); // still talking now
  assert.equal(log.overlap(8000, 9000, 9000), 1);
});
