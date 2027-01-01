import { answerLetters, checkAnswer, compareSpeech, makeExercise, maskLyric, paceText, parseLrc, videoId } from './game.mjs';
import { startRecording } from './recorder.mjs';
import { isLearned, lineResults, loadProgress, recordLine, saveProgress } from './progress.mjs';
import { captionsToLrc, parseCaptions, phraseCues } from './captions.mjs';
import { applyReferenceSuggestion, availableReferences, buildFullReferenceDraft, compareReference, referenceSearchUrl, suggestSongSearch } from './reference.mjs';

const ui = (id) => document.getElementById(id);
const demo = [
  'Take a breath and start again.',
  'I left my worries at the door.',
  'We can make it through the rain.',
  'The morning brings another chance.',
].map((text) => ({ text }));

let songLines = demo;
// What is practiced one at a time: the lines of the chosen section, or several of them joined.
let lines = demo;
let sectionStart = 0;
let sectionSize = demo.length;
let progressKey = 'demo';
let progress = {};
// Set when only unlearned lines were asked for and the section has none left.
let nothingToLearn = false;
let songId = null;
let index = 0;
let correct = 0;
let exercise;
let answered = false;
let advanceTimer;
let completionTimer;
let slotGroups = [];
let typingLetters = [];
let cursorSlot;
let player;
let ready = false;
let apiPromise;
let importVersion = 0;
let importController;
let progressAnimation;
let sourceVersion = 0;
let exportLrc = '';
let localPlayer;
let localUrl;
let localEnd;
let draftSource;
let playedIndex;
let youtubeBoundaryTimer;
let cueInProgress = false;
let demoSpeech;
let wordRequest = 0;
let wordSaid = false;
let advanceAtCueEnd = false;
const MAX_RECORDING_MS = 18000;
const MAX_TAKE_MS = 88000;
let understoodWords = [];
let recordState = 'idle';
let recording;
let recordingTimer;
let speechController;
let takeUrl;

function showStage(stage, focusId) {
  clearTimeout(completionTimer);
  completionTimer = undefined;
  closeOptions('source-options');
  closeOptions('practice-options');
  for (const id of ['start', 'review', 'practice', 'completion']) ui(id).hidden = id !== stage;
  if (focusId) ui(focusId).focus();
}

function closeOptions(id) {
  const panel = ui(id);
  if (panel.matches?.(':popover-open')) panel.hidePopover();
}

function clearYoutubeBoundary() {
  clearInterval(youtubeBoundaryTimer);
  youtubeBoundaryTimer = undefined;
}

function stopPlayback() {
  // A word that is still being fetched or said must not start over the song.
  wordRequest += 1;
  if (wordSaid) ui('word-audio').pause();
  cueInProgress = false;
  playedIndex = undefined;
  clearYoutubeBoundary();
  localEnd = undefined;
  demoSpeech = undefined;
  if (localPlayer) localPlayer.pause();
  else if (!songId) window.speechSynthesis?.cancel();
  else if (ready) player.pauseVideo();
  updateListen();
}

const songTyping = () => ui('mode').value === 'typing';
const speaking = () => ui('mode').value === 'speaking';
const weakOnly = () => speaking() && ui('focus').value === 'weak';
const speed = () => Number(ui('speed').value) || 1;
const repeating = () => ['line', 'section'].includes(ui('repeat').value) && (cueInProgress || Boolean(demoSpeech));

/** Take the chosen section of the song and, when several lines are said at once, join them. */
function arrangeLines() {
  const from = Number(ui('section-from').value) || 0;
  // `at` is the line's place in the song, which tells lines that follow each other from lines that were skipped.
  const section = songLines.slice(from, Number(ui('section-to').value) + 1).map((line, offset) => ({ ...line, at: from + offset }));
  const group = ui('group').value;
  const size = !speaking() ? 1 : group === 'all' ? section.length : Number(group) || 1;
  const unlearned = weakOnly() ? section.filter(({ text }) => !isLearned(progress, text, ui('memory').value)) : section;
  nothingToLearn = !unlearned.length;
  const chosen = nothingToLearn ? section : unlearned;
  sectionStart = from;
  sectionSize = section.length;
  lines = [];
  for (const line of chosen) {
    const part = lines.at(-1);
    const follows = part && part.at + (part.count ?? 1) === line.at;
    if (!follows || (part.count ?? 1) >= size) lines.push(line);
    else lines[lines.length - 1] = { ...part, end: line.end, text: `${part.text}\n${line.text}`, count: (part.count ?? 1) + 1 };
  }
}

function learnedText() {
  const section = songLines.slice(sectionStart, sectionStart + sectionSize);
  const learned = section.filter(({ text }) => isLearned(progress, text, ui('memory').value)).length;
  return `${learned} of ${section.length} lines learned`;
}

function resetScore() {
  index = correct = 0;
  understoodWords = [];
}

function scoreText() {
  if (!speaking()) return `${correct} of ${lines.length} lines correct`;
  const total = lines.reduce((sum, { text }) => sum + compareSpeech('', text).total, 0);
  return `${understoodWords.reduce((sum, right) => sum + (right ?? 0), 0)} of ${total} words understood · ${learnedText()}`;
}

function updateListen() {
  const button = ui('listen');
  const label = repeating() ? 'Stop repeating' : 'Play line';
  button.setAttribute('data-state', repeating() ? 'repeating' : 'idle');
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  button.disabled = index >= lines.length || ['starting', 'recording'].includes(recordState) || (!localPlayer && (songId ? !ready : !window.speechSynthesis));
}

