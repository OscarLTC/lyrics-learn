"""Serve lyrics practice and bounded audio-processing jobs."""

import json
import os
from urllib.parse import parse_qs, urlsplit
from automatic_reference import CORRECTION_VERSION, correct
from pipeline_jobs import Jobs
import re
import sqlite3
import subprocess
import sys
from contextlib import contextmanager
from io import BytesIO
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore, Lock
from lyrics_store import find_lyrics, store_draft, store_review, store_alignment, store_automatic
from lyric_alignment import AlignmentSetupError, align_lyrics, alignment_runtime
from voice import MAX_SAY_CHARACTERS, VoiceSetupError, say
from transcription import MAX_DURATION, MAX_TRANSCRIPTIONS, TranscriptionSetupError, get_model, transcribe_media, transcribe_speech


ROOT = Path(__file__).resolve().parent
HOST = os.environ.get("LYRICS_HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT") or os.environ.get("LYRICS_PORT") or 8000)


def default_public_origin():
    """Return an explicit or platform-provided public origin without trailing slash."""
    explicit = os.environ.get("LYRICS_PUBLIC_ORIGIN", "").strip()
    if explicit:
        return explicit.rstrip("/")
    render_url = os.environ.get("RENDER_EXTERNAL_URL", "").strip()
    if render_url:
        return render_url.rstrip("/")
    space_host = os.environ.get("SPACE_HOST", "").strip()
    if space_host:
        return f"https://{space_host}".rstrip("/")
    koyeb_domain = os.environ.get("KOYEB_PUBLIC_DOMAIN", "").strip()
    if koyeb_domain:
        return f"https://{koyeb_domain}".rstrip("/")
    return ""


PUBLIC_ORIGIN = default_public_origin()
ASSETS = {
    "/",
    "/index.html",
    "/app.mjs",
    "/game.mjs",
    "/captions.mjs",
    "/reference.mjs",
    "/recorder.mjs",
    "/progress.mjs",
    "/styles.css",
    "/theme.js",
    "/logo.svg",
    "/favicon.svg",
    "/favicon.ico",
    "/favicon-32x32.png",
    "/apple-touch-icon.png",
    "/icon-192.png",
    "/icon-512.png",
    "/site.webmanifest",
}
LOOKUP_LOCK = Lock()
AUDIO_SLOTS = BoundedSemaphore(MAX_TRANSCRIPTIONS)
AUDIO_WAIT = 300
# Short voice clips have their own slots, so they do not wait behind whole songs.
SPEECH_SLOTS = BoundedSemaphore(2)
SPEECH_WAIT = 20
JOBS = Jobs()
MAX_MEDIA_BYTES = 50 * 1024 * 1024
MAX_SPEECH_BYTES = 5 * 1024 * 1024
LRC_PREFIX = re.compile(r"^\s*(?:\[\d+:[0-5]\d(?:[.:]\d{1,3})?\]\s*)+")
YOUTUBE_COMMAND = (
    sys.executable, "-m", "yt_dlp", "--ignore-config",
    "--no-cookies", "--no-cookies-from-browser", "--no-cache-dir",
    "--proxy", "", "--no-playlist", "--no-progress", "--js-runtimes", "node",
)


class YouTubeAudioError(Exception):
    pass


class AudioBusyError(Exception):
    pass


@contextmanager
def audio_slot(on_wait=None, timeout=None):
    """Hold one of the slots shared by all audio work, waiting in line when none is free."""
    if not AUDIO_SLOTS.acquire(blocking=False):
        if on_wait:
            on_wait()
        if not AUDIO_SLOTS.acquire(timeout=timeout):
            raise AudioBusyError("The server is still busy with other recordings. Try again shortly.")
    try:
        yield
    finally:
        AUDIO_SLOTS.release()


def download_youtube_audio(video_id, directory):
    result = subprocess.run(
        [
            *YOUTUBE_COMMAND, "-f", "bestaudio",
            "--match-filter", f"!is_live & duration <= {MAX_DURATION}",
            "--max-filesize", str(MAX_MEDIA_BYTES), "--socket-timeout", "10",
            "--retries", "0", "--no-simulate", "--print", "after_move:%(title)j", "-o", "audio.%(ext)s",
            "--", f"https://www.youtube.com/watch?v={video_id}",
        ],
        cwd=directory, timeout=90, capture_output=True,
    )
    if result.returncode != 0:
        raise YouTubeAudioError("Could not download audio. Check that yt-dlp is up to date and the video is publicly accessible.")
    try:
        title = json.loads((result.stdout or b"").splitlines()[-1])
        title = title[:500] if isinstance(title, str) else ""
    except (IndexError, ValueError):
        title = ""
    for path in Path(directory).glob("audio.*"):
        if path.is_file() and path.suffix not in {".part", ".ytdl"} and 0 < path.stat().st_size <= MAX_MEDIA_BYTES:
            return path, title
    raise YouTubeAudioError("No usable audio was downloaded. Try a public, non-live video up to 10 minutes and 50 MB of audio.")


