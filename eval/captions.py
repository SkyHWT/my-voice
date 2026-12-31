"""Evaluate synthetic English captions on macOS. Run python3 -B eval/captions.py --help."""

import argparse
from http.client import HTTPException
import json
import math
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import time
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener
import wave

import numpy as np


RATE = 16000
SEED = 27
CONDITIONS = ('clean', 'pink 10 dB')
HEADERS = {'Content-Type': 'audio/wav', 'X-My-Voice': '1', 'X-Listen-Consent': 'agreed-v1'}
NOTE = (
    'Synthetic speech from three macOS voices. These results do not measure human speech. '
    f'Each sentence is tested clean and with pink noise at 10 dB SNR (seed {SEED}).'
)
RULES = (
    'WER is total word edits divided by total reference words. Ignore case, remove apostrophes '
    'and split on other punctuation. Expand digits through 999 into English words, read clock '
    'times as hours and minutes, and expand US prices into dollars and cents. Ignore optional '
    '"and" between dollars and cents. Score successful responses only, including empty transcripts '
    'as deletions. Latency covers successful HTTP requests. Cost assumes all attempted audio is billed.'
)


def english_voices():
    listing = subprocess.check_output(['say', '-v', '?'], text=True)
    names = re.findall(r'^(.+?)[ \t]+en_[A-Za-z]+\s+', listing, re.MULTILINE)
    # Prefer conversational voices over novelty voices, even when macOS adds locale suffixes.
    preferred = ['Samantha', 'Daniel', 'Karen', 'Moira', 'Tessa', 'Rishi']
    available = {name.split(' (')[0]: name for name in names}
    voices = [available[name] for name in dict.fromkeys(preferred + list(available)) if name in available]
    if len(voices) < 3:
        raise SystemExit('Three installed English macOS voices are required.')
    return voices[:3]


def synthesize(path, voice, text):
    subprocess.run(['say', '-v', voice, '-o', str(path), '--data-format=LEI16@16000',
                    '--channels=1', text], check=True, timeout=30)
    with wave.open(str(path), 'rb') as source:
        if source.getparams()[:3] != (1, 2, RATE):
            raise SystemExit(f'Unexpected audio format from {voice}.')
        samples = np.frombuffer(source.readframes(source.getnframes()), dtype='<i2').astype(float)
    if not .2 * RATE <= len(samples) <= 15 * RATE or not samples.any():
        raise SystemExit(f'{voice} returned empty, silent or out-of-range audio for "{text}"')
    return samples


def paired_audio(samples, rng):
    # A 1/sqrt(f) amplitude filter gives pink noise with 1/f power. Discard DC.
    spectrum = np.fft.rfft(rng.standard_normal(len(samples)))
    spectrum[0] = 0
    spectrum[1:] /= np.sqrt(np.arange(1, len(spectrum)))
    noise = np.fft.irfft(spectrum, n=len(samples))
    noise *= np.sqrt(np.mean(samples**2) / (10 * np.mean(noise**2)))  # 10 dB SNR
    mixed = samples + noise
    # Apply identical gain to both versions so neither clips.
    gain = 32767 / max(32767, np.max(np.abs(samples)), np.max(np.abs(mixed)))
    return [np.rint(signal * gain).astype('<i2') for signal in (samples, mixed)]


def prepare(folder, items, voices):
    rng = np.random.default_rng(SEED)
    for index, item in enumerate(items):
        voice = voices[index % len(voices)]
        samples = synthesize(folder / 'source.wav', voice, item['text'])
        for condition, pcm in zip(CONDITIONS, paired_audio(samples, rng)):
            path = folder / f'{index}-{condition}.wav'
            # say includes extra chunks. Re-encode just the PCM with a standard 44-byte header.
            with wave.open(str(path), 'wb') as out:
                out.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
                out.writeframes(pcm.tobytes())
            yield path, dict(item, voice=voice, condition=condition, seconds=len(pcm) / RATE)


SMALL = ('zero one two three four five six seven eight nine ten eleven twelve thirteen '
         'fourteen fifteen sixteen seventeen eighteen nineteen').split()
TENS = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split()


