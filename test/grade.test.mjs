import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAnswer, grade, normalize } from '../probe/grade.mjs';

test('takes the last ANSWER line', () => {
  assert.equal(extractAnswer('ANSWER: 1\nwait, redo\nANSWER: 42'), '42');
  assert.equal(extractAnswer('**ANSWER:** 7'), '** 7');
  assert.equal(extractAnswer('no final line here'), null);
  assert.equal(extractAnswer('ANSWER:   '), null);
  assert.equal(extractAnswer(null), null);
});

test('whole numbers survive separators, markup and units', () => {
  assert.equal(normalize('multiply', '1,234,567'), '1234567');
  assert.equal(normalize('multiply', '1 234 567.'), '1234567');
  assert.equal(normalize('multiply', '**4356235811**'), '4356235811');
  assert.equal(normalize('path', '42 km'), '42');
  assert.equal(normalize('trace', '−17'), '-17');
  assert.equal(normalize('trace', '-17'), '-17');
  assert.equal(normalize('count', 'seven'), null);
  assert.equal(normalize('multiply', '98765432109876543210'), '98765432109876543210');
});

test('register answers compare as three numbers in order', () => {
  assert.equal(normalize('register', 'a = 5, b = 03, c = 10'), '5,3,10');
  assert.equal(normalize('register', '5,3,10'), '5,3,10');
});

test('shuffle answers ignore spacing and case', () => {
  assert.equal(normalize('shuffle', 'd a c b'), 'DACB');
});

test('grade says right only for an exact match', () => {
  const task = { family: 'multiply', answer: '1234567' };
  assert.deepEqual(grade(task, 'so...\nANSWER: 1,234,567'), { ok: true, answer: '1,234,567' });
  assert.equal(grade(task, 'ANSWER: 1234568').ok, false);
  assert.equal(grade(task, 'I think it is 1234567').ok, false);
  assert.equal(grade({ family: 'register', answer: '5,3,10' }, 'ANSWER: 5, 3, 10').ok, true);
  assert.equal(grade({ family: 'register', answer: '5,3,10' }, 'ANSWER: 5, 10, 3').ok, false);
});
