const wordPattern = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu;
const timestampPrefix = /^\s*(?:\[\d+:[0-5]\d(?:[.:]\d{1,3})?\]\s*)+/;
const copiedTimestamp = /^\s*(?:\d{1,2}:)?\d{1,3}:[0-5]\d(?:[.,]\d{1,3})?(?:\s+|$)/;
const referenceMetadata = /^(?:\[[^\]]+\]|(?:artist|title|track|album|author|offset|length|by):\s*.+|https?:\/\/\S+)$/i;
const maxWords = 1200;

const normalize = (word) => word.normalize('NFC').toLowerCase().replaceAll('’', "'");

export function suggestSongSearch(title = '') {
  const cleaned = title.replace(/\s*[([]\s*(?:official\s+)?(?:music\s+video|video|audio|lyric\s+video|lyrics|visualizer)\s*[)\]]/gi, '').trim();
  const [, artist, track] = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/) ?? [];
  return { artist: artist ?? '', track: track ?? cleaned };
}

export function referenceSearchUrl(track, artist) {
  const url = new URL('https://lrclib.net/api/search');
  url.searchParams.set('track_name', track.trim());
  if (artist.trim()) url.searchParams.set('artist_name', artist.trim());
  return url;
}

export function availableReferences(records) {
  if (!Array.isArray(records)) return [];
  return records.filter((record) =>
    typeof record?.trackName === 'string' && typeof record.artistName === 'string' &&
    typeof record.plainLyrics === 'string' && record.plainLyrics.trim()
  ).slice(0, 5);
}

function timedWords(lrc) {
  const tokens = [];
  let offset = 0;
  lrc.split('\n').forEach((line, index) => {
    const prefix = line.match(timestampPrefix)?.[0];
    if (prefix) {
      for (const match of line.slice(prefix.length).matchAll(wordPattern)) {
        tokens.push({ word: match[0], index: offset + prefix.length + match.index, row: index + 1 });
      }
    }
    offset += line.length + 1;
  });
  return tokens;
}

function alignReference(lrc, reference) {
  const timed = timedWords(lrc);
  const tokens = reference.split(/\r?\n/).flatMap((row) => {
    const text = row.replace(timestampPrefix, '').replace(copiedTimestamp, '').trim();
    if (referenceMetadata.test(text)) return [];
    const matches = [...text.matchAll(wordPattern)];
    return matches.map(([word], i) => ({
      word, display: text.slice(i ? matches[i].index : 0, matches[i + 1]?.index ?? text.length).trim(),
    }));
  });
  const lyrics = tokens.map(({ word }) => word);
  if (!timed.length || !lyrics.length) throw new Error('Enter timestamped lyrics and paste the reference lyrics, not a link.');
  if (timed.length > maxWords || lyrics.length > maxWords) {
    throw new Error(`Compare up to ${maxWords} words at a time.`);
  }
  const draft = timed.map(({ word }) => normalize(word));
  const expected = lyrics.map(normalize);
  const width = expected.length + 1;
  const distance = new Uint16Array((draft.length + 1) * width);
  const cell = (i, j) => i * width + j;
  for (let i = 0; i <= draft.length; i++) distance[cell(i, 0)] = i;
  for (let j = 1; j <= expected.length; j++) distance[j] = j;
  for (let i = 1; i <= draft.length; i++) {
    for (let j = 1; j <= expected.length; j++) {
      distance[cell(i, j)] = Math.min(
        distance[cell(i - 1, j)] + 1,
        distance[cell(i, j - 1)] + 1,
        distance[cell(i - 1, j - 1)] + Number(draft[i - 1] !== expected[j - 1]),
      );
    }
  }

  const steps = [];
  let i = draft.length;
  let j = expected.length;
  while (i || j) {
    const equal = i > 0 && j > 0 && draft[i - 1] === expected[j - 1];
    const score = distance[cell(i, j)];
    if (i && j && score === distance[cell(i - 1, j - 1)] + Number(!equal)) {
      steps.push({ equal, draftIndex: --i, referenceIndex: --j });
    } else if (i && score === distance[cell(i - 1, j)] + 1) {
      steps.push({ draftIndex: --i });
    } else {
      steps.push({ referenceIndex: --j });
    }
  }
  steps.reverse();
  const similarity = steps.filter((step) => step.equal).length / Math.max(draft.length, expected.length);
  return { timed, tokens, lyrics, steps, similarity };
}

