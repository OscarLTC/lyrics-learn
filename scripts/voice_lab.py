"""Compare speech engines for a speaking mode, using the same recordings. Not part of the app.

    .venv/Scripts/python.exe scripts/voice_lab.py            open http://127.0.0.1:8010
    .venv/Scripts/python.exe scripts/voice_lab.py --report   score the saved recordings again

Each line is recorded twice: said well, and with one deliberate mistake. A useful engine accepts the
first and catches the second. Recordings stay in data/voice-lab/, which git ignores.
"""

import argparse
import json
import re
import sys
import time
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models"
TAKES = ROOT / "data" / "voice-lab"
PORT = 8010
MAX_BYTES = 5 * 1024 * 1024
MAX_SECONDS = 20
# A word is flagged when a likely mistake explains the audio better than the right sound by this much
# (log-probability). Adjust it with real recordings, not synthetic voices.
MARGIN = 0.0

# text, target word, deliberate mistake, how to say it, phonemes per word (espeak en-us symbols)
LINES = [
    ("I count to three before I sing", "three", "tree", "di «tri», con T",
     "aɪ|k aʊ n t|t ə|θ ɹ iː|b ᵻ f oːɹ|aɪ|s ɪ ŋ"),
    ("The ship is leaving the harbor tonight", "ship", "sheep", "di «shiip», con I larga",
     "ð ə|ʃ ɪ p|ɪ z|l iː v ɪ ŋ|ð ə|h ɑːɹ b ɚ|t ə n aɪ t"),
    ("I left my heart in the van", "van", "ban", "di «ban», con B",
     "aɪ|l ɛ f t|m aɪ|h ɑːɹ t|ɪ n|ð ə|v æ n"),
    ("It was a bad night for dancing", "bad", "bed", "di «bed», con E",
     "ɪ t|w ʌ z|ɐ|b æ d|n aɪ t|f ɔːɹ|d æ n s ɪ ŋ"),
    ("I think about you every day", "think", "sink", "di «sink», con S",
     "aɪ|θ ɪ ŋ k|ɐ b aʊ t|j uː|ɛ v ɹ i|d eɪ"),
    ("Look into my eyes tonight", "eyes", "ice", "di «ais», con S sorda",
     "l ʊ k|ɪ n t ʊ|m aɪ|aɪ z|t ə n aɪ t"),
    ("Put the cup beside the window", "cup", "cop", "di «cap / cop», con A española",
     "p ʊ t|ð ə|k ʌ p|b ᵻ s aɪ d|ð ə|w ɪ n d oʊ"),
    ("Please share the light with me", "share", "chair", "di «cher», con CH",
     "p l iː z|ʃ ɛɹ|ð ə|l aɪ t|w ɪ ð|m iː"),
    ("Children are playing in the street", "street", "estreet", "di «estrit», con E delante",
     "tʃ ɪ l d ɹ ə n|ɑːɹ|p l eɪ ɪ ŋ|ɪ n|ð ə|s t ɹ iː t"),
    ("I want to hold your hand", "hold", "hole", "di «jol», sin la D final",
     "aɪ|w ɔ n t|t ə|h oʊ l d|j ʊɹ|h æ n d"),
]

# Sounds Spanish speakers often use instead. "" means the sound is dropped.
CONFUSIONS = {
    "θ": ["t", "s", "f", "d"], "ð": ["d", "z"], "v": ["b"], "z": ["s"], "ʃ": ["tʃ", "s"],
    "ɪ": ["iː", "i"], "iː": ["ɪ"], "æ": ["ɛ", "a", "ɑː"], "ʌ": ["ɑː", "a", "ɔ"], "ʊ": ["uː", "u"],
    "h": ["x", ""], "ŋ": ["n"], "ɚ": ["ɛ ɾ"], "ɹ": ["ɾ", "r"],
}


def normalize(text):
    return re.findall(r"[a-z0-9']+", text.lower().replace("’", "'"))


def heard_words(expected, heard):
    """For each expected word, the word heard in its place, or None if nothing was."""
    a, b = normalize(expected), normalize(heard)
    cost = np.zeros((len(a) + 1, len(b) + 1), int)
    cost[:, 0], cost[0] = range(len(a) + 1), range(len(b) + 1)
    for i, x in enumerate(a, 1):
        for j, y in enumerate(b, 1):
            cost[i, j] = min(cost[i - 1, j - 1] + (x != y), cost[i - 1, j] + 1, cost[i, j - 1] + 1)
    result, i, j = [None] * len(a), len(a), len(b)
    while i and j:
        if cost[i, j] == cost[i - 1, j - 1] + (a[i - 1] != b[j - 1]):
            i, j = i - 1, j - 1
            result[i] = b[j]
        elif cost[i, j] == cost[i - 1, j] + 1:
            i -= 1
        else:
            j -= 1
    return result


def by_text(line, heard):
    words = normalize(line[0])
    return {"heard": heard, "words": [
        {"word": word, "ok": word == other, "note": other or "—"}
        for word, other in zip(words, heard_words(line[0], heard))]}


