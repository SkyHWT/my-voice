"""My Voice adaptation for Parlando, Expressive only, returning offline PCM16 WAV."""
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
import json
import math
import os
from pathlib import Path
import re
from threading import RLock
import unicodedata
import wave

import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "assets"
LOCK = RLock()
VOICE = "EN_F1"


def _check_files():
    entries = (ROOT / "SHA256SUMS").read_text().splitlines()
    for line in entries:
        expected, name = line.split("  ", 1)
        if sha256((ROOT / name).read_bytes()).hexdigest() != expected:
            raise RuntimeError(f"Parlando integrity mismatch: {name}")


_check_files()
from .expression import EMPHASIS, STYLES, contour, word_groups
from .vendor.dizione import VERSION, symbols, tokenize
from .vendor.dizione.engine import Phonemizer
from .vendor.dizione.normalize import Word, cardinal, digits, number_words, ordinal, pairs, year
from .vendor.dizione.sentence import groups, promote
from .vendor.dizione.symbols import VOWEL_SET

CONFIG = json.loads((DATA / "config.json").read_text())
FRONTEND = dict(frontend_version=VERSION, phonemizer="dizione", symbols=list(symbols.SYMBOLS))
if sha256(json.dumps(FRONTEND, sort_keys=True, ensure_ascii=False).encode()).hexdigest() != CONFIG["frontend_fingerprint"]:
    raise RuntimeError("Incompatible Dizione vocabulary or lexical stress convention")
RATE = CONFIG["sample_rate"]
HOP = CONFIG["hop"]

class Speech(bytes):
    """A WAV and its alignment from the same inference. Only the WAV is sent as the body."""
    timing: dict

@dataclass(frozen=True)
class Delivery:
    """Choices on top of a tone. The defaults leave every model input unchanged."""
    speaker: str = VOICE
    speed: float = 1.
    pitch: float = 0.  # semitones

@dataclass(frozen=True)
class AutomaticFocus:
    """Automatic prosody is lighter than a deliberate tap on a word."""
    index: int

@lru_cache(maxsize=1)
def _frontend():
    if os.getenv("DIZIONE_OVERRIDES"):
        raise RuntimeError("DIZIONE_OVERRIDES is unsupported by this pinned build")
    return Phonemizer(DATA / "phonemizer")


@contextmanager
def _utterance_scope():
    # Share the model and the stock lexicon, never a visitor's word cache.
    with LOCK:
        frontend = _frontend()
        phrases = frontend.phrases
        try:
            yield frontend
        finally:
            frontend.phrases = phrases
            frontend._cache.clear()


class UnclearNumber(ValueError):
    """A numeric expression could not be verified before speech."""


_NUMBER = re.compile(
    r"\d{1,2}:\d{2}(?![\d:])|\$\d[\d,]*(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?"
    r"|\d+\.\d+|\d+(?:st|nd|rd|th)\b|\d+", re.I)


def _readings(value):
    if len(value) > 48:
        return set()
    if value.startswith("$"):
        amount = value[1:].rstrip(",")
        if not re.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?", amount):
            return set()
        whole, _, fraction = amount.replace(",", "").partition(".")
        major, minor = int(whole), int(fraction.ljust(2, "0"))
        parts = []
        if major or not minor:
            parts.append(cardinal(major) + (" dollar" if major == 1 else " dollars"))
        if minor:
            parts.append(cardinal(minor) + (" cent" if minor == 1 else " cents"))
        return {" and ".join(parts)}
    if ":" in value:
        h, m = map(int, value.split(":"))
        if h > 23 or m > 59:
            return set()
        hours = {cardinal(h), cardinal(h % 12 or 12)}
        minute = "o'clock" if not m else ("oh " if m < 10 else "") + cardinal(m)
        readings = {f"{hour} {minute}" for hour in hours}
        if not m:
            readings.update(f"{hour} {suffix}" for hour in hours for suffix in ("am", "pm"))
            readings.add("midnight" if not h else cardinal(h) + " hundred")
        return readings
    if value[-1].isalpha():
        n = int(value[:-2])
        suffix = "th" if 11 <= n % 100 <= 13 else {1:"st", 2:"nd", 3:"rd"}.get(n % 10, "th")
        return {ordinal(n)} if value.lower().endswith(suffix) else set()
    plain = value.replace(",", "")
    forms = {number_words(plain)}
    if "." not in plain:
        forms.update((digits(plain), digits(plain, "oh")))
        if not plain.startswith("0"):
            forms.update((year(int(plain)), pairs(int(plain))))
    return forms


