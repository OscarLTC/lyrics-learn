"""Small, in-memory pollable job registry. Only one audio operation runs at once."""
import secrets
from threading import Lock, Thread
from time import monotonic


# Weighted checkpoints report completed stages, not elapsed time or a predicted ETA.
PROGRESS = {"cache": 0, "download": 0, "transcribe": 20, "format": 75, "correct": 85}


class Jobs:
    def __init__(self, gate):
        self.gate = gate
        self.lock = Lock()
        self.entries = {}

    def start(self, video_id, worker):
        with self.lock:
            now = monotonic()
            self.entries = {k: v for k, v in self.entries.items() if v[1]["status"] == "running" or now-v[2] < 900}
            for key, (video, state, _) in self.entries.items():
                if video == video_id and state["status"] == "running":
                    return key
            if not self.gate.acquire(blocking=False):
                return None
            if len(self.entries) >= 32:
                del self.entries[next(iter(self.entries))]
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
                    self.gate.release()
        try:
            Thread(target=run, daemon=True).start()
        except RuntimeError:
            with self.lock:
                del self.entries[key]
                self.gate.release()
            return None
        return key

    def get(self, key):
        with self.lock:
            entry = self.entries.get(key)
            if entry and (entry[1]["status"] == "running" or monotonic()-entry[2] < 900):
                return dict(entry[1])
