import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerLetters, letterFeedback, makeExercise, matches, parseLrc, videoId } from './game.mjs';

test('sorts LRC timestamps and preserves repeated lines', () => {
  assert.deepEqual(parseLrc('[ar:Example]\n[00:10.50][00:20.5] Again\n[00:02] First'), [
    { start: 2, end: 10.5, text: 'First' },
    { start: 10.5, end: 20.5, text: 'Again' },
    { start: 20.5, end: undefined, text: 'Again' },
  ]);
});

test('uses blank cues as segment boundaries and handles offsets', () => {
  assert.deepEqual(parseLrc('[offset:-500]\n[00:00.25] Start\n[00:03.000]\n[00:90] Invalid'), [
    { start: 0, end: 2.5, text: 'Start' },
  ]);
  assert.deepEqual(parseLrc('Untimed words\n[ar:Example]'), []);
});

test('accepts supported YouTube link formats and rejects lookalike hosts', () => {
  const id = 'abcdefghijk';
  for (const url of [
    `https://youtu.be/${id}?t=21`,
    `https://www.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/shorts/${id}`,
  ]) assert.equal(videoId(url), id);
  assert.equal(videoId(`https://youtube.com.example.org/watch?v=${id}`), null);
  assert.equal(videoId('https://www.youtube.com/watch?v=too-short'), null);
});

test('difficulty controls how many words are hidden without reordering answers', () => {
  const line = "I can't hear you.";
  const chooseLast = () => 0.99;
  assert.deepEqual(makeExercise(line, 'easy', chooseLast), {
    parts: [{ text: "I can't hear " }, { slots: [null, null, null] }, { text: '.' }],
    expected: 'you',
  });
  assert.deepEqual(makeExercise(line, 'medium', chooseLast), {
    parts: [
      { text: "I can't " }, { slots: [null, null, null, null] }, { text: ' ' },
      { slots: [null, null, null] }, { text: '.' },
    ],
    expected: 'hear you',
  });
  const hard = makeExercise(line, 'hard', chooseLast);
  assert.equal(hard.expected, "I can't hear you");
  assert.deepEqual(hard.parts.filter((part) => part.slots).map((part) => part.slots.length), [1, 5, 4, 3]);
  assert.deepEqual(hard.parts[2].slots, [null, null, null, "'", null]);
  assert.equal(hard.parts.filter((part) => part.text).map((part) => part.text).join(''), '   .');
});

test('maps letters in order while ignoring punctuation and spaces', () => {
  assert.deepEqual(answerLetters('  '), []);
  assert.deepEqual(answerLetters('cafe\u0301'), ['c', 'a', 'f', 'é']);
  assert.deepEqual(letterFeedback('C-a,x', 'cat'), [
    { character: 'C', correct: true }, { character: 'a', correct: true }, { character: 'x', correct: false },
  ]);
});

test('ignores capitalization, all whitespace and punctuation, not spelling or letter order', () => {
  assert.ok(matches('  I CAN’T   HEAR YOU! ', "I can't hear you"));
  assert.ok(matches('icanthearyou', "I can't hear you"));
  assert.ok(matches('youcouldsetthebarbeyondthestars', 'You could set the bar, Beyond the stars'));
  assert.ok(!matches('icanthearyoux', "I can't hear you"));
  assert.ok(!matches('you hear', 'hear you'));
});
