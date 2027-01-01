import base64
import io
import unittest
import wave
from unittest.mock import patch

import voice


class FakeVoice:
    def __init__(self):
        self.spoken = []

    def phonemize(self, text):
        return [["θ", "ɹ", "ˈ", "u", "ː"], [" ", "ð", "ə"]]

    def synthesize_wav(self, text, wav, syn_config=None):
        self.spoken.append((text, syn_config))
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(22050)
        wav.writeframes(b"\x00\x00" * 10)


class VoiceTests(unittest.TestCase):
    def setUp(self):
        voice.say.cache_clear()
        self.addCleanup(voice.say.cache_clear)

    def test_returns_the_sounds_and_a_playable_recording_and_reuses_them(self):
        fake = FakeVoice()
        with patch("voice._runtime", return_value=(fake, "slow")):
            result = voice.say("through the")
            self.assertEqual(voice.say("through the"), result)
        self.assertEqual(result["phonemes"], "θɹˈuː ðə")
        self.assertEqual(fake.spoken, [("through the", "slow")])
        with wave.open(io.BytesIO(base64.b64decode(result["audio"]))) as wav:
            self.assertEqual(wav.getnframes(), 10)

    def test_reports_a_missing_voice_without_remembering_the_failure(self):
        voice._runtime.cache_clear()
        with patch("voice.VOICE_PATH", voice.VOICE_PATH.with_name("missing.onnx")):
            for _ in range(2):
                with self.assertRaises(voice.VoiceSetupError):
                    voice.say("through")
        voice._runtime.cache_clear()


if __name__ == "__main__":
    unittest.main()