@lru_cache(maxsize=None)
def whisper_model(name):
    from faster_whisper import WhisperModel
    return WhisperModel(str(MODELS / name), device="cpu", compute_type="int8", local_files_only=True)


def whisper(name, audio, line):
    # The lyric is never given as a hint: it would make Whisper "hear" the right words.
    segments, _ = whisper_model(name).transcribe(audio, language="en", beam_size=3,
                                                 condition_on_previous_text=False)
    return by_text(line, " ".join(segment.text.strip() for segment in segments))


@lru_cache(maxsize=1)
def phoneme_model():
    import onnxruntime
    folder = MODELS / "phonemes-en"
    vocab = json.loads((folder / "vocab.json").read_text(encoding="utf-8"))
    session = onnxruntime.InferenceSession(str(folder / "onnx" / "model_int8.onnx"),
                                           providers=["CPUExecutionProvider"])
    return session, vocab, {index: symbol for symbol, index in vocab.items()}


def ctc_scores(logp, sequences, blank):
    """Log-probability of each phoneme sequence given the audio (CTC forward pass, batched)."""
    longest = max(map(len, sequences)) * 2 + 1
    states = np.full((len(sequences), longest), blank)
    skip = np.zeros(states.shape, bool)
    for row, sequence in enumerate(sequences):
        states[row, 1:2 * len(sequence):2] = sequence
        for index in range(1, len(sequence)):
            skip[row, 2 * index + 1] = sequence[index] != sequence[index - 1]
    alpha = np.full(states.shape, -np.inf)
    alpha[:, :2] = logp[0][states[:, :2]]
    for frame in logp[1:]:
        one = np.pad(alpha, ((0, 0), (1, 0)), constant_values=-np.inf)[:, :-1]
        two = np.pad(alpha, ((0, 0), (2, 0)), constant_values=-np.inf)[:, :-2]
        alpha = np.logaddexp(np.logaddexp(alpha, one), np.where(skip, two, -np.inf)) + frame[states]
    rows = np.arange(len(sequences))
    ends = np.array([2 * len(sequence) for sequence in sequences])
    return np.logaddexp(alpha[rows, ends], alpha[rows, ends - 1])


def variants(words):
    """Yield (word index, expected sound, replacement, whole-line phonemes) for each likely mistake."""
    for w, word in enumerate(words):
        def changed(new):
            return [p for other in (*words[:w], new, *words[w + 1:]) for p in other]
        for i, sound in enumerate(word):
            options = list(CONFUSIONS.get(sound, []))
            if i == len(word) - 1 and len(word) > 1 and sound in {"d", "t", "k"}:
                options.append("")
            for option in options:
                yield w, sound, option, changed([*word[:i], *option.split(), *word[i + 1:]])
        if len(word) > 1 and word[0] == "s" and word[1] in {"t", "p", "k", "m", "n", "l"}:
            yield w, "s", "ɛs", changed(["ɛ", *word])


def phonemes(audio, line):
    session, vocab, symbols = phoneme_model()
    values = (audio - audio.mean()) / np.sqrt(audio.var() + 1e-7)
    feed = {"input_values": values[None].astype(np.float32)}
    if any(item.name == "attention_mask" for item in session.get_inputs()):
        feed["attention_mask"] = np.ones((1, len(values)), np.int64)
    logits = session.run(None, feed)[0][0].astype(np.float64)
    logp = logits - np.logaddexp.reduce(logits, axis=1, keepdims=True)
    blank = vocab["<pad>"]
    best = logp.argmax(1)
    heard = " ".join(symbols[p] for k, p in enumerate(best) if p != blank and (k == 0 or p != best[k - 1]))

    words = [word.split() for word in line[4].split("|")]
    options = list(variants(words))
    sequences = [[p for word in words for p in word], *(option[3] for option in options)]
    scores = ctc_scores(logp, [[vocab[p] for p in sequence] for sequence in sequences], blank)
    worst = [(-np.inf, "", "")] * len(words)
    for (w, sound, option, _), score in zip(options, scores[1:]):
        worst[w] = max(worst[w], (float(score - scores[0]), sound, option))
    return {"heard": heard, "words": [
        {"word": word, "ok": bool(margin <= MARGIN),
         "note": f"/{sound}/→/{option or '∅'}/ {margin:+.1f}" if np.isfinite(margin) else ""}
        for word, (margin, sound, option) in zip(normalize(line[0]), worst)]}


ENGINES = {
    "Whisper base.en": lambda audio, line: whisper("base.en", audio, line),
    "Whisper small.en": lambda audio, line: whisper("small.en", audio, line),
    "Fonemas (wav2vec2)": phonemes,
}
_analysis_lock = Lock()  # One at a time, so the timings are comparable.


def analyze(path, line, browser=None):
    from faster_whisper.audio import decode_audio
    audio = decode_audio(str(path), sampling_rate=16000)
    if not 0.3 * 16000 < len(audio) <= MAX_SECONDS * 16000:
        raise ValueError(f"La grabación debe durar entre 0.3 y {MAX_SECONDS} segundos.")
    results = {}
    with _analysis_lock:
        for name, engine in ENGINES.items():
            started = time.perf_counter()
            results[name] = engine(audio, line)
            results[name]["seconds"] = round(time.perf_counter() - started, 2)
    if browser:
        results["Navegador (Google)"] = {**by_text(line, browser), "seconds": None}
    return results