function renderLine() {
  cancelSpeech();
  clearTimeout(advanceTimer);
  advanceTimer = undefined;
  advanceAtCueEnd = false;
  const finished = index === lines.length;
  const typing = songTyping();
  const voice = speaking();
  // A spoken line can always be skipped, so it never blocks the next one.
  answered = voice;
  ui('level').disabled = finished;
  ui('difficulty-field').hidden = typing || voice;
  ui('memory-field').hidden = !voice;
  ui('group-field').hidden = !voice;
  ui('focus-field').hidden = !voice;
  // Following a whole section needs lines that never wait for an answer.
  ui('repeat-section').disabled = !voice;
  if (!voice && ui('repeat').value === 'section') ui('repeat').value = 'line';
  ui('answer').hidden = voice;
  // Spoken results hold words that can be selected, so the prompt cannot stay hidden from screen readers.
  ui('prompt').setAttribute('aria-hidden', String(!voice));
  ui('answer-label').textContent = typing ? 'Type the full lyric' : 'Type the missing words';
  ui('typing-hint').textContent = voice
    ? 'Speak normally instead of singing. The result shows which words were understood; it is not a pronunciation grade. To practice from memory, show only the first letters or hide the lyric.'
    : typing
    ? 'Type the lyric to advance. Spaces, punctuation, and capitalization are optional.'
    : 'Spaces, punctuation, and capitalization are optional.';
  ui('answer-form').hidden = finished;
  ui('listen').hidden = finished;
  ui('reveal').hidden = finished || typing || voice;
  ui('record').hidden = finished || !voice;
  ui('next').hidden = finished || !voice;
  ui('feedback').classList.remove('sr-only');
  ui('feedback').textContent = !voice || index > 0 ? ''
    : weakOnly() && nothingToLearn ? 'You have learned every line here, so all of them are back for practice.'
      : 'Listen to the line, then record yourself saying it.';
  ui('progress').textContent = finished
    ? `Practice complete · ${scoreText()}`
    : `${lines.some(({ count }) => count) ? 'Part' : 'Line'} ${index + 1} of ${lines.length}${weakOnly() && !nothingToLearn ? ' to learn' : ''}`
      + (sectionSize === songLines.length ? '' : sectionSize === 1 ? ` · line ${sectionStart + 1}`
        : ` · lines ${sectionStart + 1}–${sectionStart + sectionSize}`);
  updateListen();
  if (finished) {
    stopPlayback();
    ui('completion-score').textContent = scoreText();
    ui('completion-actions').hidden = true;
    showStage('completion', 'completion-heading');
    const revealActions = () => {
      completionTimer = undefined;
      if (!ui('completion').hidden) ui('completion-actions').hidden = false;
    };
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) revealActions();
    else completionTimer = setTimeout(revealActions, 700);
    return;
  }
  if (voice) {
    renderSpoken(lines[index].text);
  } else if (typing) {
    exercise = { expected: lines[index].text };
    renderTyping(exercise.expected);
  } else {
    exercise = makeExercise(lines[index].text, ui('level').value);
    renderSlots();
  }
  ui('answer').value = '';
  ui('answer').readOnly = false;
  ui('reveal').disabled = false;
  const nextAction = index === lines.length - 1 ? 'See result' : 'Next line';
  ui('next').setAttribute('aria-label', nextAction);
  ui('next').setAttribute('title', nextAction);
  if (!voice) markCursor(typing ? typingLetters : slotGroups.flat(), 0);
}

function markCursor(slots, position) {
  cursorSlot?.removeAttribute('data-cursor');
  cursorSlot = slots[position] ?? slots.at(-1);
  cursorSlot?.setAttribute('data-cursor', position >= slots.length ? 'after' : 'before');
}

function resetPrompt() {
  const prompt = ui('prompt');
  prompt.replaceChildren();
  prompt.classList.remove('is-correct');
  prompt.classList.remove('is-long');
  slotGroups = [];
  typingLetters = [];
  cursorSlot = undefined;
  return prompt;
}

function renderTyping(text) {
  const prompt = resetPrompt();
  for (const character of text.normalize('NFC')) {
    if (!answerLetters(character).length) {
      prompt.append(character);
      continue;
    }
    const letter = document.createElement('span');
    letter.className = 'typing-letter';
    letter.textContent = character;
    typingLetters.push(letter);
    prompt.append(letter);
  }
  ui('prompt-description').textContent = text;
}

function renderSlots(parts = exercise.parts) {
  const prompt = resetPrompt();
  const description = [];
  for (const part of parts) {
    if ('text' in part) {
      prompt.append(part.text);
      description.push(part.text);
      continue;
    }
    const word = document.createElement('span');
    word.className = 'slot-word';
    const group = [];
    for (const character of part.slots) {
      if (character !== null) {
        word.append(character);
        continue;
      }
      const slot = document.createElement('span');
      slot.className = 'letter-slot';
      word.append(slot);
      group.push(slot);
    }
    slotGroups.push(group);
    prompt.append(word);
    description.push(`[${group.length}-character blank]`);
  }
  ui('prompt-description').textContent = description.join('');
}

function youtubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      reject(new Error('YouTube did not load. Check your connection and load the song again.'));
    };
    const timeout = setTimeout(fail, 12000);
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      resolve(window.YT);
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch((error) => {
    apiPromise = undefined;
    throw error;
  });
  return apiPromise;
}

