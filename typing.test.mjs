import assert from 'node:assert/strict';
import { test } from 'node:test';

class Element {
  value = '';
  textContent = '';
  children = [];
  listeners = new Map();
  attributes = new Map();
  style = new Map();
  open = false;
  classList = new Set();

  constructor() {
    this.classList.remove = this.classList.delete.bind(this.classList);
    this.style.setProperty = this.style.set.bind(this.style);
  }

  addEventListener(type, listener) { this.listeners.set(type, listener); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  matches(selector) { return selector === ':popover-open' && this.open; }
  hidePopover() { this.open = false; }
  emit(type, event = {}) { return this.listeners.get(type)?.(event); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  focus() { this.focused = true; }
}

test('typing fills slots, stays on an incorrect line, and auto-advances only on a match', async (t) => {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let queuedAdvance;
  t.mock.method(globalThis, 'setTimeout', (callback) => {
    queuedAdvance = callback;
    return 0;
  });
  const browserGlobal = { document: { getElementById: get, createElement: () => new Element() }, window: {} };
  Object.assign(globalThis, browserGlobal);
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
  });
  get('level').value = 'hard';
  await import('./app.mjs');
  assert.equal(get('transcribe-link').disabled, false);
  assert.equal(get('load-subtitles').disabled, false);
  assert.equal(get('startup-status').hidden, true);
  assert.equal(get('start').hidden, false);
  assert.equal(get('review').hidden, true);
  assert.equal(get('practice').hidden, true);
  get('source-options').open = true;
  get('demo').emit('click');
  assert.equal(get('source-options').open, false);
  assert.equal(get('practice').hidden, false);
  assert.equal(get('start').hidden, true);

  const answer = get('answer');
  const prompt = get('prompt');
  answer.value = 'Ta';
  answer.emit('input');
  assert.deepEqual(prompt.children[0].children.map((slot) => slot.textContent), ['T', 'a', '', '']);
  answer.value = 'Tx';
  answer.emit('input');
  assert.equal(prompt.children[0].children[0].className, 'letter-slot is-match');
  assert.equal(prompt.children[0].children[1].className, 'letter-slot is-mismatch');

  answer.value = 'Take a breath and start agaiw';
  answer.emit('input');
  assert.equal(get('feedback').textContent, 'Not quite. 5 of 6 words are right.');
  assert.equal(queuedAdvance, undefined);
  assert.equal(get('progress').textContent, 'Line 1 of 4');

  answer.value = 'takeabreathandstartagain';
  answer.emit('input', { isComposing: true });
  assert.equal(queuedAdvance, undefined);
  answer.emit('compositionend');
  assert.equal(get('feedback').textContent, 'Correct!');
  assert.equal(get('feedback').classList.has('sr-only'), true);
  assert.equal(prompt.classList.has('is-correct'), true);
  queuedAdvance();
  assert.equal(get('progress').textContent, 'Line 2 of 4');
  assert.equal(get('feedback').classList.has('sr-only'), false);
  assert.equal(get('level').value, 'hard');
  assert.equal(answer.value, '');
  assert.equal(answer.focused, true);

  const calls = [];
  let position = 0;
  let boundaryTick;
  let events;
  let rate;
  t.mock.method(globalThis, 'setInterval', (callback) => {
    boundaryTick = callback;
    return 0;
  });
  globalThis.location = { origin: 'http://127.0.0.1:8000' };
  t.after(() => { delete globalThis.location; });
  window.YT = { Player: class {
    constructor(_, config) { events = config.events; }
    getCurrentTime() { return position; }
    seekTo(time) { calls.push(['seek', time]); position = time; }
    setPlaybackRate(value) { rate = value; }
    playVideo() { calls.push(['play']); }
    pauseVideo() { calls.push(['pause']); }
    destroy() {}
  } };
  get('url').value = 'https://www.youtube.com/watch?v=abcdefghijk';
  get('file').files = [];
  get('lyrics').value = '[00:05.00] First line\n[00:07.00] Second line\n[00:09.00] Third line\n[00:11.00]';

  await t.test('missing words waits for active playback and pauses on an unfinished cue', async () => {
    await get('song-form').emit('submit', { preventDefault() {}, submitter: { value: 'subtitles' } });
    events.onReady();

    get('listen').emit('click');
    assert.deepEqual(calls, [['seek', 5], ['play']]);
    position = 6;
    boundaryTick();
    const previousTimer = queuedAdvance;
    answer.value = 'First line';
    answer.emit('input');
    assert.equal(queuedAdvance, previousTimer);
    assert.equal(get('progress').textContent, 'Line 1 of 3');
    assert.equal(get('feedback').textContent, 'Correct!');
    position = 7.05;
    boundaryTick();
    assert.equal(get('progress').textContent, 'Line 2 of 3');
    assert.deepEqual(calls, [['seek', 5], ['play'], ['play']]);
    position = 9.05;
    boundaryTick();
    assert.deepEqual(calls.at(-1), ['pause']);

    answer.value = 'Second line';
    answer.emit('input');
    queuedAdvance();
    assert.equal(get('progress').textContent, 'Line 3 of 3');
    assert.deepEqual(calls.slice(-2), [['pause'], ['play']]);

    get('listen').emit('click');
    assert.deepEqual(calls.slice(-2), [['seek', 9], ['play']]);
  });

  await t.test('missing words preserves instrumental gaps and resumes immediately after correction', async () => {
    get('lyrics').value = '[00:05.00] First line\n[00:07.00]\n[00:10.00] Second line\n[00:12.00]';
    await get('song-form').emit('submit', { preventDefault() {}, submitter: { value: 'subtitles' } });
    events.onReady();
    get('listen').emit('click');
    const start = calls.length;
    position = 6;
    boundaryTick();
    answer.value = 'First line';
    answer.emit('input');
    assert.equal(get('progress').textContent, 'Line 1 of 2');
    position = 7.05;
    boundaryTick();
    assert.equal(get('progress').textContent, 'Line 2 of 2');
    assert.deepEqual(calls.slice(start), [['play']]);
    assert.equal(position, 7.05);
    position = 12.05;
    boundaryTick();
    assert.deepEqual(calls.at(-1), ['pause']);
    answer.value = 'Second linx';
    answer.emit('input');
    assert.equal(get('progress').textContent, 'Line 2 of 2');
    answer.value = 'Second line';
    answer.emit('input');
    assert.equal(get('completion').hidden, false);

    get('lyrics').value = '[00:05.00] First line\n[00:07.00] Second line\n[00:09.00] Third line\n[00:11.00]';
    await get('song-form').emit('submit', { preventDefault() {}, submitter: { value: 'subtitles' } });
    events.onReady();
  });

  await t.test('a section limits practice, and speed and repeat change how its lines play', () => {
    const listen = get('listen');
    const choose = (id, value) => {
      get(id).value = value;
      get(id).emit('change');
    };
    assert.deepEqual(get('section-from').children.map((option) => option.textContent),
      ['1 · First line', '2 · Second line', '3 · Third line']);
    assert.equal(get('section-to').value, '2');
    choose('section-from', '1');
    assert.equal(get('progress').textContent, 'Line 1 of 2 · lines 2–3');
    choose('section-to', '0');
    assert.equal(get('section-from').value, '0');
    assert.equal(get('progress').textContent, 'Line 1 of 1 · line 1');
    choose('section-to', '2');
    assert.equal(get('progress').textContent, 'Line 1 of 3');
    choose('section-from', '1');

    choose('speed', '0.5');
    assert.equal(rate, 0.5);
    choose('speed', '0.75');
    choose('repeat', 'line');
    listen.emit('click');
    assert.equal(rate, 0.75);
    assert.deepEqual(calls.slice(-2), [['seek', 7], ['play']]);
    assert.equal(listen.attributes.get('data-state'), 'repeating');
    assert.equal(listen.attributes.get('aria-label'), 'Stop repeating');
    // The player reports the new position once a seek lands.
    const playTo = (time) => {
      position = time - 1;
      boundaryTick();
      position = time;
      boundaryTick();
    };
    let start = calls.length;
    playTo(9.05);
    assert.deepEqual(calls.slice(start), [['seek', 7], ['play']]);
    assert.equal(get('progress').textContent, 'Line 1 of 2 · lines 2–3');

    answer.value = 'Second line';
    answer.emit('input');
    start = calls.length;
    playTo(9.05);
    assert.equal(get('progress').textContent, 'Line 2 of 2 · lines 2–3');
    assert.deepEqual(calls.slice(start), [['play']]);
    listen.emit('click');
    assert.deepEqual(calls.at(-1), ['pause']);
    assert.equal(listen.attributes.get('data-state'), 'idle');
    assert.equal(listen.attributes.get('aria-label'), 'Play line');

    choose('mode', 'speaking');
    assert.equal(get('repeat-section').disabled, false);
    choose('repeat', 'section');
    listen.emit('click');
    playTo(9.05);
    assert.equal(get('progress').textContent, 'Line 2 of 2 · lines 2–3');
    start = calls.length;
    playTo(11.05);
    assert.equal(get('progress').textContent, 'Line 1 of 2 · lines 2–3');
    assert.deepEqual(calls.slice(start), [['seek', 7], ['play']]);
    listen.emit('click');
    assert.deepEqual(calls.at(-1), ['pause']);

    choose('mode', 'missing');
    assert.equal(get('repeat-section').disabled, true);
    assert.equal(get('repeat').value, 'line');
    choose('repeat', 'off');
    choose('speed', '1');
    choose('section-from', '0');
    assert.equal(get('progress').textContent, 'Line 1 of 3');
  });

  await t.test('song typing waits for the cue boundary after a correct early answer without seeking', () => {
    get('mode').value = 'typing';
    get('mode').emit('change');
    assert.equal(get('difficulty-field').hidden, true);
    assert.equal(get('reveal').hidden, true);
    assert.equal(get('next').hidden, true);
    assert.equal(prompt.children.map(part => part.textContent ?? part).join(''), 'First line');
    assert.equal(prompt.children[0].attributes.get('data-cursor'), 'before');
    get('listen').emit('click');
    answer.value = 'Fx';
    answer.emit('input');
    assert.equal(prompt.children[0].className, 'typing-letter is-match');
    assert.equal(prompt.children[1].className, 'typing-letter is-mismatch');
    assert.equal(prompt.children[1].textContent, 'i');
    assert.equal(prompt.children[0].attributes.has('data-cursor'), false);
    assert.equal(prompt.children[2].attributes.get('data-cursor'), 'before');
    position = 6;
    boundaryTick();
    const priorCallCount = calls.length;
    answer.value = 'firstline';
    answer.emit('input');
    assert.equal(get('progress').textContent, 'Line 1 of 3');
    assert.equal(get('feedback').textContent, 'Correct!');
    assert.equal(answer.readOnly, true);
    assert.equal(calls.length, priorCallCount);
    position = 7.05;
    boundaryTick();
    assert.equal(get('progress').textContent, 'Line 2 of 3');
    assert.deepEqual(calls.slice(priorCallCount), [['play']]);
    position = 9.05;
    boundaryTick();
    assert.deepEqual(calls.at(-1), ['pause']);
    answer.value = 'Second line';
    answer.emit('input');
    queuedAdvance();
    assert.equal(get('progress').textContent, 'Line 3 of 3');
    assert.deepEqual(calls.slice(-2), [['pause'], ['play']]);
    assert.equal(get('next').hidden, true);

    get('mode').value = 'missing';
    get('mode').emit('change');
    get('practice-back').emit('click');
    assert.equal(get('start').hidden, false);
    assert.equal(get('practice').hidden, true);
  });

  await t.test('song jobs expose server progress, bypass review on confidence, and handle errors', async () => {
    let result = { cues: [{ start: 5, end: 7, text: 'First line' }], needsReference: true };
    let responseStage;
    let jobError;
    t.mock.method(globalThis, 'fetch', async (path, options) => {
      if (path === '/api/jobs') {
        assert.deepEqual(JSON.parse(options.body), { videoId: 'abcdefghijk' });
        return Response.json({ jobId: 'first-job' }, { status: 202 });
      }
      assert.equal(path, '/api/jobs/first-job');
      if (responseStage) {
        const stageUpdate = responseStage;
        responseStage = undefined;
        return Response.json({ status: 'running', ...stageUpdate });
      }
      if (jobError) return Response.json({ status: 'error', error: jobError });
      return Response.json({ status: 'done', stage: 'correct', progress: 100, result });
    });
    const submit = () => get('song-form').emit('submit', { preventDefault() {} });
    responseStage = { stage: 'transcribe', progress: 20 };
    const submission = submit();
    await new Promise(setImmediate);
    assert.equal(get('import-progress').hidden, false);
    assert.equal(get('import-stage').textContent, 'Transcribing the audio…');
    assert.equal(get('import-meter').value, 20);
    assert.equal(get('import-percent').textContent, '20% estimated');
    responseStage = { stage: 'correct', progress: 85 };
    queuedAdvance();
    await new Promise(setImmediate);
    assert.equal(get('import-meter').value, 85);
    assert.equal(get('import-percent').textContent, '85% estimated');
    queuedAdvance();
    await submission;
    assert.equal(get('import-progress').hidden, true);
    assert.equal(get('import-meter').value, 100);
    assert.equal(get('review').hidden, false);
    assert.equal(get('practice').hidden, true);
    get('draft').value = '[00:05.00] First line';
    get('practice-draft').emit('click');
    assert.equal(get('review').hidden, true);
    assert.equal(get('practice').hidden, false);
    get('practice-options').open = true;
    get('edit-draft').emit('click');
    assert.equal(get('practice-options').open, false);
    assert.equal(get('review').hidden, false);
    get('review-back').emit('click');

    result = { cues: [{ start: 5, end: 7, text: 'Corrected line' }], needsReference: false, timingApproximate: true };
    await submit();
    assert.equal(get('review').hidden, true);
    assert.equal(get('practice').hidden, false);
    assert.equal(get('draft').value, '[00:05.000] Corrected line\n[00:07.000]');
    assert.equal(get('timing-info').hidden, false);
    assert.equal(get('timing-note').hidden, false);
    get('practice-back').emit('click');

    result = { reviewedLrc: '[00:05.00] Reviewed line\n[00:07.00]' };
    await submit();
    assert.equal(get('review').hidden, true);
    assert.equal(get('practice').hidden, false);
    assert.equal(get('timing-info').hidden, true);
    assert.equal(get('edit-draft').hidden, false);
    events.onReady();
    get('listen').emit('click');
    position = 5.5;
    boundaryTick();
    assert.equal(prompt.children[0].classList.has('is-playing'), false);
    get('reveal').emit('click');
    assert.equal(prompt.children.map(part => part.textContent ?? part).join(''), 'Reviewed line');
    assert.equal(get('feedback').textContent, 'Answer: Reviewed line');
    assert.equal(get('next').focused, true);

    get('practice-back').emit('click');
    jobError = 'Could not download audio.';
    await submit();
    assert.equal(get('import-status').textContent, jobError);
    assert.equal(get('import-progress').hidden, true);
    assert.equal(get('transcribe-link').disabled, false);

    jobError = undefined;
    responseStage = { stage: 'download', progress: 0 };
    const pending = submit();
    await new Promise(setImmediate);
    assert.equal(get('import-stage').textContent, 'Downloading the audio…');
    assert.equal(get('import-meter').value, 0);
    get('demo').emit('click');
    await pending;
    assert.equal(get('practice-heading').textContent, 'Spoken demo');
    assert.equal(get('import-progress').hidden, true);
    assert.equal(get('import-status').textContent, '');
    assert.equal(get('review').hidden, true);
  });

  await t.test('completion hides practice, reveals actions, and supports replay or a new song', () => {
    const finishDemo = () => {
      get('demo').emit('click');
      for (let line = 0; line < 4; line += 1) {
        get('reveal').emit('click');
        get('next').emit('click');
      }
    };
    finishDemo();
    assert.equal(get('practice').hidden, true);
    assert.equal(get('completion').hidden, false);
    assert.equal(get('completion-heading').focused, true);
    assert.equal(get('completion-score').textContent, '0 of 4 lines correct');
    assert.equal(get('completion-actions').hidden, true);
    queuedAdvance();
    assert.equal(get('completion-actions').hidden, false);
    get('restart').emit('click');
    assert.equal(get('completion').hidden, true);
    assert.equal(get('practice').hidden, false);
    assert.equal(get('progress').textContent, 'Line 1 of 4');
    assert.equal(answer.value, '');
    assert.equal(answer.focused, true);

    finishDemo();
    const staleReveal = queuedAdvance;
    get('choose-song').emit('click');
    assert.equal(get('start').hidden, false);
    assert.equal(get('completion').hidden, true);
    assert.equal(get('url').focused, true);
    staleReveal();
    assert.equal(get('completion-actions').hidden, true);

    window.matchMedia = () => ({ matches: true });
    finishDemo();
    assert.equal(get('completion-actions').hidden, false);
    delete window.matchMedia;
    get('choose-song').emit('click');
  });

  await t.test('speaking records a line, shows understood words, and discards a recording when the line changes', async () => {
    const tracks = [];
    const uploads = [];
    let heard = 'take a bread and start again';
    let hinted = heard;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
      getUserMedia: async () => {
        const track = { stopped: false, stop() { this.stopped = true; } };
        tracks.push(track);
        return { getTracks: () => [track] };
      },
    } } });
    globalThis.MediaRecorder = class extends EventTarget {
      state = 'inactive';
      mimeType = 'audio/webm';
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['voice']) }));
        this.dispatchEvent(new Event('stop'));
      }
    };
    Object.assign(get('take'), { pause() {} });
    let voice;
    const wordAudio = Object.assign(get('word-audio'), { plays: 0, play() { this.plays += 1; }, pause() {} });
    t.mock.method(globalThis, 'fetch', async (path, { body } = {}) => {
      if (path.startsWith('/api/say?')) {
        return voice ? Response.json(voice) : Response.json({ error: 'No voice.' }, { status: 503 });
      }
      assert.match(path, /^\/api\/speech\?lyric=\w+/);
      uploads.push(await body.text());
      return Response.json({ text: heard, hinted });
    });
    const record = () => get('record').emit('click');

    get('demo').emit('click');
    get('mode').value = 'speaking';
    get('mode').emit('change');
    assert.equal(get('answer').hidden, true);
    assert.equal(get('record').hidden, false);
    assert.equal(get('next').hidden, false);
    assert.equal(get('reveal').hidden, true);

    await record();
    assert.equal(get('record').attributes.get('data-state'), 'recording');
    await record();
    assert.deepEqual(uploads, ['voice']);
    assert.equal(tracks[0].stopped, true);
    assert.equal(get('feedback').textContent, '5 of 6 words understood.\n“breath” sounded like “bread”\nSelect a word in the lyric to hear it.');
    const said = [];
    window.speechSynthesis = { cancel() {}, speak: ({ text, rate }) => said.push([text, rate]) };
    globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    const hear = () => prompt.children.find((item) => item.textContent === 'breath').emit('click');
    await hear();
    assert.deepEqual(said, [['breath', 0.7]]);
    const spanish = { lang: 'es-MX' };
    const english = { lang: 'en-US' };
    let voices = [spanish];
    window.speechSynthesis.getVoices = () => voices;
    window.speechSynthesis.speak = ({ text, voice }) => said.push([text, voice]);
    await hear();
    assert.equal(said.length, 1);
    assert.match(get('playback-status').textContent, /no English voice/);
    voices = [spanish, { lang: 'en-GB' }, english];
    await hear();
    assert.deepEqual(said.at(-1), ['breath', english]);
    assert.equal(get('playback-status').textContent, '');
    voice = { phonemes: 'bɹˈɛθ', audio: 'UklGRg==' };
    await hear();
    assert.equal(said.length, 2);
    assert.equal(get('playback-status').textContent, '“breath” is said /bɹˈɛθ/');
    assert.equal(wordAudio.src, 'data:audio/wav;base64,UklGRg==');
    assert.equal(wordAudio.plays, 1);
    voice = undefined;
    delete window.speechSynthesis;
    delete globalThis.SpeechSynthesisUtterance;
    assert.equal(get('prompt').attributes.get('aria-hidden'), 'false');
    assert.equal(prompt.children.find((item) => item.textContent === 'breath').className, 'spoken-word is-mismatch');
    assert.equal(get('play-take').hidden, false);
    assert.equal(get('record').attributes.get('data-state'), 'idle');

    heard = 'take a bread and start a gate';
    hinted = 'take a breath and start a gate';
    await record();
    await record();
    assert.equal(get('feedback').textContent,
      '5 of 6 words understood.\nAlmost: “breath” sounded a bit like “bread”\n“again” sounded like “a”\nSelect a word in the lyric to hear it.');
    assert.equal(prompt.children.find((item) => item.textContent === 'breath').className, 'spoken-word is-close');

    heard = hinted = '';
    await record();
    await record();
    assert.match(get('feedback').textContent, /No words were heard/);

    const shown = () => prompt.children.map((part) => part.textContent ?? part).join('');
    assert.equal(get('memory-field').hidden, false);
    get('memory').value = 'hidden';
    get('memory').emit('change');
    assert.equal(shown(), '____ _ ______ ___ _____ _____.');
    assert.equal(get('prompt-description').textContent, 'The lyric is hidden. Say it from memory.');
    get('memory').value = 'first';
    get('memory').emit('change');
    assert.equal(shown(), 'T___ a b_____ a__ s____ a____.');
    assert.equal(get('prompt-description').textContent, 'First letters: T a b a s a.');
    assert.equal(get('play-take').hidden, true);
    heard = hinted = 'take a breath and start again';
    await record();
    assert.equal(shown(), 'T___ a b_____ a__ s____ a____.');
    await record();
    assert.equal(shown(), 'Take a breath and start again.');
    assert.equal(get('feedback').textContent, 'All 6 words understood!');
    get('memory').value = 'shown';

    get('next').emit('click');
    assert.equal(get('progress').textContent, 'Line 2 of 4');
    assert.equal(get('play-take').hidden, true);
    await record();
    get('next').emit('click');
    assert.equal(tracks.at(-1).stopped, true);
    assert.equal(get('record').attributes.get('data-state'), 'idle');
    assert.equal(uploads.length, 4);

    get('next').emit('click');
    get('next').emit('click');
    assert.equal(get('completion-score').textContent, '6 of 25 words understood · 1 of 4 lines learned');

    get('restart').emit('click');
    assert.equal(get('group-field').hidden, false);
    get('group').value = '2';
    get('group').emit('change');
    assert.equal(get('progress').textContent, 'Part 1 of 2');
    assert.equal(shown(), 'Take a breath and start again.\nI left my worries at the door.');
    assert.equal(prompt.classList.has('is-long'), true);
    heard = hinted = 'take a breath and start again I left my worries at the floor';
    await record();
    await record();
    assert.equal(get('feedback').textContent, '12 of 13 words understood.\n“door” sounded like “floor”\nSelect a word in the lyric to hear it.');
    get('next').emit('click');
    assert.equal(get('progress').textContent, 'Part 2 of 2');
    get('group').value = 'all';
    get('group').emit('change');
    assert.equal(get('progress').textContent, 'Part 1 of 1');
    assert.equal(shown().split('\n').length, 4);
    get('next').emit('click');
    assert.equal(get('completion-score').textContent, '0 of 25 words understood · 2 of 4 lines learned');
    get('group').value = '1';
    get('group').emit('change');
    assert.equal(prompt.classList.has('is-long'), false);

    assert.equal(get('focus-field').hidden, false);
    get('focus').value = 'weak';
    get('focus').emit('change');
    assert.equal(get('progress').textContent, 'Line 1 of 2 to learn');
    assert.equal(shown(), 'We can make it through the rain.');
    get('memory').value = 'hidden';
    get('memory').emit('change');
    assert.equal(get('progress').textContent, 'Line 1 of 4 to learn');
    get('memory').value = 'shown';
    get('memory').emit('change');
    heard = hinted = 'we can make it through the rain';
    await record();
    await record();
    get('next').emit('click');
    heard = hinted = 'the morning brings another chance';
    await record();
    await record();
    get('next').emit('click');
    assert.equal(get('completion-score').textContent, '12 of 12 words understood · 4 of 4 lines learned');
    get('restart').emit('click');
    assert.equal(get('progress').textContent, 'Line 1 of 4');
    assert.match(get('feedback').textContent, /learned every line here/);
    get('focus').value = 'all';
    get('focus').emit('change');
    assert.equal(get('feedback').textContent, 'Listen to the line, then record yourself saying it.');
    get('mode').value = 'missing';
    get('mode').emit('change');
    assert.equal(get('memory-field').hidden, true);
    get('choose-song').emit('click');
    delete globalThis.navigator;
    delete globalThis.MediaRecorder;
  });

  await t.test('progress eases only to confirmed targets and cancellation stops completion', async () => {
    let now = 0;
    let sequence = 0;
    let frame;
    window.setTimeout = (callback) => {
      frame = { callback, id: ++sequence };
      return sequence;
    };
    window.clearTimeout = (id) => {
      if (frame?.id === id) frame = undefined;
    };
    t.mock.method(performance, 'now', () => now);
    const tick = (elapsed) => {
      now += elapsed;
      const current = frame;
      frame = undefined;
      current.callback();
    };

    get('practice-back').emit('click');
    let done = false;
    t.mock.method(globalThis, 'fetch', async (path) => path === '/api/jobs'
      ? Response.json({ jobId: 'animated-job' }, { status: 202 })
      : Response.json(done
        ? { status: 'done', progress: 100, result: { reviewedLrc: '[00:05.00] Old line' } }
        : { status: 'running', stage: 'transcribe', progress: 20 }));
    const request = get('song-form').emit('submit', { preventDefault() {} });
    await new Promise(setImmediate);
    assert.equal(get('import-meter').value, 0);
    tick(500);
    assert.ok(get('import-meter').value > 0 && get('import-meter').value < 20);
    tick(1000);
    assert.equal(get('import-meter').value, 20);
    assert.equal(frame, undefined);

    done = true;
    queuedAdvance();
    await new Promise(setImmediate);
    tick(500);
    assert.equal(get('import-meter').value, 100);
    assert.equal(get('import-progress').hidden, false);
    get('demo').emit('click');
    await request;
    assert.equal(frame, undefined);
    assert.equal(get('import-progress').hidden, true);
    assert.equal(get('practice-heading').textContent, 'Spoken demo');
    delete window.setTimeout;
    delete window.clearTimeout;
  });
});
