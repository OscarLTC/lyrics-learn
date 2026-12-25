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

const contractions = new Map();

function pair(short, long) {
  for (const [from, to] of [[short, long], [long, short]]) {
    contractions.set(from, [...contractions.get(from) ?? [], answerLetters(to)]);
  }
}

for (const [endings, words] of [
  [{ "'m": ['am'] }, 'i'],
  [{ "'re": ['are'] }, 'you we they there what who'],
  [{ "'s": ['is', 'has'] }, 'he she it that there here what who where how'],
  [{ "'ll": ['will'], "'d": ['would', 'had'] }, 'i you he she it we they that there who'],
  [{ "'ve": ['have'] }, 'i you we they who could would should might must'],
  [{ "n't": ['not'] }, 'is are was were do does did have has had could would should must need'],
]) {
  for (const word of words.split(' ')) {
    for (const [ending, expansions] of Object.entries(endings)) {
      for (const expansion of expansions) pair(word + ending, `${word} ${expansion}`);
    }
  }
}
for (const [short, ...long] of [
  ["can't", 'can not', 'cannot'], ["won't", 'will not'], ["let's", 'let us'], ["y'all", 'you all'],
  ['gonna', 'going to'], ['wanna', 'want to', 'want a'], ['gotta', 'got to', 'got a'],
  ['gimme', 'give me'], ['lemme', 'let me'], ['kinda', 'kind of'], ['sorta', 'sort of'],
  ['outta', 'out of'], ['cause', 'because'],
]) {
  for (const expansion of long) pair(short, expansion);
}

const sameLetter = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const startsWith = (letters, start, part) => part.every((letter, i) => sameLetter(letters[start + i], letter));
const differences = (a, b) => Array.from({ length: Math.max(a.length, b.length) })
  .filter((_, i) => !sameLetter(a[i], b[i])).length;

// Each phrase is one expected word, or two that have a contraction, with every accepted spelling.
function acceptedPhrases(expected) {
  const words = expected.normalize('NFC').match(wordPattern) ?? [];
  const phrase = (group) => {
    const key = group.join(' ').toLowerCase().replaceAll('’', "'");
    return { size: group.length, spellings: [answerLetters(group.join('')), ...contractions.get(key) ?? []] };
  };
  return words.map((word, index) => {
    const next = words[index + 1];
    const joined = next && phrase([word, next]);
    return joined?.spellings.length > 1 ? [phrase([word]), joined] : [phrase([word])];
  });
}

/**
 * Compare an answer with the expected text word by word. Case, spaces and punctuation are ignored,
 * and contractions match their long form. `slots` has one entry per expected letter, undefined until
 * it is reached, so a mistake in one word does not shift the feedback for the words after it.
 */
export function checkAnswer(answer, expected) {
  const phrases = acceptedPhrases(expected);
  const typed = [];
  const wordEnds = [];
  for (const word of answer.normalize('NFC').split(/(?<=\s)/)) {
    typed.push(...answerLetters(word));
    if (/\s$/.test(word) && typed.length > (wordEnds.at(-1) ?? 0)) wordEnds.push(typed.length);
  }

  const memo = new Map();
  // Cheapest way to read the letters from `start` as the expected words from `index`.
  function read(index, start) {
    if (start === typed.length || index === phrases.length) return { cost: typed.length - start };
    const key = `${index}:${start}`;
    if (memo.has(key)) return memo.get(key);
    let best = { cost: Infinity };
    const consider = (step, cost) => {
      if (cost >= best.cost) return;
      const next = read(index + step.size, step.end);
      if (cost + next.cost < best.cost) best = { ...step, start, next, cost: cost + next.cost };
    };
    for (const { size, spellings } of phrases[index]) {
      const letters = spellings[0];
      for (const spelling of spellings) {
        const end = start + spelling.length;
        if (startsWith(typed, start, spelling)) consider({ size, letters, end, state: 'right' }, 0);
        else if (end > typed.length && startsWith(spelling, 0, typed.slice(start))) {
          consider({ size, letters, end: typed.length, state: 'partial' }, 0);
        }
      }
      const end = Math.min(start + letters.length, typed.length);
      consider({ size, letters, end, state: 'wrong' }, Math.max(1, differences(typed.slice(start, end), letters.slice(0, end - start))));
      for (const wordEnd of wordEnds.filter((position) => position > start).slice(0, spellings.length > 1 ? 2 : 1)) {
        const word = typed.slice(start, wordEnd);
        const cost = Math.min(...spellings.map((spelling) => differences(word, spelling)));
        consider({ size, letters, end: wordEnd, state: 'wrong', closed: true }, Math.max(1, cost));
      }
    }
    memo.set(key, best);
    return best;
  }

  const slots = [];
  let index = 0;
  let rightWords = 0;
  let pending = false;
  let step = read(0, 0);
  const correct = step.cost === 0;
  for (; step.state; step = step.next) {
    const { letters, start, end, size, state, closed } = step;
    const word = typed.slice(start, end);
    if (state === 'right') {
      rightWords += size;
      const literal = word.length === letters.length && startsWith(word, 0, letters);
      slots.push(...(literal ? word : letters).map((character) => ({ character, correct: true })));
    } else if (state === 'partial') {
      pending = true;
      slots.push(...word.slice(0, letters.length).map((character) => ({ character, correct: true })));
    } else {
      const length = closed ? letters.length : word.length;
      slots.push(...letters.slice(0, length).map((letter, i) => ({
        character: word[i] ?? '', correct: sameLetter(word[i], letter) && !(word.length > length && i === length - 1),
      })));
    }
    index += size;
  }
  const total = phrases.length;
  const expectedLength = answerLetters(expected).length;
  return {
    correct: correct && !pending && index === total && total > 0,
    complete: !pending && slots.length === expectedLength,
    extra: step.cost,
    slots,
    words: { right: rightWords, total },
  };
}