async function mountPlayer(id, version) {
  const status = ui('playback-status');
  status.textContent = 'Connecting to YouTube…';
  try {
    const YT = await youtubeApi();
    if (version !== sourceVersion) return;
    const slot = document.createElement('div');
    ui('video').append(slot);
    const timeout = setTimeout(() => {
      if (version === sourceVersion && !ready) {
        status.textContent = 'The player is not responding. Try loading the song again.';
      }
    }, 12000);
    player = new YT.Player(slot, {
      videoId: id,
      playerVars: { origin: location.origin, playsinline: 1 },
      events: {
        onReady() {
          clearTimeout(timeout);
          if (version !== sourceVersion) return;
          ready = true;
          status.textContent = '';
          updateListen();
        },
        onError({ data } = {}) {
          clearTimeout(timeout);
          if (version !== sourceVersion) return;
          clearYoutubeBoundary();
          playedIndex = undefined;
          ready = false;
          finishCue();
          status.textContent = [101, 150].includes(data)
            ? 'The owner of this video does not allow it to play here. Try another upload of the song.'
            : data === 100 ? 'This video was removed or is private. Try another one.'
              : `YouTube could not play this video${data ? ` (error ${data})` : ''}. Try again or use another video.`;
          updateListen();
        },
        onAutoplayBlocked() {
          if (version !== sourceVersion) return;
          clearYoutubeBoundary();
          playedIndex = undefined;
          finishCue();
          status.textContent = 'Automatic playback was blocked. Select Play line to continue.';
        },
        onStateChange({ data }) {
          if (version === sourceVersion && data === 0) {
            clearYoutubeBoundary();
            endCue();
          }
        },
      },
    });
  } catch (error) {
    if (version === sourceVersion) status.textContent = error.message;
  }
}

function setSource(newLines, newId, mediaFile = null) {
  stopPlayback();
  if (localPlayer) {
    localPlayer.hidden = true;
    localPlayer.removeAttribute('src');
    localPlayer.load();
    URL.revokeObjectURL(localUrl);
    localPlayer = localUrl = undefined;
  }
  if (mediaFile) {
    const isVideo = mediaFile.type.startsWith('video/') || /\.(mp4|webm)$/i.test(mediaFile.name);
    localPlayer = ui(isVideo ? 'local-video' : 'local-audio');
    localUrl = URL.createObjectURL(mediaFile);
    localPlayer.src = localUrl;
    localPlayer.hidden = false;
  }
  const version = ++sourceVersion;
  player?.destroy();
  player = undefined;
  ready = false;
  songId = newId;
  songLines = newLines;
  progressKey = newId ?? (mediaFile ? `file:${mediaFile.name}` : 'demo');
  progress = loadProgress(progressKey);
  for (const id of ['section-from', 'section-to']) {
    ui(id).replaceChildren(...newLines.map(({ text }, position) => {
      const option = document.createElement('option');
      option.value = String(position);
      option.textContent = `${position + 1} · ${text.length > 40 ? `${text.slice(0, 39)}…` : text}`;
      return option;
    }));
  }
  ui('section-from').value = '0';
  ui('section-to').value = String(newLines.length - 1);
  arrangeLines();
  resetScore();
  exportLrc = '';
  ui('download').hidden = true;
  ui('edit-draft').hidden = true;
  ui('timing-note').hidden = true;
  ui('timing-info').hidden = true;
  ui('practice-heading').textContent = mediaFile ? mediaFile.name : newId ? 'YouTube practice' : 'Spoken demo';
  ui('video').replaceChildren();
  ui('video').hidden = !newId;
  ui('playback-status').textContent = !mediaFile && !newId && !window.speechSynthesis
    ? 'This browser does not support spoken playback.' : '';
  renderLine();
  if (newId) void mountPlayer(newId, version);
}

for (const media of [ui('local-video'), ui('local-audio')]) {
  media.addEventListener('timeupdate', () => {
    if (media === localPlayer && localEnd !== undefined && media.currentTime >= localEnd) {
      localEnd = undefined;
      if (!endCue()) media.pause();
    }
  });
  media.addEventListener('ended', () => {
    if (media === localPlayer) {
      localEnd = undefined;
      endCue();
    }
  });
}

function finishCue() {
  if (!cueInProgress) return false;
  cueInProgress = false;
  updateListen();
  if (!advanceAtCueEnd) return false;
  advanceLine();
  return true;
}

/** The line played to its end: move on, repeat, or report that playback should stop. */
function endCue() {
  const active = cueInProgress;
  return finishCue() || (active && repeatCue());
}

function repeatCue() {
  const repeat = ui('repeat').value;
  if (index >= lines.length) return false;
  if (repeat === 'line') {
    playLine();
    return true;
  }
  if (repeat !== 'section' || !speaking()) return false;
  index = (index + 1) % lines.length;
  renderLine();
  playLine(true);
  return true;
}

function canResume(position, line, previous) {
  // Automatic progression preserves the media timeline, including instrumental gaps.
  // Only an explicit replay should seek to the beginning of a line.
  return Boolean(previous) && Number.isFinite(position) && position >= previous.start - 0.15;
}

