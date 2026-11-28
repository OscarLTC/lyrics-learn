import unittest
from types import SimpleNamespace

from transcription import segment_cues


class SegmentCueTests(unittest.TestCase):
    def segment(self, text):
        words = [SimpleNamespace(word=" " + token, start=i, end=i + 0.75)
                 for i, token in enumerate(text.split())]
        return SimpleNamespace(text=text, words=words, start=0, end=len(words))

    def test_splits_long_segment_at_sentence_boundary_using_word_times(self):
        segment = self.segment("We finally made it home. The lights were still on inside.")
        cues = segment_cues(segment)
        self.assertEqual([cue["text"] for cue in cues],
                         ["We finally made it home.", "The lights were still on inside."])
        self.assertEqual(cues[0]["end"], 4.75)
        self.assertEqual(cues[1]["start"], 5)

    def test_leaves_long_sentence_whole_without_a_reliable_boundary(self):
        segment = self.segment("We left the house before the morning light reached the front porch")
        self.assertEqual([cue["text"] for cue in segment_cues(segment)], [segment.text])