def _guard_numbers(text, words):
    # Match each written quantity in order against the actual spoken tokens.
    # Refuse uncertain forms rather than emitting a partial utterance.
    position = 0
    for match in _NUMBER.finditer(text):
        forms = sorted((x.split() for x in _readings(match[0])), key=len, reverse=True)
        found = next((i + len(f) for i in range(position, len(words)) for f in forms
                      if words[i:i + len(f)] == f), None)
        if found is None:
            raise UnclearNumber(f"Please spell out the number at character {match.start() + 1}.")
        position = found


def _prepare(text):
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Please enter an English sentence.")
    if any(unicodedata.category(c) in {"Co", "No", "Nl"} for c in text):
        raise ValueError("Please spell out symbols and fractions.")
    text = unicodedata.normalize("NFKC", text).strip()
    if any((c.isalpha() and "LATIN" not in unicodedata.name(c, "")) or
           (c.isdigit() and not c.isascii()) for c in text):
        raise ValueError("This voice requires English text and ASCII digits.")
    if re.search(r"[<>{}\[\]]", text):
        raise ValueError("Use plain English text without markup.")
    if re.search(r"\d\s*/\s*\d|\d[:.]\d+[:.]\d|(?<![\w.])\.\d|\d[eE][+-]?\d", text):
        raise UnclearNumber("Please spell out ambiguous numbers, dates or fractions.")
    # Never silently interpret clock typos as a ratio, a decimal comma as a
    # list, or a thousands separator as a second, unrelated number.
    for digits in re.findall(r"\d+(?:[:,]\d+)+", text):
        if ":" in digits:
            if not re.fullmatch(r"(?:[01]?\d|2[0-3]):[0-5]\d", digits):
                raise UnclearNumber("Please use a clock time such as 10:08.")
        elif not re.fullmatch(r"\d{1,3}(?:,\d{3})+", digits):
            raise UnclearNumber("Please spell out this amount or use a decimal point.")
    if re.search(r"\b(?:0+|1[3-9]|2[0-3]):\d\d\s*[ap]\.?m\b", text, re.I):
        raise UnclearNumber("Please use a consistent clock format.")
    tokens = _frontend().normalizer.tokens(text)
    words = [t.text for t in tokens if isinstance(t, Word)]
    if not words:
        raise ValueError("No pronounceable words.")
    _guard_numbers(text, words)
    return text, tokens


def normalize(text):
    """Preview expanded words and punctuation. Spell out ambiguous input."""
    with _utterance_scope():
        _, tokens = _prepare(text)
        return " ".join(t.text if isinstance(t, Word) else t.mark for t in tokens)


def _utterances(text, clauses=None):
    # Split only after normalizing. A decimal and a title abbreviation
    # therefore stay intact. All phoneme runs must fit the model's limits.
    buf, count = [], 2
    for kind, value in _frontend().analyse(text) if clauses is None else clauses:
        if kind == "punct":
            buf.append((True, value))
            count += 1
            continue
        for word in groups(value):
            if count + len(word) + 1 > 240 and any(not p for p, _ in buf):
                yield tokenize(buf)
                buf, count = [], 2
            if not word:
                raise ValueError("A word could not be pronounced.")
            buf.append((False, [word]))
            count += len(word) + 1
    if any(not p for p, _ in buf):
        yield tokenize(buf)


@lru_cache(maxsize=1)
def _session():
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    session = ort.InferenceSession(str(DATA / "model.fp16.onnx"), sess_options=opts,
                                   providers=["CPUExecutionProvider"])
    if ([t.name for t in session.get_inputs()] != CONFIG["inputs"] or
            [t.name for t in session.get_outputs()] != CONFIG["outputs"]):
        raise RuntimeError("Parlando graph does not match the metadata")
    return session


