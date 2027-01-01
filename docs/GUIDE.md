# Lyric Lane — User guide

A browser-based English dictation game with a spoken demo, local media transcription, and YouTube practice.

## Run locally

```sh
py -3.11 -m pip install -r requirements.txt -c requirements.lock
py -3.11 -c "from faster_whisper.utils import download_model; download_model('base.en', output_dir='models/base.en', use_auth_token=False)"
py -3.11 server.py
```

Run the commands from the project directory. The first two commands download the dependency and English model once. Transcription itself uses the local model on CPU, without sending media to another service. On systems without the Windows Python launcher, use Python 3.11 directly.

Open `http://localhost:8000` (the app redirects `127.0.0.1` there, because many music videos refuse to play on a page with an IP address). Under **More sources → Use a local audio or video file**, choose a short MP3 or MP4 and click **Transcribe file**. Review the LRC draft, select **Start practice**, then play a line or select **Download LRC**. For your first test, use a short clip with clear English speech. Singing and background music may reduce transcription accuracy. The spoken demo is also available without installing a model. The theme follows your system until you change it with **Dark mode**; your choice is saved in this browser.

## YouTube practice

To transcribe from a link, install yt-dlp in the same Python environment (with a supported Node.js runtime on PATH):

```powershell
py -3.11 -m pip install -U "yt-dlp[default]"
```

Restart the server. Paste a YouTube link on the start screen and select **Continue**. Use only videos whose audio you have permission to download. The app requests only an audio stream, without browser cookies or a login, then transcribes it locally. The temporary download is removed when processing ends or fails. Try a public, non-live video up to 10 minutes; the app accepts at most 50 MB of downloaded audio. Some videos may not provide an accessible audio stream.

Open **More sources → Use existing subtitles** and select **Load subtitles** to use a public creator-provided English caption track or your own subtitle file without transcribing. The video must allow embedding to play in practice mode; you can download the LRC from the review panel without playing the video.

Transcriptions are cached in the local SQLite database `data/lyrics.sqlite3` by video ID, so different URLs for the same video reuse the same draft. **Save to library** stores your edits separately from the original transcription. Opening the same link again loads that reviewed version directly into practice without downloading audio again.

In review, open **Compare with reference lyrics**. To correct the words, paste the lyrics for the exact recording (plain text or LRC, not a web link) into **Reference lyrics** and choose **Compare with reference**. Or expand **Find reference lyrics on LRCLIB**, check the suggested title and artist, and choose a result. Older cached drafts may need the song title entered manually. The manual lookup sends only the search fields to LRCLIB after you click the button. The automatic YouTube preparation flow also searches LRCLIB using track and artist inferred from the video title (never the audio). It uses plain text and does not send or use the video's audio or timing.

The comparison ignores reference timestamps and metadata. Suggestions replace short phrases surrounded by matching text without moving any time markers in the draft. Expand **Differences to check manually** to review unmatched sections. Saving a reviewed YouTube draft also saves its reference text so you can reuse it without another lookup.

Use **Preview full replacement** to put all reference words on the existing draft timestamps at once. The app estimates which cue should hold text that Whisper missed, but cannot recover exact timing for omitted phrases without listening to the audio. Review the preview before replacing the draft, then edit or save as usual.

Alternatively, upload a VTT, SRT or LRC file or paste timed lyrics for that exact version:

```lrc
[00:12.50] Take a breath and start again.
[00:16.20] I left my worries at the door.
[00:20.00]
```

For LRC input, each timestamp marks a line's start and the preceding line's end. Add a final empty timestamp to stop playback before the video ends. LRC cannot encode overlapping end times, but caption playback uses the original ends. The YouTube player may start at a nearby keyframe.

Type the missing letters in order. Spaces, punctuation, and capitalization do not affect scoring. Contractions and their long forms are interchangeable, such as "I am" for "I'm" or "going to" for "gonna"; the blanks then show the spelling used in the lyric. Other spelling mistakes still count. Answers are checked word by word, so once you type a space, a missing or extra letter does not affect the words after it. Practice keeps the letters you actually type visible, so incorrect input can be reviewed and corrected without replacing it with the expected answer. Browser spellcheck, browser autocorrection and automatic capitalization are disabled for the exercise input. This is separate from automatic transcript correction before practice. A correct answer advances to the next line without changing difficulty. Easy hides one word, Medium hides roughly half, and Hard hides every word. You can edit or replay without penalty, or choose **Show answer** to skip a line. Changing difficulty starts a new round.

In Missing words and Song typing, an early correct answer keeps the current line playing and advances naturally when the cue ends, without skipping the remaining audio. If the answer is not yet correct at that point, playback pauses until you get it right. Adjacent lines reuse the current position. **Play line** replays from the selected line's start.

## Sections, speed and repeat

These settings are under **Practice options** and work in every practice mode.

**From line** and **To line** limit practice to one part of the song, such as a verse. The round, the score and **Try again** then cover only those lines. Changing either one starts a new round.

**Speed** plays the song at 0.5×, 0.75× or 1×. A few YouTube videos offer fewer speeds and then play at the nearest one.

**Repeat** set to **This line** plays the current line again and again. In Missing words and Song typing it moves on once your answer is correct. **Whole section**, available in Say the line, plays the section from the current line, shows each lyric as it is sung and starts over after the last line, so you can say the words along with the song. Select the play button again to stop, or start a recording.

