"""Captions for the other person's spoken English, through one managed Deepgram connector.

Each request carries one finished piece of audio as a WAV file. This is turn-based
transcription, not streaming: the Sprites connector for Deepgram covers prerecorded audio.
Audio is passed on from memory. It is never written to disk, logs or error messages.
"""
from http.client import HTTPConnection, HTTPException
import json
import re
import struct
import threading
import time
from urllib.parse import urlencode

GATEWAY = r'http://sprite\.internal(/v1/gateway/deepgram/[A-Za-z0-9_-]{1,128})'
MODEL = 'nova-3'
# mip_opt_out keeps these recordings out of Deepgram's model improvement program.
QUERY = urlencode(dict(model=MODEL, language='en', smart_format='true', mip_opt_out='true'))
RATE = 16000
SHORTEST, LONGEST = .2, 15        # seconds in one piece
LARGEST = 44 + LONGEST*RATE*2
DAILY = 3600                      # seconds for all visitors in one UTC day
WAIT = 12                         # seconds
CONSENT = 'agreed-v1'

OFF = "Captions aren't available right now. You can still sign, type and speak."
BUSY = 'Captions are busy. Try again in a moment.'
SPENT = "Captions have reached today's limit. You can still sign, type and speak."
SLOW = 'The caption took too long. Try again.'


class Error(Exception):
    def __init__(self, code, message, billed=False):
        super().__init__(message)
        self.code, self.message, self.billed = code, message, billed


def wav_seconds(data):
    """Accept exactly what our page makes: mono, 16 kHz, 16 bit, a plain 44-byte header."""
    try:
        riff, size, wave, fmt, length, kind, channels, rate, _, _, bits, tag, count = \
            struct.unpack('<4sI4s4sIHHIIHH4sI', data[:44])
    except struct.error:
        raise Error(400, 'Check the recording and try again.') from None
    if ((riff, wave, fmt, tag) != (b'RIFF', b'WAVE', b'fmt ', b'data') or length != 16 or
            (kind, channels, rate, bits) != (1, 1, RATE, 16) or count != len(data)-44 or size != len(data)-8 or count % 2):
        raise Error(400, 'Check the recording and try again.')
    seconds = count/2/RATE
    if not SHORTEST <= seconds <= LONGEST:
        raise Error(400, 'Check the recording and try again.')
    return seconds


class Gateway:
    """One POST to the Sprites gateway. The gateway adds the credential; this code never sees it."""
    def __init__(self, url, host='sprite.internal', port=80):
        match = re.fullmatch(GATEWAY, url or '')
        if not match:
            raise ValueError('Check the managed Deepgram gateway.')
        self.path, self.host, self.port = match[1]+'/v1/listen?'+QUERY, host, port

    def transcribe(self, audio):
        connection = HTTPConnection(self.host, self.port, timeout=WAIT)
        try:
            connection.request('POST', self.path, audio, {'Content-Type': 'audio/wav', 'Accept': 'application/json'})
            response = connection.getresponse()
            status, raw = response.status, response.read(1 << 20)
        except TimeoutError:
            # The provider may still have done the work, so count it.
            raise Error(504, SLOW, billed=True) from None
        except (OSError, HTTPException):
            raise Error(503, OFF) from None
        finally:
            connection.close()
        if status == 429:
            raise Error(429, BUSY)
        if status != 200:
            raise Error(503, OFF)
        try:
            data = json.loads(raw)
            best = data['results']['channels'][0]['alternatives'][0]
            text, confidence = best['transcript'], best.get('confidence')
            if type(text) is not str:
                raise ValueError
        except (ValueError, KeyError, IndexError, TypeError):
            raise Error(503, OFF, billed=True) from None
        text = ' '.join(''.join(c if c.isprintable() else ' ' for c in text).split())[:2000]
        good = type(confidence) in (int, float) and 0 <= confidence <= 1
        return dict(text=text, confidence=round(confidence, 3) if good else None)


class Listener:
    """A daily limit shared by everyone, and nothing kept but the day, the seconds and the count."""
    def __init__(self, gateway, directory):
        self.gateway, self.file = gateway, directory/'listen.json'
        self.lock, self.slots = threading.Lock(), threading.BoundedSemaphore(8)
        self.day, self.used, self.count = 0, 0, 0
        try:
            day, used, count = json.loads(self.file.read_text())
            if type(day) is int and type(count) is int and 0 <= used <= DAILY*2:
                self.day, self.used, self.count = day, used, count
        except (OSError, ValueError, TypeError):
            pass

    def add(self, seconds, count):
        with self.lock:
            day = int(time.time()//86400)
            if day != self.day:
                self.day, self.used, self.count = day, 0, 0
            if seconds > 0 and self.used+seconds > DAILY:
                raise Error(429, SPENT)
            self.used, self.count = max(0, round(self.used+seconds, 3)), max(0, self.count+count)
            temporary = self.file.with_suffix('.tmp')
            temporary.write_text(json.dumps([self.day, self.used, self.count]))
            temporary.replace(self.file)

    def caption(self, audio):
        seconds = wav_seconds(audio)
        if not self.slots.acquire(timeout=2):
            raise Error(429, BUSY)
        try:
            self.add(seconds, 1)
            try:
                result = self.gateway.transcribe(audio)
            except Error as error:
                if not error.billed:
                    self.add(-seconds, -1)
                raise
        finally:
            self.slots.release()
        return dict(result, seconds=round(seconds, 2), model=MODEL)
