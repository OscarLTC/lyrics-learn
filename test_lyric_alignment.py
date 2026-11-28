import unittest
from unittest.mock import Mock

from lyric_alignment import align_lines


class LyricAlignmentTests(unittest.TestCase):
    def test_passes_corrected_words_and_never_fills_missing_timings(self):
        segment = Mock(return_value=[
            {"word": "This", "start": 2.2, "end": 2.6, "score": 0.8},
            {"word": "is", "start": 2.6, "end": 2.7},  # No acoustic confidence.
            {"word": "corrected", "start": 2.9, "end": 3.5, "score": 0.9},
        ])
        result = align_lines([{"start": 2.0, "end": 4.0, "text": "This is corrected!"}], 10, segment)
        segment.assert_called_once_with({"start": 2.0, "end": 4.0, "text": "This is corrected"})
        self.assertEqual(result, [[{"start": 2.2, "end": 2.6}, None, {"start": 2.9, "end": 3.5}]])

    def test_does_not_use_word_positions_if_model_returns_different_words(self):
        mock = Mock(return_value=[{"word": "wrong", "start": 0, "end": 1, "score": 1}])
        self.assertEqual(align_lines([{"start": 0, "end": 2, "text": "Right"}], 10, mock), [[None]])
