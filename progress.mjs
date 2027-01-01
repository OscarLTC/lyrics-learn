import { answerLetters } from './game.mjs';

/** The ways a lyric can be shown while speaking, from easiest to hardest. */
const LEVELS = ['shown', 'first', 'hidden'];
/** The share of a line's words that must be understood for the line to count as learned. */
const LEARNED = 0.85;

const storageKey = (song) => `lyric-lane:progress:${song}`;
// Lines are known by their words, so editing timestamps keeps the progress and a repeated chorus shares it.
const lineKey = (text) => answerLetters(text).join('').toLowerCase();
const levelOf = (level) => (LEVELS.includes(level) ? level : 'shown');

/** Read the saved progress of a song: for each line, the latest result at each level. */
export function loadProgress(song, storage) {
  try {
    const saved = JSON.parse((storage ?? window.localStorage).getItem(storageKey(song)));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

export function saveProgress(song, progress, storage) {
  try {
    (storage ?? window.localStorage).setItem(storageKey(song), JSON.stringify(progress));
  } catch { /* Storage can be blocked or full. Progress then lasts until the page closes. */ }
}

/** Split the result of a recording into its lyric lines, with the share of words understood in each. */
export function lineResults(text, words) {
  let offset = 0;
  return text.split('\n').map((line) => {
    const end = offset + line.length;
    const own = words.filter(({ start }) => start >= offset && start < end);
    offset = end + 1;
    return { text: line, ratio: own.length ? own.filter(({ right }) => right).length / own.length : 0 };
  });
}

export function recordLine(progress, text, level, ratio) {
  const key = lineKey(text);
  if (key) progress[key] = { ...progress[key], [levelOf(level)]: Math.round(ratio * 100) / 100 };
}

/** A line is learned at a level once its latest result there, or at a harder level, was good enough. */
export function isLearned(progress, text, level) {
  const entry = progress[lineKey(text)];
  return LEVELS.slice(LEVELS.indexOf(levelOf(level))).some((harder) => entry?.[harder] >= LEARNED);
}
