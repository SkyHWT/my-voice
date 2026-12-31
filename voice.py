"""Three local Parlando speakers, six deliveries. No request text or audio is cached."""
from functools import lru_cache
from pathlib import Path
import re
from threading import Lock
import unicodedata


TONES = ("calm", "happy", "gentle", "playful", "sad", "angry")
MAX_CHARS = 240
INTENSITY = 75
# Each name describes the measured pitch of a bundled speaker, not a person.
SPEAKERS = {"high": "EN_F1", "middle": "EN_F2", "low": "EN_M1"}
# Faster or higher than this, short words such as "didn't" start to blur.
RANGES = {"strength": (0, 100), "speed": (.8, 1.2), "pitch": (-3, 3)}
WORD = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*")
_load_lock = Lock()


@lru_cache(maxsize=1)
def _load():
    # A missing dependency or invalid model must not prevent the web app
    # from starting. On a fresh installation, restart after adding the assets.
    if not Path(__file__).with_name("voice_assets").joinpath("engine.py").is_file():
        return None
    try:
        from voice_assets import engine
        engine._frontend()
        engine._session()
        return engine.synth
    except Exception:
        # Some native runtime loaders include private paths in their errors.
        return None


def _renderer():
    # Ensure exactly one model is constructed even on concurrent first use.
    with _load_lock:
        return _load()


def available() -> bool:
    return _renderer() is not None


def valid_delivery(options: dict) -> bool:
    """Accept only known, optional choices: strength, speed, pitch and voice."""
    for name, value in options.items():
        if name == "voice":
            if type(value) is not str or value not in SPEAKERS:
                return False
        elif name in RANGES:
            low, high = RANGES[name]
            if type(value) is not int and (name == "strength" or type(value) is not float):
                return False
            if not low <= value <= high:
                return False
        else:
            return False
    return True


def _typed(text: str) -> str:
    """Pasted text holds special spaces and marks that nobody sees. Read what people see."""
    text = "".join(" " if unicodedata.category(c) in ("Zs", "Zl", "Zp") else c
                   for c in text if unicodedata.category(c) != "Cf")
    # "24/7" and "50/50" have only one reading. Dates and fractions have several.
    return re.sub(r"(?<![^\s(\"'“‘])(24(?=/7(?!\S*\d))|50(?=[-/]50(?!\S*\d)))[-/]", r"\1 ", text)


def synthesize(text: str, tone: str, keyword: int | None = None, **options) -> bytes:
    """Return PCM16 WAV bytes. The .timing attribute carries word spans in ms
    and the zero-based written word index actually emphasized, if available.
    keyword counts written words, so "8:15" is two and "12th" is one."""
    if type(text) is not str or not 1 <= len(text) <= MAX_CHARS or not text.strip():
        raise ValueError("Use 1 to 240 English characters.")
    text = _typed(text)
    if type(tone) is not str or tone not in TONES:
        raise ValueError("Select a supported tone.")
    if not valid_delivery(options):
        raise ValueError("Choose a voice setting within its range.")
    extra = {}
    if keyword is not None:
        if type(keyword) is not int or not 0 <= keyword < len(WORD.findall(text)):
            raise ValueError("Select one word in the current sentence.")
        extra = dict(keyword=keyword)
    render = _renderer()
    if render is None:
        raise RuntimeError("Expressive speech is unavailable.")
    try:
        strength = options.pop("strength", INTENSITY)
        if options:
            from voice_assets.engine import Delivery
            extra["delivery"] = Delivery(SPEAKERS[options.get("voice", "high")],
                                         options.get("speed", 1), options.get("pitch", 0))
        return render(text, tone, strength, **extra)
    except ValueError:
        raise ValueError("Use plain English and spell out ambiguous numbers.") from None
    except Exception:
        raise RuntimeError("Expressive speech is unavailable.") from None