_WRITTEN = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*")
_FIGURES = {word for n in range(1, 100) for word in (cardinal(n) + " " + ordinal(n)).split()}
_SCALES = {"hundred", "thousand", "million", "billion"}
_FIGURES |= _SCALES | {"zero", "oh", "midnight", "o'clock"}


def _pieces(value, count):
    """The accepted readings of a written quantity, split over its written parts.
    "$12.50" is written in two parts, "twelve dollars" and "and fifty cents"."""
    # A comma following "$1,200," ends the phrase. Counting it as a third
    # thousands group would put the stress for "1" on "two" instead of "one".
    value = value.rstrip(",")
    whole, dot, _ = value.lstrip("$").partition(".")
    groups = whole.split(",")
    for reading in sorted(_readings(value)):
        words = reading.split()
        if count == 1:
            yield [words]
            continue
        if ":" in value:
            hours = sorted((cardinal(h).split() for h in {int(whole.split(":")[0]), int(whole.split(":")[0]) % 12 or 12}),
                           key=len, reverse=True)
            size = next((len(h) for h in hours if words[:len(h)] == h), len(words))
            yield [words[:size], words[size:]]
            continue
        tail = []
        if dot:
            unit = "point" if value[0] != "$" else "dollar" if "dollar" in words else "dollars"
            size = words.index(unit) + (value[0] == "$") if unit in words else 0
            words, tail = words[:size], [words[size:]]
        parts = []
        for scale in range(len(groups) - 1, 0, -1):
            name = ("", "thousand", "million", "billion")[scale] if scale < 4 else None
            size = words.index(name) + 1 if name in words else 0
            parts.append(words[:size])
            words = words[size:]
        parts += [words, *tail]
        if len(parts) == count:
            yield parts


def _read_in_order(items, words):
    """Where each written item is spoken, or None where two ways are equally good.
    An exact reading is free. Otherwise an item may stand for any words, and
    words such as "percent" may belong to no item."""
    size, best = len(words), [[0] + [10 * p for p in range(1, len(words) + 1)]]
    steps = []
    for options in items:
        moves = []
        for p in range(size):
            exact = {}
            for parts in options:
                reading = [word for part in parts for word in part]
                if reading and words[p:p + len(reading)] == reading:
                    exact.setdefault(p + len(reading), (0, parts))
            for q in range(p + 1, min(size, p + 8) + 1):
                exact.setdefault(q, (100 + q - p, None))
            moves += [(p, q, cost, parts) for q, (cost, parts) in exact.items()]
        steps.append(moves)
        row = [math.inf] * (size + 1)
        for p, q, cost, _ in moves:
            row[q] = min(row[q], best[-1][p] + cost)
        for p in range(size):
            row[p + 1] = min(row[p + 1], row[p] + 10)
        best.append(row)
    rest = [10 * (size - p) for p in range(size + 1)]
    found = [None] * len(items)
    for i in range(len(items) - 1, -1, -1):
        ways = [(p, q, parts) for p, q, cost, parts in steps[i]
                if best[i][p] + cost + rest[q] == best[-1][size] < math.inf]
        if len(ways) == 1:
            found[i] = ways[0]
        row = [math.inf] * (size + 1)
        for p, q, cost, _ in steps[i]:
            row[p] = min(row[p], cost + rest[q])
        for p in range(size - 1, -1, -1):
            row[p] = min(row[p], row[p + 1] + 10)
        rest = row
    return found


