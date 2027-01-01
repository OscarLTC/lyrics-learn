<p align="center">
  <img src="logo.svg" alt="" width="56" height="56">
</p>

<h1 align="center">Lyric Lane</h1>

<p align="center"><strong>Hear it. Type it.</strong><br>
Learn English through music: an interactive dictation game with timed lyrics, local speech-to-text and YouTube practice.</p>

<p align="center">
  <a href="https://github.com/OscarLTC/lyrics-learn/actions/workflows/test.yml"><img src="https://github.com/OscarLTC/lyrics-learn/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white" alt="Python 3.11">
  <img src="https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 22">
  <img src="https://img.shields.io/badge/License-MIT-yellow" alt="MIT License">
  <img src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white" alt="Docker ready">
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/lyric-lane-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/lyric-lane-light.webp">
  <img width="100%" src="docs/lyric-lane-light.webp" alt="Lyric Lane — desktop and mobile practice interface">
</picture>

## 01 / About

Lyric Lane turns any song or spoken clip into a listening exercise. It plays one line at a time, hides some of the words, and you type the missing letters. Lyrics come from a local Whisper transcription, from subtitles, or from an LRC file, and you can review them before you start.

## 02 / Features

- **Dictation game.** Easy, Medium and Hard modes hide one word, about half the words, or every word. Scoring ignores spaces, punctuation and capitalization, and accepts contractions and their long forms ("I am" for "I'm").
- **Speaking practice.** Record yourself saying each line and see which words were understood and how your pace compares with the song. Select a word to hear it from a local voice and see its sounds. Show only the first letters, or hide the lyric, to say it from memory, and record several lines at once to build up to a whole verse. The app remembers which lines you have learned, so you can practice only the rest. Your voice is transcribed on your server and never saved.
- **Sections, speed and repeat.** Practice a few lines at a time, slow the song down to 0.5× or 0.75×, and repeat a line or the whole section until it sticks.
- **Local transcription.** [faster-whisper](https://github.com/SYSTRAN/faster-whisper) runs on the CPU, so your audio is not sent to another service. Two recordings can run at once and the rest wait in line.
- **YouTube practice.** Paste a link and a background job fetches the audio, transcribes it and lines it up with reference lyrics from LRCLIB.
- **Lyrics editor.** Review timestamped lines, compare them with reference lyrics, apply fixes and export LRC.
- **Library.** A SQLite cache stores transcriptions by video, and the edits you save take priority over them.
- **Interface.** Responsive layout, light and dark themes that follow your system, and support for reduced-motion preferences.

## 03 / How it works

```mermaid
flowchart LR
    A[Audio / video file] --> T
    Y[YouTube link] -->|yt-dlp, audio only| T
    T[faster-whisper<br>local CPU] --> R[Review & align]
    L[LRCLIB reference] -.-> R
    S[VTT / SRT / LRC] --> R
    R --> D[(SQLite library)]
    R --> G[Practice game]
```

| Layer | Stack |
| --- | --- |
| Frontend | Vanilla JavaScript (ES modules), HTML, CSS |
| Backend | Python 3.11 standard-library HTTP server, background job pipeline |
| Speech-to-text | faster-whisper (`base.en` locally, `tiny.en` on small hosts) |
| Text-to-speech | Piper (`en_US-lessac-medium`, optional) |
| Storage | SQLite |
| Delivery | Docker (non-root, read-only filesystem), GitHub Actions |

## 04 / Quick start

```sh
py -3.11 -m pip install -r requirements.txt -c requirements.lock
py -3.11 -c "from faster_whisper.utils import download_model; download_model('base.en', output_dir='models/base.en', use_auth_token=False)"
py -3.11 server.py
```

Open **http://localhost:8000**. The spoken demo works even if no model is installed. To practice from YouTube links, also install `yt-dlp`:

```sh
py -3.11 -m pip install -U "yt-dlp[default]"
```

To hear any word of a lyric and see its sounds in speaking practice, install the local English voice (about 63 MB). Without it the app uses your browser's English voice, if your system has one:

```sh
py -3.11 -m pip install "piper-tts>=1.9,<2"
py -3.11 -m piper_tts.download_voices --download-dir models/voice-en en_US-lessac-medium
```

To run it with Docker:

```sh
docker compose up --build -d
```

> Use only videos whose audio you have permission to download. The app requests the audio stream only, never cookies or logins, and deletes the temporary file once processing ends.

## 05 / Tests

```sh
node --test
python -B -m unittest
```

CI runs both suites on every push.

## 06 / Docs

- [User guide](docs/GUIDE.md) covers practice modes, reference lyrics, LRC format and the automatic YouTube flow.
- [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md)

## License

The code is available under the [MIT License](LICENSE). Song lyrics, audio and videos belong to their respective owners and are not part of this repository.

---

<p align="center"><sub>Built by <a href="https://github.com/OscarLTC">Oscar Taza</a> · <a href="https://oscartaza.me/">oscartaza.me</a></sub></p>