export function compareReference(lrc, reference) {
  const { timed, lyrics, steps, similarity } = alignReference(lrc, reference);
  const suggestions = [];
  const manual = [];
  let unmatched = 0;
  for (let start = 0; start < steps.length;) {
    if (steps[start].equal) {
      start++;
      continue;
    }
    let end = start + 1;
    while (end < steps.length && !steps[end].equal) end++;
    const block = steps.slice(start, end);
    const heard = block.flatMap((step) => step.draftIndex === undefined ? [] : [timed[step.draftIndex]]);
    const referenceWords = block.flatMap((step) => step.referenceIndex === undefined ? [] : [lyrics[step.referenceIndex]]);
    const first = heard[0];
    const last = heard.at(-1);
    const to = referenceWords.join(' ');
    const from = first && last ? lrc.slice(first.index, last.index + last.word.length) : '';
    const separable = first?.row === last?.row && /^[\p{L}\p{N}\p{M}'’\t ]+$/u.test(from);
    const anchored = steps[start - 1]?.equal && steps[end]?.equal;
    if (similarity >= 0.55 && anchored && separable && heard.length === referenceWords.length && heard.length <= 3) {
      suggestions.push({ row: first.row, start: first.index, from, to });
    } else {
      unmatched += block.length;
      const nearby = steps[start - 1]?.draftIndex ?? steps[end]?.draftIndex;
      manual.push({
        row: first?.row ?? timed[nearby]?.row,
        from: heard.map(({ word }) => word).join(' '),
        to,
      });
    }
    start = end;
  }
  return { suggestions, unmatched, manual, similarity };
}

export function buildFullReferenceDraft(lrc, reference) {
  const { timed, tokens, steps, similarity } = alignReference(lrc, reference);
  if (!similarity) throw new Error('No matching words to align. Check that the reference is for this song.');
  const nextAligned = new Array(steps.length);
  let next;
  for (let i = steps.length - 1; i >= 0; i--) {
    nextAligned[i] = next;
    if (steps[i].draftIndex !== undefined && steps[i].referenceIndex !== undefined) next = steps[i];
  }
  const rows = new Map(timed.map(({ row }) => [row, []]));
  const inferredRows = new Set();
  let previous;
  for (const [index, step] of steps.entries()) {
    if (step.referenceIndex === undefined) {
      inferredRows.add(timed[step.draftIndex].row);
      continue;
    }
    let target = step.draftIndex;
    if (target === undefined) {
      const following = nextAligned[index];
      if (!previous) target = following.draftIndex;
      else if (!following) target = previous.draftIndex;
      else {
        const fraction = (step.referenceIndex - previous.referenceIndex) / (following.referenceIndex - previous.referenceIndex);
        target = Math.round(previous.draftIndex + fraction * (following.draftIndex - previous.draftIndex));
      }
    } else {
      previous = step;
    }
    const row = timed[target].row;
    rows.get(row).push(tokens[step.referenceIndex].display);
    if (!step.equal) inferredRows.add(row);
  }
  const draft = lrc.split('\n').map((line, index) => {
    const words = rows.get(index + 1);
    if (!words) return line;
    if (!words.length) inferredRows.add(index + 1);
    const prefix = line.match(timestampPrefix)[0].trimEnd();
    return prefix + (words.length ? ' ' + words.join(' ') : '') + (line.endsWith('\r') ? '\r' : '');
  }).join('\n');
  return { draft, inferredLines: inferredRows.size, similarity };
}

export function applyReferenceSuggestion(lrc, { start, from, to }) {
  if (lrc.slice(start, start + from.length) !== from) throw new Error('The draft changed. Compare again.');
  return lrc.slice(0, start) + to + lrc.slice(start + from.length);
}
