"""Exercise the subtitle adapter without making network calls."""

import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from subprocess import CompletedProcess
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore, Thread
from unittest.mock import patch

from server import HOST, Handler, default_public_origin, read_public_captions


class CaptionsTest(unittest.TestCase):
    def test_reload_with_query_still_serves_page_and_javascript_modules(self):
        with ThreadingHTTPServer((HOST, 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            connection = HTTPConnection(HOST, server.server_port, timeout=3)
            try:
                for path, content_type, status in (
                    ("/?", "text/html", 200),
                    ("/app.mjs?v=1", "text/javascript", 200),
                    ("/captions.mjs", "text/javascript", 200),
                    ("/recorder.mjs", "text/javascript", 200),
                    ("/progress.mjs", "text/javascript", 200),
                    ("/logo.svg", "image/svg+xml", 200),
                    ("/favicon.svg", "image/svg+xml", 200),
                    ("/favicon.ico?v=ll-1", "image/x-icon", 200),
                    ("/favicon-32x32.png", "image/png", 200),
                    ("/apple-touch-icon.png", "image/png", 200),
                    ("/icon-192.png", "image/png", 200),
                    ("/icon-512.png", "image/png", 200),
                    ("/site.webmanifest", "application/manifest+json", 200),
                    ("/server.py?v=1", "text/html", 404),
                ):
                    connection.request("GET", path, headers={"Host": f"localhost:{server.server_port}"})
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, status)
                        self.assertEqual(response.headers.get_content_type(), content_type)
                        response.read()
                for path, status in (("/", 302), ("/app.mjs", 200), ("/healthz", 200)):
                    connection.request("GET", path)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, status)
                        if status == 302:
                            self.assertEqual(response.headers["Location"], f"http://localhost:{server.server_port}/")
                        response.read()
            finally:
                connection.close()
                server.shutdown()
                thread.join(timeout=3)

    def test_resolves_platform_public_origin_in_priority_order(self):
        with patch.dict("os.environ", {"RENDER_EXTERNAL_URL": "https://app.onrender.com/"}, clear=True):
            self.assertEqual(default_public_origin(), "https://app.onrender.com")
        with patch.dict("os.environ", {"SPACE_HOST": "user-lyrics.hf.space"}, clear=True):
            self.assertEqual(default_public_origin(), "https://user-lyrics.hf.space")
        with patch.dict("os.environ", {"KOYEB_PUBLIC_DOMAIN": "app-user.koyeb.app"}, clear=True):
            self.assertEqual(default_public_origin(), "https://app-user.koyeb.app")
        with patch.dict("os.environ", {
            "LYRICS_PUBLIC_ORIGIN": "https://custom.example.com/",
            "RENDER_EXTERNAL_URL": "https://app.onrender.com/",
        }, clear=True):
            self.assertEqual(default_public_origin(), "https://custom.example.com")

    def test_reads_subtitles_from_the_exact_video(self):
        def fake_run(command, *, cwd, **kwargs):
            self.assertEqual(command[-1], "https://www.youtube.com/watch?v=abcdefghijk")
            for flag in ("--ignore-config", "--no-cookies", "--no-cache-dir", "--skip-download", "--no-write-auto-subs"):
                self.assertIn(flag, command)
            self.assertNotIn("--netrc", command)
            Path(cwd, "captions.en.vtt").write_text("WEBVTT", encoding="utf-8")
            return CompletedProcess(command, 0)

        with patch("server.subprocess.run", side_effect=fake_run):
            self.assertEqual(read_public_captions("abcdefghijk"), (200, {"captions": "WEBVTT"}))

    def test_reports_unavailable_track_without_fabricating_lyrics(self):
        with patch("server.subprocess.run", return_value=CompletedProcess([], 0)):
            self.assertEqual(read_public_captions("abcdefghijk")[0], 404)

    def test_allows_matching_loopback_origins_and_rejects_cross_origin(self):
        with ThreadingHTTPServer((HOST, 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            port = server.server_port

            def status(host, origin):
                connection = HTTPConnection(HOST, port, timeout=3)
                try:
                    connection.request("POST", "/api/captions", '{"videoId":"abcdefghijk"}', {
                        "Host": host, "Origin": origin, "Content-Type": "application/json",
                    })
                    with connection.getresponse() as response:
                        return response.status
                finally:
                    connection.close()

            try:
                with patch("server.read_public_captions", return_value=(200, {"captions": "WEBVTT"})) as lookup:
                    for address in (HOST, "localhost"):
                        self.assertEqual(status(f"{address}:{port}", f"http://{address}:{port}"), 200)
                    self.assertEqual(status(f"localhost:{port}", f"http://{HOST}:{port}"), 403)
                    self.assertEqual(status(f"localhost:{port}", "null"), 403)
                    self.assertEqual(status(f"example.test:{port}", f"http://example.test:{port}"), 403)
                    self.assertEqual(lookup.call_count, 2)
            finally:
                server.shutdown()
                thread.join(timeout=3)

    def test_local_upload_reaches_transcriber_and_returns_timed_text(self):
        cues = [{"start": 0.25, "end": 1.5, "text": "A short line."}]
        upload = b"sample media data"
        written_paths = []

        def fake_transcribe(path):
            self.assertEqual(path.read_bytes(), upload)
            written_paths.append(path)
            return cues

        with ThreadingHTTPServer((HOST, 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            port = server.server_port
            connection = HTTPConnection(HOST, port, timeout=3)
            try:
                with patch("server.transcribe_media", side_effect=fake_transcribe):
                    connection.request("POST", "/api/transcribe", upload, {
                        "Origin": f"http://{HOST}:{port}", "Content-Type": "application/octet-stream",
                    })
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(json.load(response), {"cues": cues})
                self.assertEqual(len(written_paths), 1)
                self.assertFalse(written_paths[0].exists())
            finally:
                connection.close()
                server.shutdown()
                thread.join(timeout=3)

    def test_resolves_platform_public_origin_in_priority_order(self):
        with patch.dict("os.environ", {"RENDER_EXTERNAL_URL": "https://app.onrender.com/"}, clear=True):
            self.assertEqual(default_public_origin(), "https://app.onrender.com")
        with patch.dict("os.environ", {"SPACE_HOST": "user-lyrics.hf.space"}, clear=True):
            self.assertEqual(default_public_origin(), "https://user-lyrics.hf.space")
        with patch.dict("os.environ", {"KOYEB_PUBLIC_DOMAIN": "app-user.koyeb.app"}, clear=True):
            self.assertEqual(default_public_origin(), "https://app-user.koyeb.app")
        with patch.dict("os.environ", {
            "LYRICS_PUBLIC_ORIGIN": "https://custom.example.com/",
            "RENDER_EXTERNAL_URL": "https://app.onrender.com/",
        }, clear=True):
            self.assertEqual(default_public_origin(), "https://custom.example.com")

    def test_says_a_word_with_the_local_voice_or_reports_that_it_is_missing(self):
        from voice import VoiceSetupError
        with ThreadingHTTPServer((HOST, 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()

            def get(path):
                connection = HTTPConnection(HOST, server.server_port, timeout=3)
                try:
                    connection.request("GET", path)
                    with connection.getresponse() as response:
                        return response.status, json.load(response)
                finally:
                    connection.close()

            try:
                with patch("server.say", side_effect=lambda text: {"phonemes": text.upper(), "audio": "UklGRg=="}) as say:
                    self.assertEqual(get("/api/say?text=%20through%20%20the%20"),
                                     (200, {"phonemes": "THROUGH THE", "audio": "UklGRg=="}))
                    self.assertEqual(get("/api/say?text=...")[0], 400)
                    self.assertEqual(get("/api/say")[0], 400)
                    self.assertEqual(get("/api/say?text=" + "a" * 81)[0], 400)
                    self.assertEqual(say.call_count, 1)
                    say.side_effect = VoiceSetupError("Install the voice.")
                    self.assertEqual(get("/api/say?text=through"), (503, {"error": "Install the voice."}))
            finally:
                server.shutdown()
                thread.join(timeout=3)

    def test_speech_is_transcribed_in_memory_and_rejects_bad_uploads(self):
        with ThreadingHTTPServer((HOST, 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            port = server.server_port

            def send(body, content_type="application/octet-stream", path="/api/speech", origin=f"http://{HOST}:{port}"):
                connection = HTTPConnection(HOST, port, timeout=3)
                try:
                    connection.request("POST", path, body, {"Origin": origin, "Content-Type": content_type})
                    with connection.getresponse() as response:
                        return response.status, json.load(response)
                finally:
                    connection.close()

            try:
                with patch("server.transcribe_speech", side_effect=lambda source, lyric: {"text": source.read().decode(), "hinted": lyric}) as speech:
                    self.assertEqual(send(b"hold your hand", path="/api/speech?lyric=Hold%20it"),
                                     (200, {"text": "hold your hand", "hinted": "Hold it"}))
                    self.assertEqual(send(b"")[0], 413)
                    self.assertEqual(send(b"voice", content_type="text/plain")[0], 415)
                    self.assertEqual(send(b"voice", origin="http://example.test")[0], 403)
                    with patch("server.MAX_SPEECH_BYTES", 3):
                        self.assertEqual(send(b"voice")[0], 413)
                    self.assertEqual(speech.call_count, 1)
                    speech.side_effect = ValueError("Too short.")
                    self.assertEqual(send(b"voice"), (422, {"error": "Too short."}))
                    with patch("server.SPEECH_WAIT", 0.01), patch("server.SPEECH_SLOTS", BoundedSemaphore(1)) as slots:
                        slots.acquire()
                        self.assertEqual(send(b"voice")[0], 429)
            finally:
                server.shutdown()
                thread.join(timeout=3)

    def test_youtube_link_downloads_only_audio_and_cleans_up_after_transcription(self):
        cues = [{"start": 0.25, "end": 1.5, "text": "A short line."}]
        title = "Example Artist - Example Song (Official Audio)"
        audio_paths = []

        def fake_download(command, *, cwd, **kwargs):
            self.assertEqual(command[-1], "https://www.youtube.com/watch?v=abcdefghijk")
            self.assertEqual(command[command.index("-f") + 1], "bestaudio")
            self.assertIn("--no-cookies-from-browser", command)
            self.assertNotIn("--netrc", command)
            path = Path(cwd, "audio.webm")
            path.write_bytes(b"audio")
            audio_paths.append(path)
            return CompletedProcess(command, 0, stdout=json.dumps(title).encode())

        def fake_transcribe(path):
            self.assertEqual(path, audio_paths[-1])
            self.assertEqual(path.read_bytes(), b"audio")
            return cues

        corrected = [{"start": 0.25, "end": 1.5, "text": "A corrected line."}]
        timings = [[{"start": 0.25, "end": 0.5}, None, None]]

        with TemporaryDirectory() as library, ThreadingHTTPServer((HOST, 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            port = server.server_port
            connection = HTTPConnection(HOST, port, timeout=3)
            try:
                with (
                    patch("lyrics_store.DB_PATH", Path(library) / "lyrics.sqlite3"),
                    patch("server.get_model") as model,
                    patch("server.subprocess.run", side_effect=fake_download) as download,
                    patch("server.transcribe_media", side_effect=fake_transcribe),
                ):
                    headers = {"Origin": f"http://{HOST}:{port}", "Content-Type": "application/json"}
                    connection.request("POST", "/api/transcribe-youtube", '{"videoId":"bad"}', headers)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, 400)
                        response.read()
                    download.assert_not_called()
                    connection.request("POST", "/api/transcribe-youtube", '{"videoId":"abcdefghijk"}', headers)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(json.load(response), {"cues": cues, "title": title})
                    connection.request("POST", "/api/transcribe-youtube", '{"videoId":"abcdefghijk"}', headers)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(json.load(response), {
                            "cues": cues, "title": title, "reviewedLrc": None, "reference": "", "cached": True,
                        })
                    reviewed = "[00:00.250] A corrected line.\n[00:01.500]"
                    reference = "A corrected line."
                    connection.request("POST", "/api/save-lyrics", json.dumps({
                        "videoId": "abcdefghijk", "lrc": reviewed, "reference": reference,
                    }), headers)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(json.load(response), {"saved": True})
                    connection.request("POST", "/api/transcribe-youtube", '{"videoId":"abcdefghijk"}', headers)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(json.load(response), {
                            "cues": cues, "title": title, "reviewedLrc": reviewed, "reference": reference, "cached": True,
                        })
                    download.assert_called_once()
                    model.assert_called_once()
                    with (
                        patch("server.alignment_runtime"),
                        patch("server.align_lyrics", return_value=timings) as align,
                    ):
                        payload = json.dumps({"videoId": "abcdefghijk", "lines": corrected})
                        for _ in range(2):
                            connection.request("POST", "/api/align-lyrics", payload, headers)
                            with connection.getresponse() as response:
                                self.assertEqual(response.status, 200)
                                self.assertEqual(json.load(response)["alignment"],
                                                 {"lines": corrected, "timings": timings})
                        align.assert_called_once_with(audio_paths[-1], corrected)
                        model.assert_called_once()
                    connection.request("POST", "/api/transcribe-youtube", '{"videoId":"abcdefghijk"}', headers)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(json.load(response), {
                            "cues": cues, "title": title, "reviewedLrc": reviewed,
                            "reference": reference, "cached": True,
                            "alignment": {"lines": corrected, "timings": timings},
                        })
                self.assertEqual(len(audio_paths), 2)
                self.assertTrue(all(not path.parent.exists() for path in audio_paths))
            finally:
                connection.close()
                server.shutdown()
                thread.join(timeout=3)

    def test_resolves_platform_public_origin_in_priority_order(self):
        with patch.dict("os.environ", {"RENDER_EXTERNAL_URL": "https://app.onrender.com/"}, clear=True):
            self.assertEqual(default_public_origin(), "https://app.onrender.com")
        with patch.dict("os.environ", {"SPACE_HOST": "user-lyrics.hf.space"}, clear=True):
            self.assertEqual(default_public_origin(), "https://user-lyrics.hf.space")
        with patch.dict("os.environ", {"KOYEB_PUBLIC_DOMAIN": "app-user.koyeb.app"}, clear=True):
            self.assertEqual(default_public_origin(), "https://app-user.koyeb.app")
        with patch.dict("os.environ", {
            "LYRICS_PUBLIC_ORIGIN": "https://custom.example.com/",
            "RENDER_EXTERNAL_URL": "https://app.onrender.com/",
        }, clear=True):
            self.assertEqual(default_public_origin(), "https://custom.example.com")