function playLine(continueFromPrevious = false) {
  const line = lines[index];
  if (!line || (songId && !ready)) return;
  if ((localPlayer || songId) && advanceTimer !== undefined) {
    clearTimeout(advanceTimer);
    advanceTimer = undefined;
    advanceAtCueEnd = true;
  }
  const status = ui('playback-status');
  const before = lines[index - 1];
  // After a skipped line the song has to jump, so there is nothing to continue from.
  const previous = continueFromPrevious && playedIndex === index - 1 && before?.at + (before?.count ?? 1) === line.at
    ? before : undefined;
  if (localPlayer) {
    const media = localPlayer;
    status.textContent = '';
    playedIndex = index;
    cueInProgress = true;
    const playbackIndex = index;
    localEnd = line.end;
    if (!canResume(media.currentTime, line, previous)) media.currentTime = line.start;
    media.playbackRate = speed();
    media.play().catch((error) => {
      if (media === localPlayer && playbackIndex === index && error.name !== 'AbortError') {
        finishCue();
        status.textContent = 'This browser could not play the file.';
      }
    });
  } else if (songId) {
    status.textContent = '';
    clearYoutubeBoundary();
    const oldPosition = player.getCurrentTime();
    const seeking = !canResume(oldPosition, line, previous);
    cueInProgress = true;
    playedIndex = index;
    if (seeking) player.seekTo(line.start, true);
    player.setPlaybackRate(speed());
    player.playVideo();
    if (line.end !== undefined) {
      // The iframe may briefly report its old time after a seek.
      const seekDeadline = performance.now() + 1000;
      let awaitingSeek = seeking && oldPosition >= line.end;
      youtubeBoundaryTimer = setInterval(() => {
        const position = player.getCurrentTime();
        if (awaitingSeek) {
          if (position >= line.end && performance.now() < seekDeadline) return;
          awaitingSeek = false;
        }
        if (position >= line.end) {
          clearYoutubeBoundary();
          if (!endCue()) player.pauseVideo();
        }
      }, 100);
    }
  } else {
    if (!window.speechSynthesis) return;
    status.textContent = '';
    window.speechSynthesis.cancel();
    const speech = demoSpeech = englishSpeech(line.text);
    if (!speech) {
      status.textContent = NO_ENGLISH_VOICE;
      return updateListen();
    }
    speech.rate = 0.85 * speed();
    // Some browsers also report the end of a line that was cancelled.
    speech.onend = () => {
      if (demoSpeech !== speech) return;
      demoSpeech = undefined;
      if (!repeatCue()) updateListen();
    };
    speech.onerror = ({ error }) => {
      if (demoSpeech === speech) {
        demoSpeech = undefined;
        updateListen();
      }
      if (error !== 'canceled' && error !== 'interrupted' && !songId) {
        status.textContent = 'The demo could not speak. Check that your browser has an English voice.';
      }
    };
    window.speechSynthesis.speak(speech);
  }
  updateListen();
}
ui('listen').addEventListener('click', () => {
  if (repeating()) return stopPlayback();
  if (takeUrl) ui('take').pause();
  playLine();
  if (songTyping() && !answered) ui('answer').focus();
});

function updateAnswer(event) {
  if (answered || index >= lines.length) return;
  const input = ui('answer');
  const result = checkAnswer(input.value, exercise.expected);
  const typing = songTyping();
  const slots = typing ? typingLetters : slotGroups.flat();
  slots.forEach((slot, position) => {
    const typed = result.slots[position];
    const base = typing ? 'typing-letter' : 'letter-slot';
    if (!typing) slot.textContent = typed?.character ?? '';
    slot.className = typed ? `${base} ${typed.correct ? 'is-match' : 'is-mismatch'}` : base;
  });
  markCursor(slots, result.slots.length);
  if (event.isComposing) return;
  if (!result.correct) {
    const { right, total } = result.words;
    ui('feedback').textContent = result.extra ? 'Too many characters.'
      : !result.complete ? '' : total > 1 ? `Not quite. ${right} of ${total} words are right.` : 'Not quite.';
    return;
  }
  answered = true;
  cursorSlot?.removeAttribute('data-cursor');
  correct += 1;
  input.readOnly = true;
  ui('reveal').disabled = true;
  ui('prompt').classList.add('is-correct');
  ui('feedback').classList.add('sr-only');
  ui('feedback').textContent = 'Correct!';
  if (cueInProgress) advanceAtCueEnd = true;
  else if ((localPlayer || songId) && playedIndex === index) advanceLine();
  else advanceTimer = setTimeout(advanceLine, 550);
}

ui('answer-form').addEventListener('submit', (event) => event.preventDefault());
ui('answer').addEventListener('input', updateAnswer);
ui('answer').addEventListener('compositionend', updateAnswer);
ui('reveal').addEventListener('click', () => {
  if (answered || songTyping()) return;
  answered = true;
  ui('answer').readOnly = true;
  ui('reveal').disabled = true;
  ui('next').hidden = false;
  renderSlots([{ text: lines[index].text.normalize('NFC') }]);
  ui('feedback').classList.add('sr-only');
  ui('feedback').textContent = `Answer: ${lines[index].text}`;
  ui('next').focus();
});

function advanceLine() {
  if (!answered || index >= lines.length) return;
  index += 1;
  renderLine();
  if (index === lines.length || (!songId && !localPlayer)) stopPlayback();
  else playLine(true);
  if (index < lines.length) ui(speaking() ? 'record' : 'answer').focus();
}
ui('next').addEventListener('click', advanceLine);
ui('restart').addEventListener('click', () => {
  arrangeLines();
  resetScore();
  renderLine();
  showStage('practice', speaking() ? 'record' : 'answer');
});
function startRound() {
  stopPlayback();
  arrangeLines();
  resetScore();
  renderLine();
}
for (const id of ['level', 'mode', 'group', 'focus']) ui(id).addEventListener('change', startRound);
for (const id of ['section-from', 'section-to']) {
  ui(id).addEventListener('change', () => {
    // Moving one end past the other leaves a section of that single line.
    const chosen = Number(ui(id).value);
    const from = Math.min(chosen, Number(ui('section-from').value));
    const to = Math.max(chosen, Number(ui('section-to').value));
    ui('section-from').value = String(from);
    ui('section-to').value = String(to);
    arrangeLines();
    stopPlayback();
    resetScore();
    renderLine();
  });
}
ui('speed').addEventListener('change', () => {
  if (localPlayer) localPlayer.playbackRate = speed();
  else if (songId && ready) player.setPlaybackRate(speed());
});
ui('repeat').addEventListener('change', updateListen);
ui('memory').addEventListener('change', () => {
  // Which lines are learned depends on how much of the lyric is shown.
  if (weakOnly()) startRound();
  else if (index < lines.length) renderLine();
});

function setRecordState(state) {
  recordState = state;
  const button = ui('record');
  const label = state === 'recording' ? 'Stop recording' : state === 'checking' ? 'Checking your recording' : 'Record yourself';
  button.setAttribute('data-state', state);
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  // The button is not disabled while it is busy, so keyboard users keep their place.
  button.setAttribute('aria-busy', String(state === 'starting' || state === 'checking'));
  updateListen();
}

