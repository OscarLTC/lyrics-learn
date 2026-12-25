"""Persist original transcription cues and reviewed LRC independently."""

import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path


DB_PATH = Path(__file__).resolve().parent / "data" / "lyrics.sqlite3"


@contextmanager
def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    try:
        with connection:
            connection.execute("""
                CREATE TABLE IF NOT EXISTS youtube_lyrics (
                    video_id TEXT PRIMARY KEY,
                    raw_cues TEXT NOT NULL,
                    reviewed_lrc TEXT,
                    reference_text TEXT NOT NULL DEFAULT ''
                )
            """)
            yield connection
    finally:
        connection.close()


def find_lyrics(video_id):
    with connect() as connection:
        row = connection.execute(
            "SELECT raw_cues, reviewed_lrc, reference_text FROM youtube_lyrics WHERE video_id = ?",
            (video_id,),
        ).fetchone()
    if row:
        raw = json.loads(row[0])
        if isinstance(raw, dict):
            return {**raw, "reviewedLrc": row[1], "reference": row[2], "cached": True}
        return {"cues": raw, "reviewedLrc": row[1], "reference": row[2], "cached": True}
    return None


def store_draft(video_id, cues, title=""):
    raw = {"cues": cues, "title": title} if title else cues
    with connect() as connection:
        connection.execute(
            "INSERT OR IGNORE INTO youtube_lyrics (video_id, raw_cues) VALUES (?, ?)",
            (video_id, json.dumps(raw, ensure_ascii=False)),
        )


def store_alignment(video_id, alignment):
    with connect() as connection:
        # Take the write lock before reading so a concurrent job cannot be overwritten.
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT raw_cues FROM youtube_lyrics WHERE video_id = ?", (video_id,)).fetchone()
        raw = json.loads(row[0])
        if isinstance(raw, list):
            raw = {"cues": raw}
        raw["alignment"] = alignment
        connection.execute("UPDATE youtube_lyrics SET raw_cues = ? WHERE video_id = ?",
                           (json.dumps(raw, ensure_ascii=False), video_id))


def store_review(video_id, lrc, reference):
    with connect() as connection:
        result = connection.execute(
            "UPDATE youtube_lyrics SET reviewed_lrc = ?, reference_text = ? WHERE video_id = ?",
            (lrc, reference, video_id),
        )
        return result.rowcount == 1

def store_automatic(video_id, result):
    """Cache the automatic suggestion independently of the editable human review."""
    with connect() as connection:
        # Take the write lock before reading so a concurrent job cannot be overwritten.
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT raw_cues FROM youtube_lyrics WHERE video_id = ?", (video_id,)).fetchone()
        raw = json.loads(row[0])
        if isinstance(raw, list):
            raw = {"cues": raw}
        raw["automatic"] = result
        connection.execute("UPDATE youtube_lyrics SET raw_cues = ? WHERE video_id = ?",
                           (json.dumps(raw, ensure_ascii=False), video_id))