def _align(text, tokens):
    """For each written word, the first and last spoken word and the one that
    takes the stress. None if the spoken form is ambiguous or has no such word."""
    written = list(_WRITTEN.finditer(text))
    names = [match[0].lower().replace("’", "'") for match in written]
    spoken = [t.text.lower().replace("’", "'") for t in tokens if isinstance(t, Word)]
    result = [None] * len(written)
    inside = {}
    for match in _NUMBER.finditer(text):
        held = [i for i, word in enumerate(written) if match.start() <= word.start() and word.end() <= match.end()]
        inside.update((i, (match[0], held)) for i in held)
    # Words that occur equally often in both forms are fixed points.
    fixed, used, previous = {}, {}, -1
    for i, name in enumerate(names):
        hits = [j for j, value in enumerate(spoken) if value == name]
        if i in inside or len(hits) != names.count(name):
            continue
        ordinal_ = used.get(name, 0)
        used[name] = ordinal_ + 1
        if hits[ordinal_] > previous:
            fixed[i] = previous = hits[ordinal_]
            result[i] = (previous, previous, previous)

    def settle(first, last, left, right):
        # Written words first..last-1 are spoken somewhere in left..right-1.
        items, owners, i = [], [], first
        while i < last:
            value, held = inside.get(i, (None, [i]))
            items.append(list(_pieces(value, len(held))) if value else [[[names[i]]]])
            owners.append(held)
            i = held[-1] + 1
        for held, way in zip(owners, _read_in_order(items, spoken[left:right]) if left < right else ()):
            if way is None:
                continue
            start, end, parts = way
            start += left
            for i, part in zip(held, parts or [spoken[start:left + end]]):
                places = range(start, start + len(part))
                start += len(part)
                figures = [j for j in places if spoken[j] in _FIGURES]
                if figures:
                    # "Two" tells 200 from 300, "hundred" does not.
                    telling = [j for j in figures if spoken[j] not in _SCALES]
                    result[i] = (figures[0], figures[-1], (telling or figures)[-1])
                elif places and i not in inside:
                    result[i] = (places[0], places[-1], places[-1])

    marks = [(-1, -1), *sorted(fixed.items()), (len(written), len(spoken))]
    for (i, left), (j, right) in zip(marks, marks[1:]):
        if j - i > 1:
            settle(i + 1, j, left + 1, right)
    return result


def _sound_groups(clauses):
    """For each spoken word, the sound group it belongs to and its unit. Pairs
    such as "in the" and hyphenated words are one group."""
    homes, total = [], 0
    for kind, units in clauses:
        if kind == "punct":
            continue
        sizes, owners = [], []
        for unit in units:
            if not (unit.attach and sizes):
                sizes.append(0)
            sizes[-1] += len(unit.phones)
            owners += [(len(sizes) - 1, unit)] * len(unit.word.split(" "))
        kept = [i for i, size in enumerate(sizes) if size]
        homes += [(total + kept.index(i) if i in kept else None, unit) for i, unit in owners]
        total += len(kept)
    return homes, total


def _stand_alone(frontend, text, word):
    """Clauses in which one spoken word can take the stress by itself: "I AM"
    as two words, "twenty-ONE" with the weight on its second half."""
    clauses = frontend.analyse(text)
    homes, _ = _sound_groups(clauses)
    if word >= len(homes):
        return clauses
    joined = homes[word][1].word
    if " " in joined:
        frontend.phrases = {key: value for key, value in frontend.phrases.items() if " ".join(key) != joined}
        clauses = frontend.analyse(text)
        homes, _ = _sound_groups(clauses)
    group, unit = homes[word]
    for home, part in homes:
        if home == group:
            part.attach = False
    if unit.word.endswith("teen"):
        # "FIFteen minutes" is too close to "fifty minutes".
        vowels = [i for i, (phone, _) in enumerate(unit.phones) if phone in VOWEL_SET]
        unit.phones = tuple((phone, int(i == vowels[-1])) for i, (phone, _) in enumerate(unit.phones))
    elif not any(stress == 1 for _, stress in unit.phones):
        unit.phones = tuple(promote(unit.final or unit.phones))
    return clauses


def _automatic(tokens, tone):
    """The spoken word a tone leans on if the user has not chosen one."""
    words = [t.text.lower().replace("’", "'") for t in tokens if isinstance(t, Word)]
    if tone not in ("happy", "playful", "sad"):
        return None
    for i, word in enumerate(words):
        if word in ("so", "all", "really", "quite", "very", "just", "absolutely"):
            return i
    if tone == "sad":
        return None
    # Prefer a content word with some room for a light ending.
    skip = {"the", "and", "for", "are", "you", "can", "did", "was", "that", "this"}
    choices = [i for i, word in enumerate(words) if len(word) > 2 and word not in skip]
    return choices[-2] if len(choices) > 1 else choices[-1] if choices else len(words) - 1