function clearTake() {
  ui('play-take').hidden = true;
  if (!takeUrl) return;
  ui('take').pause();
  ui('take').removeAttribute('src');
  URL.revokeObjectURL(takeUrl);
  takeUrl = undefined;
}

function cancelSpeech() {
  clearTimeout(recordingTimer);
  speechController?.abort();
  speechController = undefined;
  recording?.cancel();
  recording = undefined;
  clearTake();
  if (recordState !== 'idle') setRecordState('idle');
}

async function beginRecording() {
  stopPlayback();
  cancelSpeech();
  const controller = speechController = new AbortController();
  setRecordState('starting');
  ui('feedback').textContent = '';
  try {
    const started = await startRecording();
    if (controller.signal.aborted) return started.cancel();
    recording = started;
    setRecordState('recording');
    renderSpoken(lines[index].text);
    ui('feedback').textContent = 'Recording… Select Stop when you finish the line.';
    recordingTimer = setTimeout(finishRecording, Math.min(MAX_RECORDING_MS * (lines[index].count ?? 1), MAX_TAKE_MS));
  } catch (error) {
    if (controller.signal.aborted) return;
    setRecordState('idle');
    ui('feedback').textContent = error.message;
  }
}

async function finishRecording() {
  if (recordState !== 'recording') return;
  clearTimeout(recordingTimer);
  const { signal } = speechController;
  const active = recording;
  recording = undefined;
  setRecordState('checking');
  ui('feedback').textContent = 'Checking your recording…';
  try {
    const audio = await active.stop();
    if (signal.aborted) return;
    takeUrl = URL.createObjectURL(audio);
    ui('take').src = takeUrl;
    ui('play-take').hidden = false;
    const query = new URLSearchParams({ lyric: lines[index].text });
    const { text, hinted, seconds } = await requestJson(`/api/speech?${query}`, 'application/octet-stream', audio, signal);
    if (!signal.aborted) showSpeechResult(text, hinted, seconds);
  } catch (error) {
    if (!signal.aborted) ui('feedback').textContent = error.message;
  } finally {
    if (!signal.aborted) setRecordState('idle');
  }
}

function showSpeechResult(heard, hinted, seconds) {
  if (!answerLetters(heard).length) {
    ui('feedback').textContent = 'No words were heard. Check your microphone and try again.';
    return;
  }
  // A word heard only when the lyric is known was close enough to count, but is worth another try.
  const forgiving = compareSpeech(hinted, lines[index].text).words;
  const words = compareSpeech(heard, lines[index].text).words
    .map((word, position) => ({ ...word, close: !word.understood && forgiving[position].understood }));
  const total = words.length;
  const right = words.filter(({ understood, close }) => understood || close).length;
  understoodWords[index] = Math.max(understoodWords[index] ?? 0, right);
  const results = lineResults(lines[index].text.normalize('NFC'), words.map(({ start, understood, close }) => ({ start, right: understood || close })));
  for (const { text, ratio } of results) recordLine(progress, text, ui('memory').value, ratio);
  saveProgress(progressKey, progress);
  renderSpoken(lines[index].text, words);
  const missed = words.filter(({ understood }) => !understood)
    .map(({ text, heard: other, close }) => close
      ? `Almost: “${text}” ${other ? `sounded a bit like “${other}”` : 'was hard to hear'}`
      : other ? `“${text}” sounded like “${other}”` : `“${text}” was not heard`);
  ui('feedback').textContent = [
    right < total ? `${right} of ${total} words understood.` : total === 1 ? 'Understood!' : `All ${total} words understood!`,
    // The time means little when much of the line is missing.
    ...(right / total >= 0.6 ? [paceText(lines[index].end - lines[index].start, seconds)].filter(Boolean) : []),
    ...missed.slice(0, 6),
    ...(missed.length > 6 ? [`…and ${missed.length - 6} more, marked in the lyric.`] : []),
    ...(missed.length ? ['Select a word in the lyric to hear it.'] : []),
  ].join('\n');
}

const NO_ENGLISH_VOICE = 'This device has no English voice, so words would be read with the wrong sounds. '
  + 'Add English (United States) speech in your system settings, then restart the browser.';

/**
 * Prepare English speech. Without a voice chosen by hand, a system that only has voices of another
 * language reads English with that language's sounds. Returns nothing when no English voice exists.
 */
function englishSpeech(text) {
  const voices = window.speechSynthesis.getVoices?.() ?? [];
  const english = voices.filter(({ lang }) => /^en\b/i.test(lang));
  // An empty list means the browser has not reported its voices yet, so the language is the only guide.
  if (voices.length && !english.length) return undefined;
  const speech = new SpeechSynthesisUtterance(text);
  speech.lang = 'en-US';
  const voice = english.find(({ lang }) => /^en[-_]US$/i.test(lang)) ?? english[0];
  if (voice) speech.voice = voice;
  return speech;
}
// Browsers load their voices after the first request for them.
window.speechSynthesis?.getVoices?.();

/** Say a word with the app's own voice and show its sounds, or use the browser's voice without one. */
async function sayWord(word) {
  stopPlayback();
  if (takeUrl) ui('take').pause();
  window.speechSynthesis?.cancel();
  const status = ui('playback-status');
  const request = ++wordRequest;
  try {
    const response = await fetch(`/api/say?${new URLSearchParams({ text: word })}`);
    if (!response.ok) throw new Error('No voice on the server.');
    const { phonemes, audio } = await response.json();
    if (request !== wordRequest) return;
    status.textContent = `“${word}” is said /${phonemes}/`;
    const player = ui('word-audio');
    player.src = `data:audio/wav;base64,${audio}`;
    wordSaid = true;
    await player.play();
  } catch (error) {
    if (request !== wordRequest || error.name === 'AbortError') return;
    sayWithBrowser(word);
  }
}

