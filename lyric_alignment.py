"""Align known lyric text to audio without running speech transcription."""

from functools import lru_cache
from math import isfinite
from pathlib import Path
import re
from threading import RLock
import unicodedata

from transcription import MAX_DURATION


ALIGNMENT_MODEL = "facebook/wav2vec2-base-960h"
WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")
SETUP = "Install WhisperX and download the alignment model and NLTK data as described in the README."


# The alignment model is large, so it is loaded and used by one request at a time.
_runtime_lock = RLock()


class AlignmentSetupError(Exception):
    pass


def alignment_runtime():
    with _runtime_lock:
        return _load_runtime()


@lru_cache(maxsize=1)
def _load_runtime():
    try:
        import nltk
        import whisperx
        from huggingface_hub import snapshot_download

        nltk.data.find("tokenizers/punkt_tab/english/")
        model_path = snapshot_download(ALIGNMENT_MODEL, local_files_only=True)
        if not (Path(model_path) / "vocab.json").is_file():
            raise AlignmentSetupError("The alignment model is missing vocab.json. Run the vocabulary download command in the README.")
        model, metadata = whisperx.load_align_model("en", "cpu", model_name=model_path)
        return whisperx.align, model, metadata
    except (ImportError, LookupError, OSError, RuntimeError, ValueError) as error:
        raise AlignmentSetupError(SETUP) from error


def align_lyrics(path, lines):
    align, model, metadata = alignment_runtime()
    from faster_whisper.audio import decode_audio

    audio = decode_audio(str(path), sampling_rate=16000)
    duration = len(audio) / 16000
    if duration > MAX_DURATION:
        raise ValueError("Use a video up to 10 minutes.")
    with _runtime_lock:
        return align_lines(lines, duration, lambda segment: align(
            [segment], model, metadata, audio, "cpu", interpolate_method="ignore"
        )["word_segments"])


def align_lines(lines, duration, align_segment):
    timings = []
    for line in lines:
        start = line["start"]
        end = min(line["end"] if line["end"] is not None else start + 15, start + 20, duration)
        tokens = WORD.findall(unicodedata.normalize("NFC", line["text"]).replace("’", "'"))
        row = [None] * len(tokens)
        timings.append(row)
        if not tokens or end - start < 0.1:
            continue
        words = align_segment({"start": start, "end": end, "text": " ".join(tokens)})
        if len(words) != len(tokens) or any(
            token.casefold() != result["word"].casefold() for token, result in zip(tokens, words)
        ):
            continue
        for index, word in enumerate(words):
            begin, finish, score = (word.get(key) for key in ("start", "end", "score"))
            if all(value is not None and isfinite(value) for value in (begin, finish, score)):
                if score >= 0.2 and start - 0.002 <= begin < finish <= end + 0.002:
                    row[index] = {"start": max(start, float(begin)), "end": min(end, float(finish))}
    return timings
