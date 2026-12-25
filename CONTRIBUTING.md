# Contributing to Lyric Lane

Thanks for your interest. Lyric Lane is a personal project, but bug reports, ideas and small pull requests are welcome.

## Before you start

- For a bug or an idea, open an [issue](https://github.com/OscarLTC/lyrics-learn/issues/new/choose) first.
- For anything bigger than a small fix, describe the change in an issue before writing code, so we can agree on the approach.

## Local setup

```sh
py -3.11 -m pip install -r requirements.txt -c requirements.lock
py -3.11 server.py
```

See the [README](README.md#04--quick-start) for the Whisper model and optional YouTube support.

## Pull requests

1. Create a branch from `master`.
2. Keep each change focused. Vanilla JavaScript on the frontend and the Python standard library on the backend: avoid adding frameworks or dependencies without discussing it first.
3. Add or update tests for behavior changes, then run both suites:

   ```sh
   node --test
   python -B -m unittest
   ```

4. Use [Conventional Commits](https://www.conventionalcommits.org/) for messages, for example `fix: keep cursor on wrapped words`.
5. Open the pull request and fill in the template.

## Content

Do not commit song lyrics, transcriptions, audio or the local `data/` library. Lyrics are copyrighted by their owners.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE) and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