function sayWithBrowser(word) {
  const status = ui('playback-status');
  if (!window.speechSynthesis) {
    status.textContent = 'This browser cannot say words aloud.';
    return;
  }
  const speech = englishSpeech(word);
  status.textContent = speech ? '' : NO_ENGLISH_VOICE;
  if (!speech) return;
  speech.rate = 0.7;
  window.speechSynthesis.speak(speech);
}

function renderSpoken(text, words = []) {
  const prompt = resetPrompt();
  const line = text.normalize('NFC');
  if (line.includes('\n')) prompt.classList.add('is-long');
  const memory = ui('memory').value;
  // The lyric stays out of sight until a recording has been checked.
  if (!words.length && ['first', 'hidden'].includes(memory)) {
    const masked = maskLyric(line, memory === 'first');
    const blanks = document.createElement('span');
    blanks.className = 'masked-lyric';
    blanks.setAttribute('aria-hidden', 'true');
    blanks.textContent = masked;
    prompt.append(blanks);
    ui('prompt-description').textContent = memory === 'first'
      ? `First letters: ${masked.replaceAll('_', '')}` : 'The lyric is hidden. Say it from memory.';
    return;
  }
  let cursor = 0;
  for (const { text: word, start, understood, close } of words) {
    if (start > cursor) prompt.append(line.slice(cursor, start));
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `spoken-word ${understood ? 'is-match' : close ? 'is-close' : 'is-mismatch'}`;
    item.textContent = word;
    item.setAttribute('aria-label', `${word}, ${understood ? 'understood' : close ? 'almost right' : 'not understood'}. Hear it.`);
    item.setAttribute('title', `Hear “${word}”`);
    item.addEventListener('click', () => sayWord(word));
    prompt.append(item);
    cursor = start + word.length;
  }
  if (cursor < line.length) prompt.append(line.slice(cursor));
  ui('prompt-description').textContent = '';
}

ui('record').addEventListener('click', () => {
  if (recordState === 'recording') return finishRecording();
  if (recordState === 'idle') return beginRecording();
});
ui('play-take').addEventListener('click', () => {
  stopPlayback();
  const take = ui('take');
  take.currentTime = 0;
  take.play().catch((error) => {
    if (error.name !== 'AbortError') ui('playback-status').textContent = 'This browser could not play your recording.';
  });
});

ui('url').addEventListener('invalid', () => closeOptions('source-options'));

const importStages = {
  cache: 'Checking the lyrics library…',
  queue: 'Waiting for other songs to finish…',
  download: 'Downloading the audio…',
  transcribe: 'Transcribing the audio…',
  format: 'Preparing timed lyrics…',
  correct: 'Checking the transcript against reference lyrics…',
};

function cancelImport() {
  importController?.abort();
  importController = undefined;
  stopProgressAnimation();
  ui('import-progress').hidden = true;
  ui('transcribe-link').disabled = ui('load-subtitles').disabled = false;
  return ++importVersion;
}

function stopProgressAnimation() {
  if (!progressAnimation) return;
  window.clearTimeout(progressAnimation.timer);
  progressAnimation.resolve();
  progressAnimation = undefined;
}

function renderImportPercent(value) {
  const percent = Math.floor(value);
  ui('import-meter').value = value;
  const label = `${percent}% estimated`;
  if (ui('import-percent').textContent !== label) ui('import-percent').textContent = label;
}

function easeImportPercent(target, finished) {
  if (progressAnimation?.target === target) return progressAnimation.done;
  stopProgressAnimation();
  const initial = Number(ui('import-meter').value);
  if (!window.setTimeout || document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      || !Number.isFinite(initial) || initial >= target) {
    renderImportPercent(target);
    return;
  }
  const started = performance.now();
  const duration = finished ? 500 : 1450;
  const animation = { target };
  animation.done = new Promise((resolve) => { animation.resolve = resolve; });
  progressAnimation = animation;
  const tick = () => {
    const elapsed = performance.now() - started;
    const fraction = Math.min(elapsed / duration, 1);
    renderImportPercent(initial + (target - initial) * (1 - (1 - fraction) ** 3));
    if (elapsed >= duration + (finished ? 120 : 0)) stopProgressAnimation();
    else animation.timer = window.setTimeout(tick, 24);
  };
  animation.timer = window.setTimeout(tick, 24);
  return animation.done;
}

function showImportProgress(job) {
  const finished = job.status === 'done';
  const message = finished ? 'Lyrics ready.' : importStages[job.stage];
  if (message && ui('import-stage').textContent !== message) ui('import-stage').textContent = message;
  if (Number.isFinite(job.progress) && job.progress >= 0 && job.progress <= 100) {
    return easeImportPercent(job.progress, finished);
  }
}

function pollDelay(signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 800);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function importSong(id, signal) {
  const { jobId } = await requestJson('/api/jobs', 'application/json', JSON.stringify({ videoId: id }), signal);
  if (typeof jobId !== 'string' || !jobId) throw new Error('The server did not start a lyrics job.');
  for (;;) {
    const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Could not check the lyrics job. Try the link again.');
    const job = await response.json();
    signal.throwIfAborted();
    if (job.status === 'done' && job.result) {
      await showImportProgress(job);
      signal.throwIfAborted();
      return job.result;
    }
    if (job.status !== 'running') throw new Error(job.error ?? 'Could not prepare this song.');
    showImportProgress(job);
    await pollDelay(signal);
  }
}

