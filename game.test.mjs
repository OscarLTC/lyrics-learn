import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerLetters, checkAnswer, makeExercise, parseLrc, videoId, compareSpeech, maskLyric, paceText } from './game.mjs';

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

const matches = (answer, expected) => checkAnswer(answer, expected).correct;
const shown = (answer, expected) => checkAnswer(answer, expected).slots
  .map(({ character, correct }) => correct ? character : `<${character}>`).join('');

test('maps letters in order while ignoring punctuation and spaces', () => {
  assert.deepEqual(answerLetters('  '), []);
  assert.deepEqual(answerLetters('cafe\u0301'), ['c', 'a', 'f', 'é']);
  assert.deepEqual(checkAnswer('C-a,x', 'cat').slots, [
    { character: 'C', correct: true }, { character: 'a', correct: true }, { character: 'x', correct: false },
  ]);
});

test('ignores capitalization, all whitespace and punctuation, not spelling or letter order', () => {
  assert.ok(matches('  I CAN’T   HEAR YOU! ', "I can't hear you"));
  assert.ok(matches('icanthearyou', "I can't hear you"));
  assert.ok(matches('youcouldsetthebarbeyondthestars', 'You could set the bar, Beyond the stars'));
  assert.ok(!matches('icanthearyoux', "I can't hear you"));
  assert.ok(!matches('you hear', 'hear you'));
  assert.ok(!matches('', 'hear you'));
});

test('accepts contractions and their long forms in both directions', () => {
  for (const [short, long] of [
    ["I'm here", 'I am here'], ['I’m here', 'I AM here'], ["he's gone", 'he has gone'], ["he's here", 'he is here'],
    ["I'd go", 'I would go'], ["they can't stop", 'they cannot stop'], ["we won't stop", 'we will not stop'],
    ["I'm not gonna go", 'I am not going to go'], ['I wanna go', 'I want to go'], ["'cause I should've", 'because I should have'],
  ]) {
    assert.ok(matches(long, short), `${long} for ${short}`);
    assert.ok(matches(short, long), `${short} for ${long}`);
  }
  assert.ok(matches('iamhere', "I'm here"));
  assert.ok(!matches('John is car', "John's car"));
  assert.ok(!matches('we will', 'well'));
  assert.ok(!matches('I are here', "I'm here"));
});

test('keeps each mistake inside its own word', () => {
  assert.equal(shown('her friend', 'here friend'), 'her<>friend');
  assert.equal(shown('heree friend', 'here friend'), 'her<e>friend');
  assert.equal(shown('i an here', "I'm here"), 'i<a>here');
  assert.deepEqual(checkAnswer('her friend', 'here friend').words, { right: 1, total: 2 });
});

test('does not flag a long form that is still being typed', () => {
  assert.equal(shown('I a', "I'm here"), 'Ia');
  assert.equal(shown('I am', "I'm here"), 'Im');
  const partial = checkAnswer('going t', 'gonna');
  assert.equal(partial.correct, false);
  assert.equal(partial.complete, false);
  assert.ok(partial.slots.every((slot) => slot.correct));
  assert.equal(checkAnswer('hear youx', 'hear you').extra, 1);
});

test('pace compares the time taken with the length of the line in the song', () => {
  assert.equal(paceText(3, 4.29), "Pace: 0.7× the song's speed (you took 4.3 s, the song takes 3.0 s).");
  assert.equal(paceText(3, 2), "Pace: 1.5× the song's speed (you took 2.0 s, the song takes 3.0 s).");
  assert.equal(paceText(3, 3.1), "Pace: right on the song's speed (you took 3.1 s, the song takes 3.0 s).");
  assert.equal(paceText(undefined, 2), '');
  assert.equal(paceText(3, null), '');
});

test('masks every word of a lyric, keeping punctuation and optionally first letters', () => {
  assert.equal(maskLyric("Don't stop, it's 1999!"), "___'_ ____, __'_ ____!");
  assert.equal(maskLyric("Don't stop, it's 1999!", true), "D__'_ s___, i_'_ 1___!");
  assert.equal(maskLyric('Café à Paris', true), 'C___ à P____');
});

test('compares speech by word and reports what was heard instead', () => {
  const result = compareSpeech('I count to tree before I sing.', 'I count to three, before I sing');
  assert.deepEqual([result.right, result.total], [6, 7]);
  assert.deepEqual(result.words[3], { text: 'three', start: 11, understood: false, heard: 'tree' });
  const missing = compareSpeech('hold hand', 'Hold your hand');
  assert.deepEqual(missing.words.map(({ understood }) => understood), [true, false, true]);
  assert.equal(missing.words[1].heard, '');
  assert.equal(compareSpeech('well hold your hand please', 'Hold your hand').right, 3);
  assert.deepEqual([compareSpeech('', 'Hold on').right, compareSpeech('', 'Hold on').total], [0, 2]);
});

test('speech accepts contractions, digits, dropped g and words that sound the same', () => {
  for (const [heard, lyric] of [
    ['I am going to stay', "I'm gonna stay"], ["I'm gonna stay", 'I am going to stay'], ['count to 3', 'Count to three'],
    ['walking home', "Walkin' home"], ['they are over their', "They're over there"], ['everyday', 'every day'],
  ]) {
    const { right, total } = compareSpeech(heard, lyric);
    assert.equal(right, total, `${heard} / ${lyric}`);
  }
  assert.equal(compareSpeech('sing', 'sin').right, 0);
  assert.equal(compareSpeech('sheep', 'ship').right, 0);
});
