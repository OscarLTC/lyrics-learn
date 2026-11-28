function timestamp(value) {
  const parts = value.replace(',', '.').split(':').map(Number);
  return parts.reduce((seconds, part) => seconds * 60 + part, 0);
}

export function parseCaptions(input) {
  const stamp = '(?:\\d+:)?\\d{2}:\\d{2}[.,]\\d{3}';
  const timing = new RegExp('^(' + stamp + ')\\s+-->\\s+(' + stamp + ')(?:\\s|$)');
  const cues = [];
  for (const block of input.replace(/^\uFEFF/, '').trim().split(/\r?\n[ \t]*\r?\n/)) {
    const rows = block.split(/\r?\n/).map((row) => row.trim());
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(rows[0])) continue;
    const match = timing.exec(rows[0]) ?? timing.exec(rows[1] ?? '');
    if (!match) continue;
    const start = timestamp(match[1]);
    const end = timestamp(match[2]);
    const text = rows.slice(timing.test(rows[0]) ? 1 : 2).join(' ')
      .replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g,
        (entity) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&lrm;': '', '&rlm;': '' })[entity])
      .replace(/\s+/g, ' ').trim();
    if (end > start && /[\p{L}\p{N}]/u.test(text)) cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function lrcStamp(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  const pad = (value, width) => String(value).padStart(width, '0');
  return `[${pad(Math.floor(milliseconds / 60000), 2)}:${pad(Math.floor(milliseconds / 1000) % 60, 2)}.${pad(milliseconds % 1000, 3)}]`;
}

// Only join strong signs of continuation; a cue without word timing cannot be split safely.
export function phraseCues(cues) {
  const phrases = [];
  for (const cue of cues) {
    const previous = phrases.at(-1);
    const dangling = /(?:[,;:]|\b(?:the|a|an|and|or|but|because|if|to|of|with|that|when))$/iu;
    if (previous && cue.start >= previous.end && cue.start - previous.end <= 0.35
      && dangling.test(previous.text) && cue.end - previous.start <= 10) {
      previous.text += ` ${cue.text}`;
      previous.end = cue.end;
    } else {
      phrases.push({ ...cue });
    }
  }
  return phrases;
}

export function captionsToLrc(cues) {
  return cues.flatMap(({ start, end, text }, index) => {
    const line = `${lrcStamp(start)} ${text}`;
    return end < (cues[index + 1]?.start ?? Infinity) ? [line, lrcStamp(end)] : [line];
  }).join('\n');
}
