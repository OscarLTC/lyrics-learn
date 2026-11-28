import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyReferenceSuggestion, availableReferences, buildFullReferenceDraft, compareReference, referenceSearchUrl, suggestSongSearch } from './reference.mjs';

test('replaces the whole lyric while preserving draft timestamps, pauses and metadata', () => {
  const lrc = '[ar:Local]\r\n[00:05.22] We greet our old firend.\r\n[00:08.00]\r\n[00:09.50] Then we go home home.';
  const reference = '[02:03.00] We greet our dear old friend.\n[02:06.00] Then we go home.';
  const result = buildFullReferenceDraft(lrc, reference);
  assert.equal(result.draft, '[ar:Local]\r\n[00:05.22] We greet our dear old friend.\r\n[00:08.00]\r\n[00:09.50] Then we go home.');
  assert.equal(result.inferredLines, 2);
});

test('does not overwrite the lyric without any textual anchors', () => {
  assert.throws(() => buildFullReferenceDraft('[00:05] One two', 'Bright skies'), /No matching words/);
});

test('suggests editable artist and title only when the video title has a clear separator', () => {
  assert.deepEqual(suggestSongSearch('Example Artist — A Song (Official Music Video)'), { artist: 'Example Artist', track: 'A Song' });
  assert.deepEqual(suggestSongSearch('A Song (Live) [Official Video]'), { artist: '', track: 'A Song (Live)' });
  assert.deepEqual(suggestSongSearch(), { artist: '', track: '' });
});

test('sends only artist and song title, and selects only plain-text references', () => {
  const url = referenceSearchUrl(' Rock & Roll ', ' A + B ');
  assert.equal(url.origin, 'https://lrclib.net');
  assert.equal(url.pathname, '/api/search');
  assert.deepEqual([...url.searchParams], [['track_name', 'Rock & Roll'], ['artist_name', 'A + B']]);
  const lyric = { trackName: 'Song', artistName: 'Artist', plainLyrics: 'The text', syncedLyrics: '[00:10] The text' };
  assert.deepEqual(availableReferences([null, { ...lyric, plainLyrics: ' ' }, lyric]), [lyric]);
});

test('suggests an anchored replacement while retaining every timestamp and newline', () => {
  const lrc = '[00:05.250] I need your light.\r\n[00:07.000]\r\n[00:09.000] Tonight.';
  const reference = '[Verse 1]\r\nI need your love tonight';
  const { suggestions, unmatched } = compareReference(lrc, reference);
  assert.equal(unmatched, 0);
  assert.deepEqual(suggestions, [{ row: 1, start: lrc.indexOf('light'), from: 'light', to: 'love' }]);
  assert.equal(applyReferenceSuggestion(lrc, suggestions[0]), lrc.replace('light', 'love'));
  assert.throws(() => applyReferenceSuggestion(lrc.replace('light', 'life'), suggestions[0]), /Compare again/i);
});

test('does not suggest inserting lyrics about an unmatched section', () => {
  const lrc = '[00:03.00] I can hear the train.';
  const result = compareReference(lrc, 'I can almost hear the train at night');
  assert.deepEqual(result.suggestions, []);
  assert.equal(result.unmatched, 3);
  assert.deepEqual(result.manual, [
    { row: 1, from: '', to: 'almost' },
    { row: 1, from: '', to: 'at night' },
  ]);
});

test('suggests short anchored phrases but leaves unanchored words for review', () => {
  const lrc = '[00:02.00] Today we hear the loud bell outside';
  const result = compareReference(lrc, 'Tonight we hear a quiet bell outside');
  assert.deepEqual(result.suggestions, [{ row: 1, start: lrc.indexOf('the loud'), from: 'the loud', to: 'a quiet' }]);
  assert.deepEqual(result.manual, [{ row: 1, from: 'Today', to: 'Tonight' }]);
});

test('compares the same words regardless of reference timestamps and metadata', () => {
  const lrc = '[00:03.50] We can meat yew by the river.\n[00:08.00] The wind is quiet.';
  const pasted = [
    '[ar:Example Artist]', 'Title: Example song', '[Verse 1]',
    '[02:15.57][03:10.50] We can meet you by the river.', '00:42 The wind is quiet.',
    'https://www.lyricsify.com/example',
  ].join('\r\n');
  const plain = 'We can meet you by the river.\nThe wind is quiet.';
  const result = compareReference(lrc, pasted);
  assert.deepEqual(result, compareReference(lrc, plain));
  assert.equal(result.suggestions.length, 1);
  assert.equal(applyReferenceSuggestion(lrc, result.suggestions[0]), lrc.replace('meat yew', 'meet you'));
});

test('does not replace words when the reference barely overlaps', () => {
  const result = compareReference('[00:01] We can meet you by the river', 'Birds from a distant place sing loudly');
  assert.ok(result.similarity < 0.55);
  assert.deepEqual(result.suggestions, []);
  assert.ok(result.manual.length);
});

test('ignores case, apostrophe style, and ordinary punctuation', () => {
  assert.deepEqual(compareReference("[00:05] I can't wait!", 'I CAN’T wait'), {
    suggestions: [], unmatched: 0, manual: [], similarity: 1,
  });
});
