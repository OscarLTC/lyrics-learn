export function parseLrc(text) {
  const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\s*\]/i)?.[1] ?? 0) / 1000;
  const entries = new Map();
  for (const row of text.split(/\r?\n/)) {
    const prefix = row.trim().match(/^(?:\[\d+:\d{2}(?:[.:]\d{1,3})?\]\s*)+/)?.[0];
    if (!prefix) continue;
    const lyric = row.trim().slice(prefix.length).trim();
    for (const stamp of prefix.matchAll(/\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g)) {
      const [, minutes, seconds, fraction = '0'] = stamp;
      if (Number(seconds) >= 60) continue;
      const start = Math.max(0, Number(minutes) * 60 + Number(seconds) + Number(`0.${fraction}`) + offset);
      if (lyric || !entries.has(start)) entries.set(start, lyric);
    }
  }
  const timeline = [...entries].sort(([a], [b]) => a - b);
  return timeline.flatMap(([start, text], index) =>
    /[\p{L}\p{N}]/u.test(text) ? [{ start, end: timeline[index + 1]?.[0], text }] : []);
}

export function videoId(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    let id;
    if (url.hostname === 'youtu.be') id = url.pathname.split('/')[1];
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)) {
      if (url.pathname === '/watch') id = url.searchParams.get('v');
      else id = url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)\/?$/)?.[1];
    }
    return /^[\w-]{11}$/.test(id ?? '') ? id : null;
  } catch {
    return null;
  }
}

const wordPattern = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

export function makeExercise(line, level, random = Math.random) {
  line = line.normalize('NFC');
  const tokens = [...line.matchAll(wordPattern)];
  const count = level === 'hard' ? tokens.length : level === 'medium' ? Math.ceil(tokens.length / 2) : 1;
  const available = tokens.map((_, index) => index);
  const hidden = new Set();
  while (available.length && hidden.size < count) {
    hidden.add(available.splice(Math.floor(random() * available.length), 1)[0]);
  }
  const parts = [];
  const expected = [];
  let cursor = 0;
  tokens.forEach(([word], position) => {
    if (!hidden.has(position)) return;
    const start = tokens[position].index;
    if (start > cursor) parts.push({ text: line.slice(cursor, start) });
    parts.push({ slots: Array.from(word, (character) => /['’]/.test(character) ? character : null) });
    expected.push(word);
    cursor = start + word.length;
  });
  if (cursor < line.length) parts.push({ text: line.slice(cursor) });
  return {
    parts,
    expected: expected.join(' '),
  };
}

export function answerLetters(value) {
  return value.normalize('NFC').match(/[\p{L}\p{N}]/gu) ?? [];
}

export function letterFeedback(answer, expected) {
  const target = answerLetters(expected);
  return answerLetters(answer).map((character, index) => ({
    character, correct: character.toLowerCase() === target[index]?.toLowerCase(),
  }));
}

export function matches(answer, expected) {
  return answerLetters(answer).join('').toLowerCase() === answerLetters(expected).join('').toLowerCase();
}