def _timing(places, homes, bounds, stressed, keyword):
    """Measured model spans in ms for each written word, and the stressed one.
    Words joined in one sound group share its span."""
    result = dict(words=[None] * len(places), focus=None)
    for i, place in enumerate(places):
        if place is None or homes[place[0]][0] is None or homes[place[1]][0] is None:
            continue
        left, right = bounds[homes[place[0]][0]][0], bounds[homes[place[1]][0]][1]
        if right <= left:
            continue
        result['words'][i] = [round(left*1000/RATE),round(right*1000/RATE)]
        if stressed is not None and (i == keyword if keyword is not None else place[0] <= stressed <= place[1]):
            result['focus'] = i
    return result


def _render(ph, tone, strength, focus=None, last_chunk=True, delivery=Delivery()):
    n = len(ph.ids)
    if n > CONFIG["max_tokens"] or ph.unknown:
        raise ValueError("Unsupported phonemes or an overlong word.")
    mix, speed, pitch, spread, db = STYLES[tone]
    presets = CONFIG["expressive"]["styles"]
    style = np.zeros((1, 8), dtype=np.float32)
    for key, weight in mix.items():
        style[0] += np.asarray(presets[key], dtype=np.float32) * weight * strength
    pauses = np.full((1, n), -1, np.float32)
    pauses[0, 0] = 8   # 85 ms lead-in, independent of style
    feeds = {
        "tokens": np.asarray([ph.ids], dtype=np.int64),
        "stress": np.asarray([ph.stress], dtype=np.int64),
        "voice": np.asarray([CONFIG["voices"].index(delivery.speaker)], dtype=np.int64),
        "speed": np.asarray([(1 + (speed - 1) * strength) * delivery.speed], dtype=np.float32),
        "pitch_shift": np.asarray([pitch * math.log(2) / 12 * strength + delivery.pitch * math.log(2) / 12],
                                  dtype=np.float32),
        "pitch_range": np.asarray([1 + (spread - 1) * strength], dtype=np.float32),
        "style": style,
        "duration_scale": np.ones((1, n), dtype=np.float32),
        "pauses": pauses,
        "word_offsets": np.zeros((1, n, 2), dtype=np.float32),
        "word_mask": np.zeros((1, n), dtype=np.float32),
        "voice_quality": np.zeros((1, n, 3), dtype=np.float32),
        "glides": np.zeros((1, n, 3), dtype=np.float32),
        "curves": np.zeros((1, n, 16), dtype=np.float32),
    }
    explicit = focus is not None and not isinstance(focus, AutomaticFocus)
    if isinstance(focus, AutomaticFocus):
        # Sad uses the same comparison word on the chart, retaining its
        # original slow, falling delivery unless the user taps a word.
        focus = None if tone == 'sad' else focus.index
    contour(ph, tone, strength, feeds, CONFIG, focus, last_chunk, explicit)
    # Dizione collapses both "..." and the single ellipsis character to this symbol.
    for i, symbol in enumerate(ph.symbols):
        if symbol == "…":
            pauses[0, i] = round(.53 * RATE / HOP)
    audio, durations = _session().run(None, feeds)
    frames = int(durations.sum())
    if not 0 < frames < CONFIG["max_frames"] or audio.shape != (1, frames * HOP):
        raise ValueError("Speech is too long. Split at a sentence boundary.")
    if not np.isfinite(audio).all() or np.max(np.abs(audio)) < .001:
        raise RuntimeError("Invalid waveform")
    samples = audio[0] * (10 ** ((-7 + db * strength) / 20))
    edges = np.concatenate(([0], np.cumsum(durations, dtype=np.int64))) * HOP
    bounds = [(int(edges[word[0]]),int(edges[word[-1]+1])) for word in word_groups(ph)]
    for i, symbol in enumerate(ph.symbols):
        if symbol == "…":
            # The vocoder can breathe through a long pause. Silence its centre
            # with a short fade on either side, preserving every model frame.
            a,b = int(edges[i]),int(edges[i+1])
            fade_len = min(RATE//125, (b-a)//2)
            if fade_len:
                samples[a:a+fade_len] *= np.linspace(1,0,fade_len)
                samples[a+fade_len:b-fade_len] = 0
                samples[b-fade_len:b] *= np.linspace(0,1,fade_len)
    if explicit:
        # Short unstressed words can begin several dB below their neighbours.
        # Keep the adjustment local and bound its gain before soft limiting.
        left,right = bounds[focus]
        def level(span):
            a,b = span
            return 10*math.log10(float(np.mean(samples[a:b]**2)) + 1e-10) if b>a else -100
        others = [level(bounds[j]) for j in range(max(0, focus-3), min(focus+4, len(bounds))) if j!=focus]
        local_db = level(bounds[focus])
        boost = max(4.,min(9.,max(others,default=local_db)+3.5-local_db))
        boost = min(boost,max(1.,-12.-local_db))
        gain = 10 ** (boost * max(strength, EMPHASIS) / .75 / 20)
        envelope = np.full(right-left, gain, dtype=np.float32)
        ramp = min(RATE//100, (right-left)//2)
        if ramp:
            envelope[:ramp] = np.linspace(1,gain,ramp)
            envelope[-ramp:] = envelope[:ramp][::-1]
        samples[left:right] *= envelope
    # Smooth overload protection and short fades at utterance boundaries.
    mask = np.abs(samples) > .8
    samples[mask] = np.sign(samples[mask]) * (.8 + .19 * np.tanh((np.abs(samples[mask]) - .8) / .19))
    fade = np.linspace(0, 1, min(RATE // 200, len(samples) // 2))
    samples[:len(fade)] *= fade
    samples[-len(fade):] *= fade[::-1]
    return np.rint(samples * 32767).astype("<i2").tobytes(), bounds


def synth(text: str, tone: str, intensity: float, *, keyword=None, delivery=Delivery()) -> bytes:
    """Synthesize a complete utterance, intensity 0–100, mono PCM16 at 24 kHz.
    keyword is the index of a written word to stress."""
    if tone not in STYLES:
        raise ValueError("Unknown tone")
    strength = float(intensity) / 100
    if not 0 <= strength <= 1:
        raise ValueError("Intensity must be between 0 and 100.")
    with _utterance_scope() as frontend:
        written = text
        text, tokens = _prepare(text)
        places = _align(written, tokens)
        if keyword is None:
            stressed = _automatic(tokens, tone)
        else:
            stressed = places[keyword] and places[keyword][2]
        clauses = (frontend.analyse(text) if keyword is None or stressed is None
                   else _stand_alone(frontend, text, stressed))
        homes, total = _sound_groups(clauses)
        utterances = list(_utterances(text, clauses))
        if not utterances:
            raise ValueError("No pronounceable words.")
        result = BytesIO()
        with wave.open(result, "wb") as stream:
            stream.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            counts = [len(word_groups(ph)) for ph in utterances]
            if total != sum(counts) or len(homes) != sum(isinstance(t, Word) for t in tokens):
                # Without a certain position, stress and time nothing.
                places, stressed = [None] * len(places), None
            focus = None if stressed is None else homes[stressed][0]
            bounds = []
            start = 0
            for n, (ph, size) in enumerate(zip(utterances, counts)):
                local = focus - start if focus is not None and start <= focus < start + size else None
                if local is not None and keyword is None:
                    local = AutomaticFocus(local)
                pcm,spans = _render(ph, tone, strength, local, n == len(utterances) - 1, delivery)
                offset = stream.tell()
                bounds.extend((offset+a,offset+b) for a,b in spans)
                stream.writeframesraw(pcm)
                start += size
        speech = Speech(result.getvalue())
        speech.timing = _timing(places, homes, bounds, stressed, keyword)
        return speech
