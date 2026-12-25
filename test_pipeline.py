"""Offline tests for automatic preparation and recording-safe correction."""
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore, Event, Thread
from time import monotonic, sleep
from unittest.mock import patch

from automatic_reference import compatible_artist, correct
from lyrics_store import find_lyrics, store_alignment, store_automatic, store_draft, store_review
from pipeline_jobs import Jobs
from server import prepare_song


CUES = [{"start": 12.2, "end": 21.0, "text": "Let all the stars shine through the night and bring us safely home again"}]
TITLE = "Some Artist - Our Song (Official Audio)"
TEXT = CUES[0]["text"].replace("stars", "lights")
RECORD = {"trackName": "Our Song", "artistName": "Some Artist", "plainLyrics": TEXT}


class PipelineTest(unittest.TestCase):
    def test_reference_rejects_wrong_artist_unusable_lyrics_and_missing_service(self):
        for records in ([], [{**RECORD, "artistName": "Other"}], [{**RECORD, "plainLyrics": "Something else"}]):
            with self.subTest(records=records), patch("automatic_reference.search", return_value=records):
                self.assertEqual(correct(CUES, TITLE), {"cues": CUES, "title": TITLE, "needsReference": True})
        with patch("automatic_reference.search", side_effect=TimeoutError):
            self.assertTrue(correct(CUES, TITLE)["needsReference"])

    def test_first_usable_match_wins_despite_later_conflicting_edition(self):
        first = {**RECORD, "trackName": "Our Song: deluxe release",
                 "artistName": "Some Artist feat. Guest", "plainLyrics": "Hello!\n" + TEXT}
        with patch("automatic_reference.search", return_value=[{}, {**RECORD, "plainLyrics": " "}, first, RECORD]):
            result = correct(CUES, TITLE)
        self.assertFalse(result["needsReference"])
        self.assertEqual([r["text"] for r in result["cues"]], ["Hello!", TEXT])

    def test_synced_only_fallback_uses_words_not_catalog_timestamps(self):
        record = {**RECORD, "plainLyrics": None, "syncedLyrics": "[99:00] " + TEXT}
        with patch("automatic_reference.search", return_value=[record]):
            result = correct(CUES, TITLE)
        self.assertEqual(result["reference"], TEXT)
        self.assertEqual(result["cues"], [{**CUES[0], "text": TEXT}])

    def test_manual_query_parity_and_first_artist_with_repeated_alias(self):
        from io import BytesIO
        from json import dumps
        cues = [{**CUES[0], "text": "silver foxes hurry past the window before twilight every night"}]
        ref = "Silver foxes wander past our window before dawn every morning."
        record = {"artistName": "Audioslave (Audioslave)", "trackName": "Like a stone",
                  "albumName": "Audioslave", "plainLyrics": ref}
        records = [{"trackName": "Like a Stone", "artistName": "Someone Else", "syncedLyrics": "[00:00] unrelated"},
                   {"plainLyrics": "missing display metadata"}, record, {**record, "plainLyrics": "a later edition"}]
        for title in ("Audioslave - Like a Stone (Official Video)", "Audioslave — Like a Stone [ Official Music   Video ]"):
            with self.subTest(title=title), patch("automatic_reference.urlopen", return_value=BytesIO(dumps(records).encode())) as get:
                result = correct(cues, title)
            request = get.call_args.args[0]
            self.assertEqual(request.full_url, "https://lrclib.net/api/search?track_name=Like+a+Stone&artist_name=Audioslave")
            self.assertEqual(get.call_count, 1)
            self.assertFalse(result["needsReference"])
            self.assertEqual(result["cues"][0]["text"], ref)

    def test_only_duplicate_parenthetical_artist_names_are_collapsed(self):
        self.assertTrue(compatible_artist("Audioslave", "Audioslave (AUDIOSLAVE)"))
        self.assertTrue(compatible_artist("The Example", "Example (Thé Example)"))
        self.assertFalse(compatible_artist("Audioslave", "Someone Else (Audioslave)"))
        self.assertFalse(compatible_artist("Audioslave", "Audioslave (Other Band)"))
        self.assertFalse(compatible_artist("Audioslave", "Other Band feat. Audioslave"))

    def test_strict_majority_of_both_texts_in_order(self):
        draft = [{**CUES[0], "text": "one two three four five six seven eight nine ten"}]
        for reference, allowed in [
                ("one two three four five six winter spring summer autumn", True),
                ("one two three four five winter spring summer autumn now", False),
                ("one two three four five six a b c d e f", False),
                ("ten nine eight seven six five four three two one", False),
        ]:
            with self.subTest(reference=reference), patch("automatic_reference.search", return_value=[
                {**RECORD, "plainLyrics": reference}, {**RECORD, "plainLyrics": draft[0]["text"]},
            ]):
                self.assertEqual(correct(draft, TITLE)["needsReference"], not allowed)

    def test_job_stages_correction_cached_and_review_wins(self):
        stages = []
        with (TemporaryDirectory() as folder, patch("lyrics_store.DB_PATH", Path(folder)/"library.sqlite3"),
              patch("server.download_youtube_audio", return_value=(Path(folder)/"audio", TITLE)) as download,
              patch("server.transcribe_media", return_value=CUES) as transcribe,
              patch("automatic_reference.search", return_value=[RECORD]) as search):
            result = prepare_song("abcdefghijk", stages.append)
            self.assertEqual(stages, ["download", "transcribe", "format", "correct"])
            self.assertEqual(result["cues"], [{**CUES[0], "text": TEXT}])
            self.assertFalse(result["needsReference"])
            self.assertEqual(prepare_song("abcdefghijk", stages.append)["cues"], result["cues"])
            self.assertTrue(store_review("abcdefghijk", "[00:12.20] My reviewed line", TEXT))
            self.assertIn("My reviewed line", prepare_song("abcdefghijk", stages.append)["reviewedLrc"])
            download.assert_called_once()
            transcribe.assert_called_once()
            search.assert_called_once_with("Some Artist", "Our Song")

    def test_all_catalog_lines_replace_draft_including_missing_intro_repeat_and_outro(self):
        lines = ["Hey there!", "We saw the daylight break over the quiet town.",
                 "Sing it again!", "Sing it again!",
                 "Hold my hand until the last of the lights goes out.", "Goodnight, goodnight."]
        cues = [{"start": 8.0, "end": 12.0, "text": "We saw the daylight break over the quiet town"},
                {"start": 13, "end": 14, "text": "Sing it again"},
                {"start": 16, "end": 23, "text": "Hold my hand until the last of the lights goes out nonsense"}]
        record = {**RECORD, "plainLyrics": "\n".join(lines), "syncedLyrics": "[99:00] Wrong timing"}
        with patch("automatic_reference.search", return_value=[record]):
            result = correct(cues, TITLE)
        self.assertEqual([row["text"] for row in result["cues"]], lines)
        self.assertTrue(result["timingApproximate"])
        self.assertLess(result["cues"][0]["start"], 8.)
        self.assertEqual(result["cues"][1]["start"], 8.)
        self.assertEqual(result["cues"][4]["start"], 16.)
        self.assertTrue(all(0 <= r["start"] < r["end"] <= 23 for r in result["cues"]))
        self.assertTrue(all(a["end"] <= b["start"] for a,b in zip(result["cues"], result["cues"][1:])))

    def test_zero_start_missing_intro_still_gets_positive_time(self):
        with patch("automatic_reference.search", return_value=[{**RECORD, "plainLyrics": "Hello!\n" + TEXT}]):
            result = correct([{**CUES[0], "start": 0}], TITLE)
        self.assertEqual(result["cues"][0]["text"], "Hello!")
        self.assertGreater(result["cues"][1]["start"], result["cues"][0]["start"])

    def test_similar_metadata_allowed_but_not_a_different_version(self):
        with patch("automatic_reference.search", return_value=[RECORD]):
            self.assertFalse(correct(CUES, "Some Artst - Our Songs")["needsReference"])
            self.assertTrue(correct(CUES, "Some Artist - Our Song (Live)")["needsReference"])

    def test_partial_automatic_cache_is_rebuilt_from_original_without_audio_or_manual_overwrite(self):
        with (TemporaryDirectory() as folder, patch("lyrics_store.DB_PATH", Path(folder)/"library.sqlite3"),
              patch("server.download_youtube_audio") as download, patch("server.transcribe_media") as transcribe,
              patch("automatic_reference.search", return_value=[RECORD]) as search):
            store_draft("abcdefghijk", CUES, TITLE)
            store_automatic("abcdefghijk", {"cues": [], "reference": "old wrong lyrics", "needsReference": False})
            result = prepare_song("abcdefghijk", lambda _: None)
            self.assertEqual(result["correctionMode"], "full-reference")
            self.assertEqual(result["cues"][0]["text"], TEXT)
            self.assertTrue(prepare_song("abcdefghijk", lambda _: None)["cached"])
            store_review("abcdefghijk", "[00:01] My edit", "my own source")
            self.assertEqual(prepare_song("abcdefghijk", lambda _: None)["reviewedLrc"], "[00:01] My edit")
            search.assert_called_once()
            download.assert_not_called()
            transcribe.assert_not_called()

    def test_legacy_valid_selected_reference_is_reprojected_even_offline(self):
        previous = {"title": TITLE, "reference": "[Oh!]\n" + TEXT, "cues": CUES, "needsReference": False}
        with patch("automatic_reference.search") as search:
            result = correct(CUES, TITLE, previous)
        self.assertEqual([r["text"] for r in result["cues"]], ["[Oh!]", TEXT])
        search.assert_not_called()

    def test_job_progress_moves_only_at_stage_checkpoints(self):
        from queue import Queue
        observed, advance = Queue(), Queue()
        jobs = Jobs()
        def worker(_, stage):
            for name in ("cache", "download", "transcribe", "format", "correct"):
                stage(name)
                observed.put(name)
                advance.get(timeout=3)
            return {}
        key = jobs.start("one", worker)
        for name, percentage in zip(("cache", "download", "transcribe", "format", "correct"), (0, 0, 20, 75, 85)):
            self.assertEqual(observed.get(timeout=2), name)
            self.assertEqual(jobs.get(key)["progress"], percentage)
            advance.put(None)

    def test_running_jobs_deduplicate_enforce_limit_and_free_it_after_failure(self):
        jobs = Jobs(limit=1)
        entered, resume = Event(), Event()
        def worker(video, stage):
            stage("correct")
            entered.set()
            resume.wait(3)
            raise ValueError("Recording unavailable.")
        key = jobs.start("one", worker)
        try:
            self.assertTrue(entered.wait(2))
            self.assertEqual(jobs.start("one", worker), key)
            self.assertIsNone(jobs.start("two", worker))
            self.assertIsNone(jobs.get("unknown"))
            self.assertEqual(jobs.get(key), {"status": "running", "stage": "correct", "progress": 85})
        finally:
            resume.set()
        deadline = monotonic() + 2
        while jobs.get(key)["status"] == "running" and monotonic() < deadline:
            sleep(.01)
        self.assertEqual(jobs.get(key)["error"], "Recording unavailable.")
        self.assertIsNotNone(jobs.start("two", lambda *_: {}))

    def test_songs_share_audio_slots_then_queue_without_blocking_saved_ones(self):
        running, resume = {"video-one--", "video-two--"}, Event()
        entered = {video: Event() for video in (*running, "video-three")}
        def download(video, _):
            entered[video].set()
            resume.wait(5)
            return Path("audio"), TITLE
        def wait_for(check):
            deadline = monotonic() + 3
            while not check() and monotonic() < deadline:
                sleep(.01)
            self.assertTrue(check())
        jobs = Jobs()
        with (TemporaryDirectory() as folder, patch("lyrics_store.DB_PATH", Path(folder)/"library.sqlite3"),
              patch("server.AUDIO_SLOTS", BoundedSemaphore(2)), patch("server.download_youtube_audio", side_effect=download),
              patch("server.transcribe_media", return_value=CUES), patch("automatic_reference.search", return_value=[])):
            store_draft("saved-video", CUES, TITLE)
            store_review("saved-video", "[00:01] Saved", "")
            try:
                keys = [jobs.start(video, prepare_song) for video in sorted(running)]
                self.assertTrue(all(entered[video].wait(3) for video in running))
                keys.append(jobs.start("video-three", prepare_song))
                wait_for(lambda: jobs.get(keys[2])["stage"] == "queue")
                self.assertFalse(entered["video-three"].is_set())
                saved = jobs.start("saved-video", prepare_song)
                wait_for(lambda: jobs.get(saved)["status"] == "done")
            finally:
                resume.set()
            wait_for(lambda: all(jobs.get(key)["status"] == "done" for key in keys))

    def test_failed_audio_work_frees_its_slot_and_a_long_wait_is_reported(self):
        from server import AudioBusyError, audio_slot
        with patch("server.AUDIO_SLOTS", BoundedSemaphore(1)):
            with self.assertRaises(RuntimeError), audio_slot():
                raise RuntimeError
            with audio_slot(), self.assertRaises(AudioBusyError), audio_slot(timeout=.01):
                pass

    def test_concurrent_updates_to_one_song_keep_both_results(self):
        with TemporaryDirectory() as folder, patch("lyrics_store.DB_PATH", Path(folder)/"library.sqlite3"):
            for attempt in range(10):
                video = f"video-{attempt:05}"
                store_draft(video, CUES, TITLE)
                threads = [Thread(target=store_automatic, args=(video, {"cues": CUES})),
                           Thread(target=store_alignment, args=(video, {"lines": []}))]
                for thread in threads:
                    thread.start()
                for thread in threads:
                    thread.join()
                self.assertTrue({"automatic", "alignment"} <= find_lyrics(video).keys())

    def test_http_contract_and_exact_public_origin(self):
        import json
        from http.client import HTTPConnection
        from http.server import ThreadingHTTPServer
        from server import Handler
        jobs = Jobs()
        result = {"cues": CUES, "title": TITLE, "needsReference": True}
        with (ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server,
              patch("server.JOBS", jobs), patch("server.prepare_song", return_value=result),
              patch("server.PUBLIC_ORIGIN", "https://practice.test")):
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            def request(method, path, host="practice.test", origin="https://practice.test"):
                conn = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                try:
                    conn.request(method, path, '{"videoId":"abcdefghijk"}' if method == "POST" else None,
                                 {"Host": host, "Origin": origin, "Content-Type": "application/json"})
                    with conn.getresponse() as resp:
                        return resp.status, json.load(resp)
                finally:
                    conn.close()
            try:
                self.assertEqual(request("POST", "/api/jobs", origin="https://other.test")[0], 403)
                self.assertEqual(request("POST", "/api/jobs", host="other.test")[0], 403)
                status, payload = request("POST", "/api/jobs")
                self.assertEqual(status, 202)
                path = "/api/jobs/" + payload["jobId"]
                deadline = monotonic()+3
                while monotonic() < deadline:
                    status, body = request("GET", path)
                    if body.get("status") != "running":
                        break
                    sleep(.01)
                self.assertEqual(status, 200)
                self.assertEqual(body["result"], result)
                self.assertEqual(body["progress"], 100)
                self.assertEqual(request("GET", "/api/jobs/unknown")[0], 404)
                self.assertEqual(request("GET", "/healthz")[0], 200)
            finally:
                server.shutdown()
                thread.join(timeout=3)
