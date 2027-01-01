"""Convert local audio into timed segments without network access."""

import os
import re
from pathlib import Path
from threading import Lock


DEFAULT_MODEL = os.environ.get("LYRICS_WHISPER_MODEL", "base.en")
MODEL_PATH = Path(__file__).resolve().parent / "models" / DEFAULT_MODEL
MAX_DURATION = 600
MAX_SPEECH_SECONDS = 90
# Each extra worker lets one more recording run at the same time, at the cost of memory.
MAX_TRANSCRIPTIONS = max(1, int(os.environ.get("LYRICS_MAX_TRANSCRIPTIONS") or 2))
_model = None
_model_lock = Lock()


class TranscriptionSetupError(Exception):
    pass


def _has_model_files(path):
    return all((path / name).is_file() for name in ("model.bin", "config.json", "tokenizer.json"))


def get_model():
    with _model_lock:
        return _load_model()


def _load_model():
    global _model
    if _model is None:
        model_name = os.environ.get("LYRICS_WHISPER_MODEL", DEFAULT_MODEL)
        model_path = MODEL_PATH if model_name == DEFAULT_MODEL else Path(__file__).resolve().parent / "models" / model_name
        if not _has_model_files(model_path):
            auto_download = os.environ.get("LYRICS_AUTO_DOWNLOAD_MODEL", "").strip().lower() in {"1", "true", "yes"}
            if auto_download:
                try:
                    from faster_whisper.utils import download_model
                    model_path.mkdir(parents=True, exist_ok=True)
                    download_model(model_name, output_dir=str(model_path), use_auth_token=False)
                except (ImportError, OSError, RuntimeError, ValueError) as error:
                    raise TranscriptionSetupError("Could not download the local Whisper model.") from error
        if not _has_model_files(model_path):
            raise TranscriptionSetupError("Install the local Whisper model using the README instructions.")
        try:
            from faster_whisper import WhisperModel
            _model = WhisperModel(str(model_path), device="cpu", compute_type="int8",
                                  num_workers=MAX_TRANSCRIPTIONS, local_files_only=True)
        except (ImportError, OSError, RuntimeError, ValueError) as error:
            raise TranscriptionSetupError("Could not load the local model. Check the README setup.") from error
    return _model


def segment_cues(segment):
    text = " ".join(segment.text.split())
    if segment.end <= segment.start or not text:
        return []
    original = {"start": segment.start, "end": segment.end, "text": text}
    words = segment.words or []
    def timed_words(items):
        return [{"start": word.start, "end": word.end, "text": word.word.strip()}
                for word in items if word.start is not None and word.end is not None
                and word.end > word.start and word.word.strip()]

    original["words"] = timed_words(words)
    if len(words) < 11 or any(word.start is None or word.end is None for word in words):
        return [original]

    groups = []
    start = 0
    for index, word in enumerate(words[:-1]):
        token = word.word.strip()
        if (index - start >= 2 and len(words) - index > 3
                and re.search(r"[.!?][\"'”’)]*$", token)
                and not re.fullmatch(r"(?:[A-Za-z]|Mr|Mrs|Ms|Dr|St|vs)\.", token, re.I)
                and words[index + 1].start >= word.end):
            groups.append(words[start:index + 1])
            start = index + 1
    if not groups:
        return [original]
    groups.append(words[start:])
    return [
        {"start": segment.start if index == 0 else group[0].start,
         "end": segment.end if index == len(groups) - 1 else group[-1].end,
         "text": " ".join("".join(word.word for word in group).split()),
         "words": timed_words(group)}
        for index, group in enumerate(groups)
    ]


def transcribe_media(path):
    model = get_model()
    from faster_whisper.audio import decode_audio

    audio = decode_audio(str(path), sampling_rate=16000)
    if len(audio) > MAX_DURATION * 16000:
        raise ValueError("Use an audio or video clip of at most 10 minutes.")
    segments, _ = model.transcribe(audio, language="en", beam_size=3, condition_on_previous_text=False,
                                   word_timestamps=True)
    return [
        cue for segment in segments for cue in segment_cues(segment)
    ]


def spoken_seconds(segments):
    """Time from the start of the first word to the end of the last one, or None without words."""
    words = [word for segment in segments for word in segment.words or []]
    return round(float(words[-1].end - words[0].start), 2) if words else None


def transcribe_speech(source, lyric=""):
    """Transcribe a short microphone recording without help, then with the lyric as a hint.

    The first text shows what a listener would hear. The second is more forgiving: it finds words that
    were close to the lyric, but would also hide real mistakes if it were used alone. `seconds` is how
    long the speaker took, without the silence before and after.
    """
    model = get_model()
    from faster_whisper.audio import decode_audio

    audio = decode_audio(source, sampling_rate=16000)
    if len(audio) < 0.3 * 16000:
        raise ValueError("That recording was too short. Record the whole line.")
    if len(audio) > MAX_SPEECH_SECONDS * 16000:
        raise ValueError(f"Keep each recording under {MAX_SPEECH_SECONDS} seconds.")

    def listen(hint=None):
        # The voice filter stops the model from inventing words when nobody speaks.
        segments, _ = model.transcribe(audio, language="en", beam_size=3, condition_on_previous_text=False,
                                       vad_filter=True, initial_prompt=hint, word_timestamps=hint is None)
        segments = list(segments)
        return " ".join(segment.text.strip() for segment in segments), spoken_seconds(segments)

    def letters(text):
        return "".join(filter(str.isalnum, text.casefold()))

    text, seconds = listen()
    needs_hint = lyric and text and letters(text) != letters(lyric)
    return {"text": text, "hinted": listen(lyric)[0] if needs_hint else text, "seconds": seconds}
