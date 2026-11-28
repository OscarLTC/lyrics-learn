"""Match catalog lyrics and project complete lyric lines onto the recording."""
from array import array
from bisect import bisect_right
import json
from http.client import HTTPException
import re
import unicodedata
from difflib import SequenceMatcher
from urllib.parse import urlencode
from urllib.request import Request, urlopen

WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")
DECORATION = re.compile(r"\s*[\[(]\s*(?:official\s+)?(?:music\s+video|video|audio|lyric\s+video|lyrics|visualizer)\s*[\])]", re.I)


def tokens(text):
    return [w.casefold().replace("’", "'") for w in WORD.findall(text)]


def search(artist, track):
    track, artist = track.strip(), artist.strip()
    query = urlencode({"track_name": track, **({"artist_name": artist} if artist else {})})
    req = Request("https://lrclib.net/api/search?" + query, headers={"User-Agent": "LyricsLearn/1.0"})
    with urlopen(req, timeout=8) as response:
        data = response.read(1024 * 1024 + 1)
    if len(data) > 1024 * 1024:
        raise ValueError("Reference response too large.")
    return json.loads(data)


CORRECTION_VERSION = 4
VERSIONS = {"live", "acoustic", "remix", "cover", "karaoke", "instrumental", "sped", "slowed", "demo", "remaster", "remastered"}


def compatible_artist(a, b):
    def main(name):
        name = re.split(r"\b(?:feat(?:uring)?|ft)\b", name, maxsplit=1, flags=re.I)[0]
        name = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
        def normalized(value):
            return " ".join(tokens(value)).removeprefix("the ")
        suffix = re.fullmatch(r"(.*?)\s*\(([^()]*)\)\s*", name)
        if suffix and normalized(suffix[1]) == normalized(suffix[2]):
            name = suffix[1]
        return normalized(name), bool(re.search(r"\([^()]+\)", name))
    (left, annotated_a), (right, annotated_b) = main(a), main(b)
    if annotated_a or annotated_b:
        return bool(left and left == right)
    return bool(left and right and SequenceMatcher(None, left, right).ratio() >= .80)


def ordered_anchors(heard, expected):
    """Recover the longest ordered word match, including repeated chorus occurrences."""
    width = len(expected)+1
    scores = array("H", [0]) * ((len(heard)+1)*width)
    for i, word in enumerate(heard, 1):
        base = i*width
        for j, reference_word in enumerate(expected, 1):
            cell = base+j
            scores[cell] = (scores[cell-width-1]+1 if word == reference_word
                            else max(scores[cell-width], scores[cell-1]))
    i, j = len(heard), len(expected)
    anchors = {}
    while i and j:
        cell = i*width+j
        if heard[i-1] == expected[j-1]:
            anchors[j-1] = i-1
            i, j = i-1, j-1
        elif scores[cell-width] >= scores[cell-1]:
            i -= 1
        else:
            j -= 1
    return anchors


def token_clock(cue):
    """Use aligned Whisper words when available; otherwise subdivide a timed cue."""
    words = tokens(cue["text"])
    start, end = cue["start"], cue["end"]
    clock, labels = [], []
    for word in cue.get("words") or []:
        group = tokens(word["text"])
        a, b = word["start"], word["end"]
        if not start <= a < b <= end or clock and a < clock[-1][1]:
            break
        labels.extend(group)
        clock.extend((a+(b-a)*i/len(group), a+(b-a)*(i+1)/len(group)) for i in range(len(group)))
    else:
        if words == labels:
            return clock
    return [(start+(end-start)*i/len(words), start+(end-start)*(i+1)/len(words)) for i in range(len(words))]


def project_lines(cues, lines, mapping):
    """Interpolate unmatched line starts between recorded words; never borrow catalog timing."""
    clock = [span for cue in cues for span in token_clock(cue)]
    sizes = [len(tokens(line)) for line in lines]
    count = sum(sizes)
    first = min(mapping)
    # A missing intro may begin before the first transcribed word. Its precise onset is unknown.
    intro = max(0, clock[mapping[first]][0] - first*.35) if first else clock[mapping[first]][0]
    anchors = {0: intro, **{i: clock[j][0] for i, j in mapping.items()}, count: clock[-1][1]}
    # When the recording starts immediately, reserve space rather than collapsing intro lines.
    if first and anchors[0] >= anchors[first]:
        for i in list(anchors):
            if 0 < i < count and anchors[i] <= intro:
                del anchors[i]
    indices = sorted(anchors)
    def estimate(i):
        if i in anchors:
            return anchors[i]
        p = bisect_right(indices, i)
        a, b = indices[p-1:p+1]
        return anchors[a] + (anchors[b]-anchors[a])*(i-a)/(b-a)
    rows, offset = [], 0
    for line, size in zip(lines, sizes):
        start, finish = estimate(offset), estimate(offset+size)
        last = mapping.get(offset+size-1)
        if last is not None and clock[last][1] > start:
            finish = min(finish, clock[last][1])
        rows.append({"start": start, "end": finish, "text": line})
        offset += size
    return rows