def summarize(rows):
    """rows: (line, take, results). Count accepted good takes and caught mistakes per engine."""
    table = {}
    for line, take, results in rows:
        target = normalize(line[0]).index(line[1])
        for name, result in results.items():
            entry = table.setdefault(name, {"good": [0, 0], "bad": [0, 0], "others": [0, 0], "seconds": []})
            words = result["words"]
            ok = words[target]["ok"]
            entry[take][0] += ok if take == "good" else not ok
            entry[take][1] += 1
            if take == "good":
                entry["others"][0] += sum(word["ok"] for word in words) - ok
                entry["others"][1] += len(words) - 1
            if result["seconds"] is not None:
                entry["seconds"].append(result["seconds"])
    return table


def take_paths(index, take):
    return [TAKES / f"{index:02}-{take}.{kind}" for kind in ("audio", "txt", "json")]


def saved_summary():
    """Summarize the results stored when each take was recorded, without running the models."""
    rows = []
    for index, line in enumerate(LINES):
        for take in ("good", "bad"):
            path = take_paths(index, take)[2]
            if path.is_file():
                rows.append((line, take, json.loads(path.read_text(encoding="utf-8"))))
    return summarize(rows)


def report():
    rows = []
    for index, line in enumerate(LINES):
        for take in ("good", "bad"):
            path, browser, _ = take_paths(index, take)
            if path.is_file():
                text = browser.read_text(encoding="utf-8") if browser.is_file() else None
                rows.append((line, take, analyze(path, line, text)))
                print(f"\n{line[0]}  [{'bien' if take == 'good' else line[1] + ' → ' + line[2]}]")
                for name, result in rows[-1][2].items():
                    flags = ", ".join(f"{w['word']} ({w['note']})" for w in result["words"] if not w["ok"])
                    print(f"  {name:20} {result['seconds'] or 0:5.2f}s  {result['heard']}\n{'':24}marca: {flags or 'nada'}")
    return summarize(rows)


def print_table(table):
    print(f"\n{'Motor':22}{'Acepta bien':>13}{'Caza errores':>14}{'Otras palabras':>16}{'Mediana':>9}")
    for name, entry in table.items():
        good, bad, others = ("/".join(map(str, entry[key])) for key in ("good", "bad", "others"))
        print(f"{name:22}{good:>13}{bad:>14}{others:>16}{np.median(entry['seconds'] or [0]):>8.2f}s")


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body, kind="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", f"{kind}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        return self.headers.get("Host", "") in {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}

    def do_GET(self):
        if not self.local():
            return self.reply(403, {"error": "Solo local."})
        if self.path == "/":
            return self.reply(200, Path(__file__).with_suffix(".html").read_bytes(), "text/html")
        if self.path == "/lines":
            return self.reply(200, [
                {"text": line[0], "target": line[1], "wrong": line[2], "hint": line[3],
                 "done": [take for take in ("good", "bad") if take_paths(index, take)[0].is_file()]}
                for index, line in enumerate(LINES)])
        return self.reply(404, {"error": "No existe."})

    def do_POST(self):
        if not self.local() or self.headers.get("Origin") != f"http://{self.headers.get('Host')}":
            return self.reply(403, {"error": "Solo local."})
        url = urlsplit(self.path)
        try:
            if url.path == "/report":
                return self.reply(200, saved_summary())
            if url.path != "/take":
                return self.reply(404, {"error": "No existe."})
            query = parse_qs(url.query)
            index, take = int(query["line"][0]), query["take"][0]
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 <= index < len(LINES) or take not in {"good", "bad"} or not 0 < size <= MAX_BYTES:
                raise ValueError("Grabación no válida.")
            path, browser_path, results_path = take_paths(index, take)
            TAKES.mkdir(parents=True, exist_ok=True)
            results_path.unlink(missing_ok=True)
            path.write_bytes(self.rfile.read(size))
            browser = query.get("browser", [""])[0][:500]
            browser_path.write_text(browser, encoding="utf-8")
            results = analyze(path, LINES[index], browser)
            results_path.write_text(json.dumps(results), encoding="utf-8")
            return self.reply(200, results)
        except (KeyError, ValueError, OSError) as error:
            return self.reply(400, {"error": str(error) or "Grabación no válida."})

    def log_message(self, *args):
        pass


def main():
    global TAKES
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", action="store_true", help="score saved recordings and exit")
    parser.add_argument("--takes", type=Path, default=TAKES, help="folder with the recordings")
    options = parser.parse_args()
    TAKES = options.takes
    if options.report:
        return print_table(report())
    print("Cargando modelos…", flush=True)
    for name in ("base.en", "small.en"):
        whisper_model(name)
    phoneme_model()
    print(f"Listo: http://127.0.0.1:{PORT}  (Ctrl+C para salir)", flush=True)
    try:
        ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
