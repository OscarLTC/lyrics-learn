import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionsToLrc, parseCaptions } from './captions.mjs';
import { parseLrc } from './game.mjs';

test('converts WebVTT with settings and inline tags while retaining gaps', () => {
  const cues = parseCaptions('WEBVTT\n\nNOTE ignore\nTest\n\n00:01.125 --> 00:03.250 align:start\n<i>Here</i> &amp; now\n\n00:05.000 --> 00:07.410\nIt is time');
  assert.deepEqual(cues, [
    { start: 1.125, end: 3.25, text: 'Here & now' },
    { start: 5, end: 7.41, text: 'It is time' },
  ]);
  const lrc = captionsToLrc(cues);
  assert.equal(lrc, '[00:01.125] Here & now\n[00:03.250]\n[00:05.000] It is time\n[00:07.410]');
  assert.deepEqual(parseLrc(lrc), cues);
});

test('parses SRT indices, CRLF, hour timestamps and multiline text', () => {
  assert.deepEqual(parseCaptions('1\r\n01:00:02,250 --> 01:00:05,000\r\nOne\r\nline\r\n'), [
    { start: 3602.25, end: 3605, text: 'One line' },
  ]);
});

test('rejects untimed and backwards cues', () => {
  assert.deepEqual(parseCaptions('Nothing here\n\n00:02.000 --> 00:01.000\nBackwards'), []);
});

test('joins nearby fragmented cues without merging across a pause', async () => {
  const { phraseCues } = await import('./captions.mjs');
  const cues = [
    { start: 0, end: 1, text: 'I walked to the' },
    { start: 1.1, end: 2, text: 'end of the street.' },
    { start: 2, end: 3, text: 'I waited because' },
    { start: 4, end: 5, text: 'nobody came.' },
  ];
  assert.deepEqual(phraseCues(cues), [
    { start: 0, end: 2, text: 'I walked to the end of the street.' },
    cues[2],
    cues[3],
  ]);
  assert.equal(cues[0].end, 1);
});
