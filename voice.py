"""Say English text with a local voice and spell out its sounds."""

import base64
import io
import wave
from functools import lru_cache
from pathlib import Path
from threading import Lock

VOICE_PATH = Path(__file__).resolve().parent / "models" / "voice-en" / "en_US-lessac-medium.onnx"
SETUP = "Install piper-tts and download the English voice as described in the README."
MAX_SAY_CHARACTERS = 80
# Above 1 the voice speaks more slowly, which makes single words easier to follow.
SLOWDOWN = 1.4
_speaking = Lock()


class VoiceSetupError(Exception):
    pass


@lru_cache(maxsize=1)
def _runtime():
    try:
        from piper_tts import PiperVoice, SynthesisConfig
    except ImportError as error:
        raise VoiceSetupError(SETUP) from error
    if not VOICE_PATH.is_file() or not VOICE_PATH.with_name(VOICE_PATH.name + ".json").is_file():
        raise VoiceSetupError(SETUP)
    return PiperVoice.load(str(VOICE_PATH)), SynthesisConfig(length_scale=SLOWDOWN)


@lru_cache(maxsize=512)
def say(text):
    """Return the sounds of the text in phonetic symbols and a WAV recording of it, base64-encoded."""
    voice, settings = _runtime()
    recording = io.BytesIO()
    with _speaking:
        phonemes = " ".join("".join(sentence).strip() for sentence in voice.phonemize(text))
        with wave.open(recording, "wb") as wav:
            voice.synthesize_wav(text, wav, syn_config=settings)
    return {"phonemes": phonemes, "audio": base64.b64encode(recording.getvalue()).decode()}
