import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLearned, lineResults, loadProgress, recordLine, saveProgress } from './progress.mjs';

test('a line is learned from its latest result at the same or a harder level', () => {
  const progress = {};
  recordLine(progress, 'Hold your hand!', 'first', 0.9);
  assert.equal(isLearned(progress, 'hold your hand', 'first'), true);
  assert.equal(isLearned(progress, 'Hold your hand', 'shown'), true);
  assert.equal(isLearned(progress, 'Hold your hand', 'hidden'), false);
  assert.equal(isLearned(progress, 'Another line', 'shown'), false);
  recordLine(progress, 'Hold your hand', 'first', 0.5);
  assert.equal(isLearned(progress, 'Hold your hand', 'shown'), false);
  recordLine(progress, '…', 'shown', 1);
  assert.deepEqual(Object.keys(progress), ['holdyourhand']);
});

test('splits a recording of several lines into a result for each line', () => {
  const words = [{ start: 0, right: true }, { start: 5, right: false }, { start: 10, right: true }, { start: 16, right: true }];
  assert.deepEqual(lineResults('Hold hand\nTake again', words), [
    { text: 'Hold hand', ratio: 0.5 },
    { text: 'Take again', ratio: 1 },
  ]);
  assert.deepEqual(lineResults('…', []), [{ text: '…', ratio: 0 }]);
});

test('progress is saved by song and survives blocked or damaged storage', () => {
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
  const progress = {};
  recordLine(progress, 'Hold your hand', 'hidden', 1);
  saveProgress('abc', progress, storage);
  assert.deepEqual(loadProgress('abc', storage), { holdyourhand: { hidden: 1 } });
  assert.deepEqual(loadProgress('other', storage), {});
  items.set('lyric-lane:progress:abc', '[1');
  assert.deepEqual(loadProgress('abc', storage), {});
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.deepEqual(loadProgress('abc', blocked), {});
  saveProgress('abc', progress, blocked);
});
