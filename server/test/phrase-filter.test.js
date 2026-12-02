import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPhrase, makeDeduper } from '../phrase-filter.js';

test('stray numbers and noise are dropped', () => {
  for (const noise of ['1', '2 3', '100', '12 34 56', '.', '?!', 'a', '1 2 3 a', '  ']) {
    assert.equal(cleanPhrase(noise), '', `should drop "${noise}"`);
  }
});

test('real phrases are kept, numbers inside sentences too', () => {
  assert.equal(cleanPhrase('Salom'), 'Salom');
  assert.equal(cleanPhrase('  Ertaga  soat 5 da uchrashamiz '), 'Ertaga soat 5 da uchrashamiz');
  assert.equal(cleanPhrase('Привет, как дела?'), 'Привет, как дела?');
  assert.equal(cleanPhrase('OK'), 'OK');
});

test('a phrase repeated right away by the same speaker is a duplicate', () => {
  const dup = makeDeduper(1000);
  assert.equal(dup(1, 'Salom dunyo'), false);
  assert.equal(dup(1, 'salom dunyo'), true);
  assert.equal(dup(2, 'Salom dunyo'), false);
});