def read_public_captions(video_id):
    with TemporaryDirectory() as directory:
        result = subprocess.run(
            [
                *YOUTUBE_COMMAND, "--skip-download",
                "--write-subs", "--no-write-auto-subs",
                "--sub-langs", "en,en-US,en-GB,en-orig", "--sub-format", "vtt",
                "--socket-timeout", "8", "--retries", "0", "-o", "captions.%(ext)s",
                "--", f"https://www.youtube.com/watch?v={video_id}",
            ],
            cwd=directory, timeout=35, capture_output=True,
        )
        if result.returncode != 0:
            return 502, {"error": "Could not get public subtitles. Check that yt-dlp is installed and the video is accessible."}
        for language in ("en", "en-orig", "en-US", "en-GB"):
            path = Path(directory) / f"captions.{language}.vtt"
            if path.is_file() and 0 < path.stat().st_size <= 2_000_000:
                return 200, {"captions": path.read_text(encoding="utf-8-sig")}
        return 404, {"error": "No public, creator-provided English subtitles were available. Import VTT, SRT or LRC instead."}


def prepare_song(video_id, stage):
    cached = find_lyrics(video_id)
    if cached and cached.get("reviewedLrc"):
        return {**cached, "needsReference": False}
    if cached and (cached.get("automatic") or {}).get("correctionVersion") == CORRECTION_VERSION:
        return {**cached["automatic"], "cached": True}
    if cached:
        cues, title = cached["cues"], cached.get("title", "")
    else:
        with audio_slot(lambda: stage("queue")), TemporaryDirectory() as directory:
            stage("download")
            try:
                path, title = download_youtube_audio(video_id, directory)
                stage("transcribe")
                cues = transcribe_media(path)
            except (TranscriptionSetupError, YouTubeAudioError) as error:
                raise ValueError(str(error)) from error
            except subprocess.TimeoutExpired as error:
                raise ValueError("The audio download timed out.") from error
    stage("format")
    cues = [{**c, "text": " ".join(c["text"].split())} for c in cues
            if c["text"].strip() and 0 <= c["start"] < c["end"]]
    if not cues:
        raise ValueError("No timed English lyrics were found in this recording.")
    if not cached:
        store_draft(video_id, cues, title)
    stage("correct")
    result = correct(cues, title, (cached or {}).get("automatic"))
    if not result["needsReference"]:
        store_automatic(video_id, result)
    return result


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".svg": "image/svg+xml",
        ".ico": "image/x-icon",
        ".png": "image/png",
        ".webmanifest": "application/manifest+json",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def send_head(self):
        if self.path.partition("?")[0] not in ASSETS:
            self.send_error(404)
            return None
        return super().send_head()

    def reply(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/healthz":
            return self.reply(200, {"status": "ok"})
        # Many music videos refuse to play when the page embedding them has an IP address.
        port = self.server.server_port
        if (self.path.partition("?")[0] in {"/", "/index.html"}
                and self.headers.get("Host") == f"127.0.0.1:{port}"
                and PUBLIC_ORIGIN in {"", f"http://localhost:{port}"}):
            self.send_response(302)
            self.send_header("Location", f"http://localhost:{port}/")
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            return self.end_headers()
        if self.path.partition("?")[0] == "/api/say":
            return self.handle_say(parse_qs(urlsplit(self.path).query).get("text", [""])[0])
        if self.path.startswith("/api/jobs/"):
            state = JOBS.get(self.path.removeprefix("/api/jobs/"))
            return self.reply(200, state) if state else self.reply(404, {"error": "Job not found or expired."})
        return super().do_GET()

    def do_POST(self):
        self.path, _, query = self.path.partition("?")
        if self.path not in {"/api/jobs", "/api/captions", "/api/transcribe", "/api/speech", "/api/transcribe-youtube", "/api/save-lyrics", "/api/align-lyrics"}:
            return self.reply(404, {"error": "Not found."})
        host = self.headers.get("Host", "").lower()
        port = self.server.server_port
        origin = self.headers.get("Origin")
        allowed = (host == urlsplit(PUBLIC_ORIGIN).netloc.lower() and origin == PUBLIC_ORIGIN
                   if PUBLIC_ORIGIN else host in {f"127.0.0.1:{port}", f"localhost:{port}"} and origin == f"http://{host}")
        if not allowed:
            return self.reply(403, {"error": "Use the configured application origin."})
        if self.path == "/api/transcribe":
            return self.handle_transcription()
        if self.path == "/api/speech":
            return self.handle_speech(parse_qs(query).get("lyric", [""])[0][:2000])
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "Send the video ID as JSON."})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = 262144 if self.path in {"/api/save-lyrics", "/api/align-lyrics"} else 256
            if not 0 < length <= limit:
                return self.reply(413, {"error": "The request is empty or too large."})
            payload = json.loads(self.rfile.read(length))
            video_id = payload.get("videoId") if isinstance(payload, dict) else None
            if not isinstance(video_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
                raise ValueError
        except (ValueError, UnicodeError):
            return self.reply(400, {"error": "Invalid YouTube video ID."})
        if self.path == "/api/jobs":
            key = JOBS.start(video_id, prepare_song)
            return self.reply(202, {"jobId": key}) if key else self.reply(429, {"error": "Too many recordings are being prepared. Try again shortly."})
        if self.path == "/api/save-lyrics":
            return self.save_review(video_id, payload)
        if self.path == "/api/transcribe-youtube":
            return self.handle_transcription(video_id)
        if self.path == "/api/align-lyrics":
            return self.handle_alignment(video_id, payload.get("lines"))
        if not LOOKUP_LOCK.acquire(blocking=False):
            return self.reply(429, {"error": "A subtitle lookup is already running. Try again shortly."})
        try:
            status, result = read_public_captions(video_id)
        except subprocess.TimeoutExpired:
            status, result = 504, {"error": "Subtitle lookup timed out. Try again."}
        except (OSError, UnicodeError):
            status, result = 502, {"error": "Could not read the public subtitle track."}
        finally:
            LOOKUP_LOCK.release()
        self.reply(status, result)

    def save_review(self, video_id, payload):
        lrc = payload.get("lrc")
        reference = payload.get("reference", "")
        if (
            not isinstance(lrc, str) or not isinstance(reference, str)
            or not any((prefix := LRC_PREFIX.match(line)) and re.search(r"[^\W_]", line[prefix.end():])
                       for line in lrc.splitlines())
        ):
            return self.reply(400, {"error": "Provide reviewed LRC with timed lyrics and an optional reference."})
        try:
            saved = store_review(video_id, lrc, reference)
        except (sqlite3.Error, OSError, UnicodeError):
            return self.reply(500, {"error": "Could not save to the local lyrics library."})
        if not saved:
            return self.reply(404, {"error": "Transcribe this video before saving its reviewed lyrics."})
        self.reply(200, {"saved": True})

    def handle_alignment(self, video_id, lines):
        if not isinstance(lines, list) or not 0 < len(lines) <= 500:
            return self.reply(400, {"error": "Provide up to 500 timed lyric lines."})
        normalized = []
        for line in lines:
            if not isinstance(line, dict):
                return self.reply(400, {"error": "Invalid timed lyric line."})
            start, end, text = line.get("start"), line.get("end"), line.get("text")
            if (type(start) not in (int, float) or not 0 <= start < MAX_DURATION
                    or (end is not None and (type(end) not in (int, float) or not start < end <= MAX_DURATION))
                    or not isinstance(text, str) or not 0 < len(text.strip()) <= 400):
                return self.reply(400, {"error": "Invalid timed lyric line."})
            normalized.append({"start": start, "end": end, "text": text})
        try:
            cached = find_lyrics(video_id)
            if not cached:
                return self.reply(404, {"error": "Transcribe this video before aligning lyrics."})
            saved = cached.get("alignment")
            if saved and saved["lines"] == normalized:
                return self.reply(200, {"alignment": saved})
            with audio_slot(timeout=AUDIO_WAIT), TemporaryDirectory() as directory:
                alignment_runtime()
                path, _ = download_youtube_audio(video_id, directory)
                timings = align_lyrics(path, normalized)
            if not any(any(row) for row in timings):
                return self.reply(422, {"error": "No lyrics could be aligned. Check the line timings and recording."})
            alignment = {"lines": normalized, "timings": timings}
            store_alignment(video_id, alignment)
            self.reply(200, {"alignment": alignment})
        except AudioBusyError as error:
            self.reply(429, {"error": str(error)})
        except AlignmentSetupError as error:
            self.reply(503, {"error": str(error)})
        except subprocess.TimeoutExpired:
            self.reply(504, {"error": "The audio download timed out."})
        except YouTubeAudioError as error:
            self.reply(502, {"error": str(error)})
        except (sqlite3.Error, OSError):
            self.reply(500, {"error": "Could not read audio or update the local lyrics library."})
        except Exception:
            self.reply(422, {"error": "Could not align the lyrics with this recording."})

    def handle_say(self, text):
        """Say a word or a short phrase with the local English voice."""
        text = " ".join(text.split())
        if not any(character.isalnum() for character in text) or len(text) > MAX_SAY_CHARACTERS:
            return self.reply(400, {"error": "Send a word or a short phrase to say."})
        try:
            return self.reply(200, say(text))
        except VoiceSetupError as error:
            return self.reply(503, {"error": str(error)})
        except Exception:
            return self.reply(500, {"error": "The voice could not say this."})

    def handle_speech(self, lyric):
        """Transcribe a spoken recording in memory. The recording is never written to disk."""
        self.close_connection = True
        if self.headers.get_content_type() != "application/octet-stream":
            return self.reply(415, {"error": "Send an audio recording."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        if not 0 < size <= MAX_SPEECH_BYTES:
            return self.reply(413, {"error": "The recording is empty or too large."})
        recording = self.rfile.read(size)
        if len(recording) < size:
            return self.reply(400, {"error": "The upload was incomplete."})
        if not SPEECH_SLOTS.acquire(timeout=SPEECH_WAIT):
            return self.reply(429, {"error": "Other recordings are being checked. Try again shortly."})
        try:
            result = transcribe_speech(BytesIO(recording), lyric)
        except TranscriptionSetupError as error:
            return self.reply(503, {"error": str(error)})
        except ValueError as error:
            return self.reply(422, {"error": str(error)})
        except Exception:
            return self.reply(422, {"error": "Could not read the recording. Try again."})
        finally:
            SPEECH_SLOTS.release()
        self.reply(200, result)

    def handle_transcription(self, video_id=None):
        self.close_connection = True
        if video_id is None:
            if self.headers.get_content_type() != "application/octet-stream":
                return self.reply(415, {"error": "Send an audio or video file."})
            try:
                size = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                size = 0
            if not 0 < size <= MAX_MEDIA_BYTES:
                return self.reply(413, {"error": "Choose a nonempty media file up to 50 MB."})
        title = ""
        try:
            if video_id is not None:
                try:
                    cached = find_lyrics(video_id)
                except (sqlite3.Error, OSError, ValueError):
                    return self.reply(500, {"error": "Could not read the local lyrics library."})
                if cached:
                    return self.reply(200, cached)
            with audio_slot(timeout=AUDIO_WAIT), TemporaryDirectory() as directory:
                if video_id is not None:
                    get_model()
                    path, title = download_youtube_audio(video_id, directory)
                else:
                    path = Path(directory) / "input"
                    with path.open("wb") as output:
                        remaining = size
                        while remaining:
                            chunk = self.rfile.read(min(remaining, 64 * 1024))
                            if not chunk:
                                return self.reply(400, {"error": "The upload was incomplete."})
                            output.write(chunk)
                            remaining -= len(chunk)
                cues = transcribe_media(path)
            if not cues:
                return self.reply(422, {"error": "No timed English text was found in this clip."})
            if video_id is not None:
                try:
                    store_draft(video_id, cues, title)
                except (sqlite3.Error, OSError):
                    return self.reply(500, {"error": "Could not save the transcription to the local lyrics library."})
        except AudioBusyError as error:
            return self.reply(429, {"error": str(error)})
        except TranscriptionSetupError as error:
            return self.reply(503, {"error": str(error)})
        except subprocess.TimeoutExpired:
            return self.reply(504, {"error": "The audio download timed out. Try a shorter video."})
        except YouTubeAudioError as error:
            return self.reply(502, {"error": str(error)})
        except ValueError as error:
            return self.reply(422, {"error": str(error)})
        except Exception:
            return self.reply(422, {"error": "Could not transcribe the file. Try an MP3 or MP4 with a clear audio track."})
        result = {"cues": cues}
        if title:
            result["title"] = title
        self.reply(200, result)


if __name__ == "__main__":
    print(f"Open http://{'localhost' if HOST == '127.0.0.1' else HOST}:{PORT}")
    with ThreadingHTTPServer((HOST, PORT), Handler) as server:
        server.serve_forever()