def lyric_text(record):
    if not isinstance(record, dict):
        return ""
    plain = record.get("plainLyrics")
    if isinstance(plain, str) and plain.strip():
        return plain.strip() if len(plain) <= 20000 else ""
    synced = record.get("syncedLyrics")
    if not isinstance(synced, str) or len(synced) > 40000:
        return ""
    # Extract text only. Catalog timecodes may describe a different recording.
    prefix = re.compile(r"^\s*(?:\[\d+:[0-5]\d(?:[.:]\d{1,3})?\]\s*)+")
    return "\n".join(line[m.end():].strip() for line in synced.splitlines() if (m := prefix.match(line)))


def correct(cues, title, previous=None):
    fallback = {"cues": cues, "title": title, "needsReference": True}
    parts = re.split(r"\s+[-–—]\s+", DECORATION.sub("", title).strip(), maxsplit=1)
    artist, track = parts if len(parts) == 2 else ("", parts[0])
    heard = [word for cue in cues for word in tokens(cue["text"])]
    if not track or not 6 <= len(heard) <= 1200:
        return fallback
    # Older automatic results already selected a catalog record for this recording.
    # Revalidate its full text on the raw transcript, not the old partially corrected cues.
    reuse = (isinstance(previous, dict) and previous.get("title") == title
             and previous.get("needsReference") is False and isinstance(previous.get("reference"), str))
    try:
        if reuse:
            records = [{"artistName": artist, "trackName": track, "plainLyrics": previous["reference"]}]
        else:
            records = search(artist, track)
            if records == [] and artist:
                records = search("", track)
    except (ValueError, OSError, EOFError, HTTPException):
        return fallback
    if not isinstance(records, list):
        return fallback
    # Manual search exposes named records with plain lyrics in catalog order.
    # Prefer exactly those; accept synced-only as an extension when none exist.
    named = [r for r in records if isinstance(r, dict) and isinstance(r.get("trackName"), str)
             and isinstance(r.get("artistName"), str)]
    plain = [r for r in named if isinstance(r.get("plainLyrics"), str) and r["plainLyrics"].strip()]
    for record in plain or named:
        ref = lyric_text(record)
        if not ref or len(ref) > 20000:
            continue
        reference = "\n".join(line for line in ref.splitlines() if not re.fullmatch(r"\s*\[(?:intro|outro|(?:pre-)?chorus|verse|bridge|hook|refrain|instrumental)(?:\s+\d+)?\]\s*", line, re.I))
        expected = tokens(reference)
        if not expected:
            continue
        # Use only the first usable lyric result. A later edition cannot veto or rescue it.
        candidate_artist, candidate_track = record.get("artistName"), record.get("trackName")
        if artist and candidate_artist and (not isinstance(candidate_artist, str)
                                            or not compatible_artist(artist, candidate_artist)):
            return fallback
        if isinstance(candidate_track, str) and (set(tokens(track)) & VERSIONS) != (set(tokens(candidate_track)) & VERSIONS):
            return fallback
        if not 6 <= len(expected) <= 1200:
            return fallback
        anchors = ordered_anchors(heard, expected)
        if len(anchors) < 6 or 2*len(anchors) <= max(len(heard), len(expected)):
            return fallback
        break
    else:
        return fallback
    lines = [line.strip() for line in reference.splitlines() if tokens(line)]
    corrected = project_lines(cues, lines, anchors)
    if any(row["end"] <= row["start"] for row in corrected):
        return fallback
    return {"cues": corrected, "title": title, "reference": reference, "needsReference": False,
            "correctionMode": "full-reference", "timingApproximate": True, "correctionVersion": CORRECTION_VERSION}