## Speaking practice

Open **Practice options** and set **Practice mode** to **Say the line**. Play the line, select the microphone button, say the lyric and select it again to stop. Speak normally instead of singing, and keep each recording under 18 seconds per line. Green words were understood. Amber words were almost right: the app recognized them only after checking the lyric, so they count but are worth another try. Red words were not understood, and the app shows what it heard in their place. Use **Play my recording** and **Play line** to compare your voice with the original, record again as often as you like, or select **Next line** at any time. The final score adds up your best attempt at each line.

Select any word in the result to hear it said slowly and see its sounds in phonetic symbols, such as “through” /θɹˈuː/. The mark ˈ comes before the stressed part of the word. Use this when a word stays red: listen, say it again, and compare with **Play my recording**. The voice says the word alone, which can differ a little from how the singer runs it into the next word.

The voice runs on the app server and needs a one-time setup, in the same Python environment as the server:

```sh
py -3.11 -m pip install "piper-tts>=1.9,<2"
py -3.11 -m piper_tts.download_voices --download-dir models/voice-en en_US-lessac-medium
```

With Docker, build the image with `--build-arg INSTALL_VOICE=1`. Without this voice the app uses your browser's English voice and cannot show the sounds. If your device has no English voice either, the app says so instead of reading the word with another language's sounds. The spoken demo always uses the browser's voice.

When most of the line was understood, the result also shows your pace: the time you took compared with how long the line lasts in the song. A pace of 0.7× means you were slower than the song, so practicing at 0.75× speed is a good next step. The line's length includes any pause before the next line, so a line that ends in a pause reads as slower than it is sung. The pace is not shown for the spoken demo.

To say more at once, set **Lines per recording** to 2, 4 or **Whole section**. Practice then goes part by part: **Play line** plays the whole part, and one recording covers all of its lines, up to 88 seconds. Changing it starts a new round. Long recordings take longer to check, and the amber "almost right" hint works best in the first half minute.

To learn a song by heart, set **Lyric** in **Practice options** to **First letters** or **Hidden**. The line then shows only the first letter of each word, or only blanks, until your recording has been checked. The result shows the whole lyric with the same colors, and the line is hidden again when you record once more.

The app remembers how each line went the last time you recorded it. A line counts as learned when at least 85% of its words were understood, at the current **Lyric** setting or a harder one, so a line you can say with the lyric hidden is also learned with it shown. The final score shows how many lines of the section you have learned. Set **Lines to practice** to **Only lines not learned yet** to skip the lines you already know; **Try again** then brings back only the ones still missing. Once every line is learned, all of them come back for practice.

This progress is saved in your browser for each YouTube video or file name, not on the server. It stays with that browser and is removed if you clear the site's data. A line that appears more than once in a song, such as a chorus, shares its progress.

The result tells you whether the words were understood; it is not a pronunciation grade. The Whisper model can guess the right word from context when a sound was wrong, and it can also mishear a word you said well. Contractions, digits, dropped endings such as "walkin'" and common words that sound the same are accepted.

Recordings are sent only to the app server, transcribed in memory with the same local model, and never saved. The browser asks for microphone access and allows it only on `localhost` or over HTTPS.

## Tests

Run `node --test` and `python -B -m unittest` for the automated suites.
For the missing-letter layout regression, paste `scripts/check-slot-layout.js`
into the browser console on the loaded app. It checks 60 typing/deletion states
across narrow and wide layouts, including wrapped words, using real geometry.

### Brand assets

`logo.svg` is the master for the rounded, staggered LL monogram. The header
inverts it in dark mode; app icons use a neutral light background. To regenerate
the PNG, SVG favicon and multi-resolution ICO assets, install Pillow in your
development environment and run `python scripts/generate_icons.py`.
Restart the server after asset-route changes, then reload the browser.

```sh
node --test
python -B -m unittest
```

## Automatic YouTube preparation

A bounded background job prepares the selected recording and reports its progress. The horizontal bar displays a stage-weighted estimate (0/20/75/85/100%), not a byte counter or remaining-time estimate; it smoothly approaches each confirmed server milestone and waits there until the next update. Completion reaches 100% before switching views; reduced-motion preferences skip the animation. When LRCLIB provides one sufficiently similar reference, the entire lyric replaces the transcript, including missing lines and repeated choruses. The first result containing usable lyrics is evaluated: more than half of the words in both texts must match in order, with at least six matching words and no explicit artist/version conflict. Later alternatives do not veto a matching first result. If that reference does not qualify, manual review is offered. Catalog timestamps are not adopted: line timing is estimated from recording-derived word anchors and interpolation, so missing passages may need timing adjustments. Older automatic caches are rebuilt from the original transcript; saved human reviews always take precedence. Jobs are in memory and are not durable across server restarts.

Two recordings are processed at the same time by default, and further songs wait in line (up to eight jobs in total). Songs already in the library do not wait. Set `LYRICS_MAX_TRANSCRIPTIONS` before starting the server to change the number: use `1` on a small host, since each extra recording needs more memory and shares the same CPU.

## Practice interface

Practice keeps the video, lyric and essential playback controls together. Mode, difficulty and secondary actions live in the options popover. Quicksand is loaded from Google Fonts at weight 300, with a system sans-serif fallback if unavailable; the font request contacts Google. Normal desktop practice is compact, while long lyrics, zoom and small screens can scroll rather than clipping content.
