"""Small, in-memory pollable job registry. Workers wait for their own audio slot."""
import secrets
from threading import Lock, Thread
from time import monotonic


# Weighted checkpoints report completed stages, not elapsed time or a predicted ETA.
PROGRESS = {"cache": 0, "queue": 0, "download": 0, "transcribe": 20, "format": 75, "correct": 85}
MAX_RUNNING = 8
MAX_ENTRIES = 32


class Jobs:
    def __init__(self, limit=MAX_RUNNING):
        self.limit = limit
        self.lock = Lock()
        self.entries = {}

    def start(self, video_id, worker):
        with self.lock:
            now = monotonic()
            self.entries = {k: v for k, v in self.entries.items() if v[1]["status"] == "running" or now-v[2] < 900}
            for key, (video, state, _) in self.entries.items():
                if video == video_id and state["status"] == "running":
                    return key
            if sum(state["status"] == "running" for _, state, _ in self.entries.values()) >= self.limit:
                return None
            if len(self.entries) >= MAX_ENTRIES:
                del self.entries[next(k for k, v in self.entries.items() if v[1]["status"] != "running")]
            key = secrets.token_urlsafe(24)
            state = {"status": "running", "stage": "cache", "progress": 0}
            self.entries[key] = (video_id, state, now)
        def stage(name):
            with self.lock:
                state.update(stage=name, progress=PROGRESS[name])
        def run():
            final = {"status": "error", "error": "Audio processing failed. Check the recording and server setup."}
            try:
                result = worker(video_id, stage)
                final = {"status": "done", "progress": 100, "result": result}
            except ValueError as error:
                final = {"status": "error", "error": str(error)}
            except Exception:
                pass
            finally:
                with self.lock:
                    state.update(final)
                    self.entries[key] = (video_id, state, monotonic())
        try:
            Thread(target=run, daemon=True).start()
        except RuntimeError:
            with self.lock:
                del self.entries[key]
            return None
        return key

    def get(self, key):
        with self.lock:
            entry = self.entries.get(key)
            if entry and (entry[1]["status"] == "running" or monotonic()-entry[2] < 900):
                return dict(entry[1])