def number(n):
    if n < 20:
        return SMALL[n]
    if n < 100:
        prefix, rest = TENS[n // 10], n % 10
    else:
        prefix, rest = SMALL[n // 100] + ' hundred', n % 100
    return prefix + (' ' + number(rest) if rest else '')


def price_words(match):
    dollars, cents = int(match[1]), int(match[2] or 0)
    words = f'{dollars} dollar' + ('' if dollars == 1 else 's')
    if cents:
        words += f' {cents} cent' + ('' if cents == 1 else 's')
    return words


def normalize(text):
    text = text.casefold().replace("'", '').replace('’', '')
    text = re.sub(r'\$(\d{1,3})(?:\.(\d\d))?\b', price_words, text)
    text = re.sub(r'\b(dollars?) and (?=[\w -]+ cents?\b)', r'\1 ', text)
    text = re.sub(r'\b([ap])\.m\b', r'\1m', text)
    text = re.sub(r'\b(\d\d?):00\b', r'\1 oclock', text)
    text = re.sub(r'\b(\d\d?):0([1-9])\b', r'\1 oh \2', text)
    text = re.sub(r'\b\d{1,3}\b', lambda m: number(int(m[0])), text)
    return re.findall(r'[^\W_]+', text)


def edits(reference, hypothesis):
    previous = list(range(len(hypothesis) + 1))
    for i, word in enumerate(reference, 1):
        row = [i]
        for j, heard in enumerate(hypothesis, 1):
            row.append(min(row[-1] + 1, previous[j] + 1, previous[j - 1] + (word != heard)))
        previous = row
    return previous[-1]


def evaluate(clips, url, fast):
    opener = build_opener(HTTPCookieProcessor())  # Keep the same visitor for the entire run.
    next_start = 0
    for path, row in clips:
        request = Request(url, data=path.read_bytes(), headers=HEADERS)
        if not fast:
            time.sleep(max(0, next_start - time.monotonic()))
        start = time.monotonic()
        next_start = start + 2.1  # At most 29 starts in any 60-second window.
        try:
            with opener.open(request, timeout=20) as response:
                row['status'] = response.status
                raw = response.read()
            row['latency_ms'] = (time.monotonic() - start) * 1000
            result = json.loads(raw)
            if row['status'] != 200 or not isinstance(result, dict) or not isinstance(result.get('text'), str):
                raise ValueError('Invalid caption response')
        except HTTPError as error:
            row.update(status=error.code, error=f'HTTP {error.code}')
            error.close()
        except (OSError, HTTPException, ValueError) as error:
            row['error'] = str(error)
        else:
            reference = normalize(row['text'])
            row.update(transcript=result['text'], model=result.get('model'), confidence=result.get('confidence'),
                       words=len(reference), edits=edits(reference, normalize(result['text'])))
        yield row


def summarize(rows, price):
    kinds = list(dict.fromkeys(row['kind'] for row in rows))
    for kind in kinds + ['all']:
        for condition in (*CONDITIONS, 'all'):
            group = [row for row in rows if kind in ('all', row['kind'])
                     and condition in ('all', row['condition'])]
            scored = [row for row in group if 'error' not in row]
            words = sum(row['words'] for row in scored)
            errors = sum(row['edits'] for row in scored)
            times = [row['latency_ms'] for row in scored]
            median, p95 = np.percentile(times, [50, 95]).tolist() if times else (None, None)
            seconds = sum(row['seconds'] for row in group)
            yield dict(kind=kind, condition=condition, words=words, edits=errors,
                       wer=errors / words if words else None, median_ms=median, p95_ms=p95,
                       requests=len(group), seconds=seconds, estimated_usd=seconds * price / 60,
                       failures=len(group) - len(scored))


def report(summary, price):
    print(f'\n{RULES} Estimated cost uses USD {price:g} per minute.\n')
    print('| Kind | Condition | WER | Median ms | P95 ms | Requests | Audio s | Est. USD | Failures |')
    print('|---|---|---:|---:|---:|---:|---:|---:|---:|')
    for row in summary:
        scores = 'n/a | n/a | n/a' if row['wer'] is None else (
            '{wer:.1%} | {median_ms:.0f} | {p95_ms:.0f}'.format(**row))
        print('| {kind} | {condition} | {scores} | {requests} | {seconds:.2f} | '
              '{estimated_usd:.4f} | {failures} |'.format(scores=scores, **row))


def main():
    parser = argparse.ArgumentParser(description='Post 60 synthetic English WAV clips to My Voice.',
                                     formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    parser.add_argument('--url', default='http://127.0.0.1:8080/api/listen', help='Caption endpoint')
    parser.add_argument('--price', type=float, default=.0077, help='USD per audio minute')
    parser.add_argument('--out', type=Path, default=Path('results.json'), help='JSON output file')
    parser.add_argument('--fast', action='store_true', help='Disable pacing for local test servers')
    args = parser.parse_args()
    if not math.isfinite(args.price) or args.price < 0:
        parser.error('--price must be a finite, nonnegative number')

    items = json.loads(Path(__file__).with_suffix('.json').read_text(encoding='utf-8'))
    voices = english_voices()
    print(NOTE, 'Voices used are ' + ', '.join(voices) + '.', flush=True)
    with TemporaryDirectory() as folder:
        clips = list(prepare(Path(folder), items, voices))
        rows = list(evaluate(clips, args.url, args.fast))
    summary = list(summarize(rows, args.price))
    report(summary, args.price)
    results = dict(note=NOTE, rules=RULES, voices=voices, seed=SEED, price_per_minute=args.price,
                   summary=summary, results=rows)
    args.out.write_text(json.dumps(results, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    return int(any('error' in row for row in rows))


if __name__ == '__main__':
    raise SystemExit(main())