ui('song-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  closeOptions('source-options');
  const version = cancelImport();
  const status = ui('import-status');
  status.textContent = '';
  try {
    const id = videoId(ui('url').value);
    if (!id) throw new Error('Enter a valid YouTube link.');
    if (event.submitter?.value !== 'subtitles') {
      const linkButton = ui('transcribe-link');
      const subtitleButton = ui('load-subtitles');
      linkButton.disabled = subtitleButton.disabled = true;
      importController = new AbortController();
      ui('import-stage').textContent = 'Starting the lyrics job…';
      renderImportPercent(0);
      ui('import-progress').hidden = false;
      try {
        const result = await importSong(id, importController.signal);
        if (version !== importVersion) return;
        const draft = result.reviewedLrc || captionsToLrc(result.cues ?? []);
        if (!parseLrc(draft).length) throw new Error('No playable lyric lines were found.');
        const needsReference = !result.reviewedLrc && result.needsReference !== false;
        showDraft(draft, { videoId: id, title: result.title, timingApproximate: result.timingApproximate }, result.reference, result.title, needsReference
          ? 'We couldn’t confidently match reference lyrics. Check this draft before you practice.'
          : 'The lyrics are ready to practice.');
        if (needsReference) {
          showStage('review', 'review-heading');
        } else {
          loadDraftIntoPractice(draft, draftSource);
          showStage('practice', 'practice-heading');
        }
      } finally {
        if (version === importVersion) {
          stopProgressAnimation();
          importController = undefined;
          ui('import-progress').hidden = true;
          linkButton.disabled = subtitleButton.disabled = false;
        }
      }
      return;
    }
    const file = ui('file').files[0];
    const pasted = ui('lyrics').value.trim();
    let source = file ? await file.text() : pasted;
    let fromYouTube = false;
    if (!file && !pasted) {
      fromYouTube = true;
      status.textContent = 'Looking for public English subtitles…';
      const response = await fetch('/api/captions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: id }),
        signal: AbortSignal.timeout(40000),
      });
      if (!response.headers.get('Content-Type')?.includes('application/json')) {
        throw new Error('Start the app with python server.py to look up subtitles.');
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      source = result.captions;
    }
    if (version !== importVersion) return;
    const usesCaptions = fromYouTube || /\.(vtt|srt)$/i.test(file?.name ?? '') || source.includes(' --> ');
    const imported = usesCaptions ? phraseCues(parseCaptions(source)) : parseLrc(source);
    if (!imported.length) throw new Error('No playable lines found in the subtitle track.');
    setSource(imported, id);
    exportLrc = usesCaptions ? captionsToLrc(imported) : source;
    ui('download').hidden = false;
    status.textContent = '';
    showStage('practice', 'practice-heading');
  } catch (error) {
    if (version === importVersion) status.textContent = error.message;
  }
});

async function requestJson(path, contentType, body, signal) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': contentType }, body, signal });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('Restart the app server to enable transcription.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'The server could not complete this request.');
  return result;
}

function showDraft(lrc, source, reference = '', title = '', note = 'Check the words and timing before you practice.') {
  draftSource = source;
  ui('draft').value = lrc;
  ui('reference').value = reference;
  const { artist, track } = suggestSongSearch(title);
  ui('reference-track').value = track;
  ui('reference-artist').value = artist;
  ui('lookup-status').textContent = '';
  ui('lookup-results').replaceChildren();
  ui('lookup-results').hidden = true;
  ui('search-lyrics').disabled = false;
  ui('draft-note').textContent = note;
  ui('reference-tools').open = false;
  ui('save-review').hidden = !source.videoId;
  ui('save-review').disabled = false;
  ui('review-status').textContent = '';
  clearComparison();
}

ui('media-file').addEventListener('change', () => {
  ui('media-status').textContent = '';
});

ui('media-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = ui('media-file');
  const file = input.files[0];
  const status = ui('media-status');
  if (!file || !file.size || file.size > 50 * 1024 * 1024) {
    status.textContent = 'Choose a nonempty file up to 50 MB.';
    return;
  }
  const version = cancelImport();
  input.disabled = ui('transcribe').disabled = true;
  status.textContent = 'Transcribing locally. This may take a few minutes…';
  try {
    const result = await requestJson('/api/transcribe', 'application/octet-stream', file);
    if (version !== importVersion) return;
    showDraft(captionsToLrc(phraseCues(result.cues)), { file });
    showStage('review', 'review-heading');
  } catch (error) {
    if (version === importVersion) status.textContent = error.message;
  } finally {
    if (version !== importVersion || ui('start').hidden) status.textContent = '';
    input.disabled = ui('transcribe').disabled = false;
  }
});

function loadDraftIntoPractice(draft, source) {
  const imported = parseLrc(draft);
  if (!imported.length) {
    ui('review-status').textContent = 'The draft has no playable timestamped lines.';
    return false;
  }
  setSource(imported, source.videoId ?? null, source.file ?? null);
  if (source.title) ui('practice-heading').textContent = source.title;
  ui('timing-note').hidden = !source.timingApproximate;
  ui('timing-info').hidden = !source.timingApproximate;
  exportLrc = draft;
  ui('download').hidden = false;
  ui('edit-draft').hidden = false;
  return true;
}

ui('practice-draft').addEventListener('click', () => {
  if (!draftSource || !loadDraftIntoPractice(ui('draft').value, draftSource)) return;
  ++importVersion;
  ui('review-status').textContent = '';
  showStage('practice', 'practice-heading');
});

function clearComparison() {
  ui('full-reference-preview').hidden = true;
  ui('full-reference-lrc').value = '';
  ui('comparison-status').textContent = '';
  ui('suggestions').replaceChildren();
  ui('suggestions').hidden = true;
  ui('manual-differences').replaceChildren();
  ui('manual-review').hidden = true;
}

