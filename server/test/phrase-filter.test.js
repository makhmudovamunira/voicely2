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

// ---------- Stray words and numbers (second round) ----------
import { makeCumulativeTrimmer } from '../phrase-filter.js';
import { addsNumbers } from '../translate.js';
import { isLikelyNoise } from '../stt.js';

test('Uzbek/Turkish "bir" written as the digit 1 becomes the word again', () => {
  assert.equal(cleanPhrase('1 oz kutib turing', 'uz'), 'bir oz kutib turing');
  assert.equal(cleanPhrase('Menga 1 kun kerak', 'uz'), 'Menga bir kun kerak');
  assert.equal(cleanPhrase('1 şey soracağım', 'tr'), 'bir şey soracağım');
  // Real numbers stay: not followed by a word, other digits, other languages.
  assert.equal(cleanPhrase('soat 1 da', 'uz'), 'soat bir da');
  assert.equal(cleanPhrase('narxi 15 ming', 'uz'), 'narxi 15 ming');
  assert.equal(cleanPhrase('xona 21', 'uz'), 'xona 21');
  assert.equal(cleanPhrase('I need 1 minute', 'en'), 'I need 1 minute');
});

test('filler sounds alone are dropped, real short answers are kept', () => {
  for (const f of ['hmm', 'Mm.', 'uh um', 'ээ', 'Хм', 'eh']) assert.equal(cleanPhrase(f, 'uz'), '', f);
  for (const w of ['ha', 'yo\'q', 'Да', 'ага', 'OK', 'evet']) assert.notEqual(cleanPhrase(w, 'uz'), '', w);
});

test('Android repeated sentence starts are trimmed to the new words', () => {
  const trim = makeCumulativeTrimmer();
  assert.equal(trim('Salom'), 'Salom');
  assert.equal(trim('salom qalaysan'), 'qalaysan');
  assert.equal(trim('Salom qalaysan, yaxshimisan?'), 'yaxshimisan?');
  assert.equal(trim('salom qalaysan yaxshimisan'), ''); // the same again
  assert.equal(trim('Ertaga uchrashamiz'), 'Ertaga uchrashamiz'); // a new sentence
  const other = makeCumulativeTrimmer(10);
  other('Bir');
  return new Promise((r) => setTimeout(() => { assert.equal(other('Bir ikki'), 'Bir ikki'); r(); }, 30));
});

test('a translation that adds numbers the speaker never said is detected', () => {
  assert.equal(addsNumbers('Salom qalaysan', 'Hello 2 how are you 2019'), true);
  assert.equal(addsNumbers('soat 5 da', 'at 5 o\'clock'), false);
  assert.equal(addsNumbers('Salom', 'Hello'), false);
});

test('Azure: one or two unsure words are noise, longer phrases are kept', () => {
  assert.equal(isLikelyNoise('Hm yes', 0.35), true);
  assert.equal(isLikelyNoise('Yes', 0.8), false);
  assert.equal(isLikelyNoise('Ertaga soat beshda uchrashamiz', 0.45), false);
  assert.equal(isLikelyNoise('anything at all here', 0.2), true);
  assert.equal(isLikelyNoise('Yes', null), false);
});