function compareDraft() {
  clearComparison();
  const list = ui('suggestions');
  const status = ui('comparison-status');
  const draft = ui('draft').value;
  try {
    const { suggestions, unmatched, manual, similarity } = compareReference(draft, ui('reference').value);
    status.textContent = !suggestions.length && !unmatched
      ? 'The words match the reference.'
      : `${Math.round(similarity * 100)}% of words match in order. ${suggestions.length} suggested changes, ${manual.length} sections for manual review.`
        + (similarity < 0.55 ? ' Check that the reference covers the same recording.' : '');
    ui('manual-review').hidden = !manual.length;
    for (const difference of manual) {
      const row = document.createElement('li');
      row.textContent = `Near LRC line ${difference.row ?? '?'} — Draft: ${difference.from || '(no matching text)'} · Reference: ${difference.to || '(no matching text)'}`;
      ui('manual-differences').append(row);
    }
    list.hidden = !suggestions.length;
    for (const suggestion of suggestions) {
      const row = document.createElement('li');
      row.append(`Line ${suggestion.row}: “${suggestion.from}” to “${suggestion.to}”`);
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'secondary';
      apply.textContent = 'Apply';
      apply.setAttribute('aria-label', `Replace ${suggestion.from} with ${suggestion.to} on line ${suggestion.row}`);
      apply.addEventListener('click', () => {
        if (ui('draft').value !== draft) return compareDraft();
        ui('draft').value = applyReferenceSuggestion(draft, suggestion);
        compareDraft();
        ui('compare-reference').focus();
      });
      row.append(apply);
      list.append(row);
    }
  } catch (error) {
    status.textContent = error.message;
  }
}

ui('compare-reference').addEventListener('click', compareDraft);
ui('draft').addEventListener('input', clearComparison);
ui('reference').addEventListener('input', clearComparison);

ui('preview-full-reference').addEventListener('click', () => {
  ui('full-reference-preview').hidden = true;
  try {
    const result = buildFullReferenceDraft(ui('draft').value, ui('reference').value);
    ui('full-reference-lrc').value = result.draft;
    ui('full-reference-status').textContent = `${result.inferredLines} lines have estimated text placement. Review them against the audio.`
      + (result.similarity < 0.55 ? ' Few words match. Check that this is the same recording.' : '');
    ui('full-reference-preview').hidden = false;
    ui('full-reference-lrc').focus();
  } catch (error) {
    ui('comparison-status').textContent = error.message;
  }
});

ui('apply-full-reference').addEventListener('click', () => {
  if (ui('full-reference-preview').hidden) return;
  ui('draft').value = ui('full-reference-lrc').value;
  clearComparison();
  ui('review-status').textContent = 'Full reference applied. Check the timing before saving or using it.';
  ui('draft').focus();
});

ui('reference-search').addEventListener('submit', async (event) => {
  event.preventDefault();
  const source = draftSource;
  if (!source) return;
  const track = ui('reference-track').value.trim();
  const artist = ui('reference-artist').value.trim();
  const status = ui('lookup-status');
  const results = ui('lookup-results');
  const button = ui('search-lyrics');
  if (!track) {
    status.textContent = 'Enter the song title.';
    return;
  }
  button.disabled = true;
  results.replaceChildren();
  results.hidden = true;
  status.textContent = 'Searching LRCLIB…';
  try {
    const response = await fetch(referenceSearchUrl(track, artist), {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Lyrics lookup is unavailable. Retry later or paste the text.');
    const records = availableReferences(await response.json());
    if (source !== draftSource) return;
    results.hidden = !records.length;
    status.textContent = records.length ? 'Choose the lyrics for this recording.' : 'No lyrics found. Check the title and artist or paste the text.';
    for (const record of records) {
      const row = document.createElement('li');
      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'secondary';
      const album = record.albumName ? ` · ${record.albumName}` : '';
      select.textContent = `${record.artistName} — ${record.trackName}${album}`;
      select.addEventListener('click', () => {
        if (source !== draftSource) return;
        ui('reference').value = record.plainLyrics;
        compareDraft();
        ui('compare-reference').focus();
      });
      row.append(select);
      results.append(row);
    }
  } catch {
    if (source === draftSource) status.textContent = 'Lyrics lookup is unavailable. Retry later or paste the text.';
  } finally {
    if (source === draftSource) button.disabled = false;
  }
});

ui('save-review').addEventListener('click', async () => {
  const source = draftSource;
  const lrc = ui('draft').value;
  if (!source?.videoId) return;
  if (!parseLrc(lrc).length) {
    ui('review-status').textContent = 'The draft has no playable timestamped lines.';
    return;
  }
  const button = ui('save-review');
  button.disabled = true;
  try {
    const body = JSON.stringify({ videoId: source.videoId, lrc, reference: ui('reference').value });
    await requestJson('/api/save-lyrics', 'application/json', body);
    if (source === draftSource) ui('review-status').textContent = 'Saved to your local lyrics library.';
  } catch (error) {
    if (source === draftSource) ui('review-status').textContent = error.message;
  } finally {
    if (source === draftSource) button.disabled = false;
  }
});

function downloadLrc(content, filename) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filename}.lrc`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

ui('download').addEventListener('click', () => {
  if (exportLrc) downloadLrc(exportLrc, songId ?? 'lyrics');
});

ui('download-draft').addEventListener('click', () => {
  const draft = ui('draft').value;
  if (parseLrc(draft).length) downloadLrc(draft, draftSource?.videoId ?? 'lyrics');
  else ui('review-status').textContent = 'The draft has no playable timestamped lines.';
});

ui('demo').addEventListener('click', () => {
  cancelImport();
  setSource(demo, null);
  showStage('practice', 'practice-heading');
});

function returnToStart() {
  cancelImport();
  draftSource = undefined;
  setSource(demo, null);
  ui('import-status').textContent = '';
  ui('media-status').textContent = '';
  showStage('start', 'url');
}

ui('review-back').addEventListener('click', returnToStart);
ui('practice-back').addEventListener('click', returnToStart);
ui('choose-song').addEventListener('click', returnToStart);
ui('edit-draft').addEventListener('click', () => {
  stopPlayback();
  renderLine();
  showStage('review', 'review-heading');
});

setSource(demo, null);
showStage('start');
ui('transcribe-link').disabled = ui('load-subtitles').disabled = false;
ui('startup-status').hidden = true;
