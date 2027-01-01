"""Local, read-only preflight for a clean submission tree. No packaging or network.

Run python3 -B check_release.py before creating a repository. Put extra private
names and handles in MV_PRIVATE_TERMS, one per line, outside this directory.
Only allowlisted paths and generic finding types appear in the output.
"""
from hashlib import sha256
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
MAX_SIZE = 50_000_000

SOURCE = set("""
Start-MediaMTX.cmd Start-Wireless.cmd WIRELESS.md wireless.py public/wireless.mjs tests/test_wireless.py tests/wireless.test.mjs experimental-fly.toml experimental-mediamtx.template.yml
public/preload.mjs tests/preload.test.mjs
public/camera-source.mjs tests/camera-source.test.mjs Start-GoPro.cmd
public/reading.mjs public/vision/smile-strength.mjs public/preferences.mjs
tests/browser_strength.py tests/browser_preferences.py tests/test_preferences.py tests/preferences.test.mjs
tests/resting.test.mjs tests/smile-strength.test.mjs tests/gesture-stress.mjs tests/gesture-stress.test.mjs
listen.py public/conversation.mjs public/talks.mjs public/conversation.css public/listening.mjs public/listen-worklet.js
tests/test_listen.py tests/listening.test.mjs tests/browser_conversation.py
eval/captions.py eval/captions.json CONVERSATION.md HANDOFF.md
helper.py public/helper.mjs public/helper.css AGENT.md tests/test_helper.py tests/browser_helper.py
iris.py iris_live.py public/iris.mjs public/iris-live.mjs public/iris-word.mjs public/iris.css SPRITE.md
tests/virtual-camera.mjs tests/iris.test.mjs tests/iris-word.test.mjs tests/browser_word.py tests/test_iris.py tests/fake_iris.py tests/test_live.py tests/live_deadlines.py tests/browser_live.py tests/browser_upload.py tests/peer.mjs tests/face_width.py
public/credits.md README.md agent.py check_release.py memory.py requirements.txt suggest.py voice.py
voice_assets/__init__.py voice_assets/engine.py voice_assets/expression.py voice_assets/NOTICE.md
public/index.html public/style.css public/app.mjs public/compose.mjs public/guide.mjs
public/icons.mjs public/camera.mjs public/graphics.mjs public/resting.mjs public/phrases.mjs public/recognition.mjs
public/replay.mjs public/speech.mjs public/vision/expression.mjs public/prosody.mjs
public/lines.mjs tests/lines.test.mjs tests/lines.json tests/browser_lines.py
public/chinese.mjs tests/chinese.test.mjs tests/zh-lines.test.mjs tests/browser_chinese.py
public/toast.mjs public/toast.css public/speech-draft.mjs public/speech-hands.mjs
public/speech-deck.mjs public/voice-quota.mjs tests/browser_speech.py
tests/speech-draft.test.mjs tests/speech-hands.test.mjs tests/speech-deck.test.mjs
tests/prosody.test.mjs
tests/bench.py tests/browser.py tests/camera.test.mjs tests/graphics.test.mjs tests/compose.test.mjs
tests/mock-camera.mjs tests/recognition.test.mjs tests/speech.test.mjs
tests/test_agent.py tests/test_release.py tests/test_suggest.py tests/test_voice.py
""".split())
OPTIONAL = {'RESULTS.md', 'LICENSE', '.gitignore'}

# Asset changes must be reviewed, including changes to licenses and notices.
PINNED = {
    'public/repair/1.pcm': '101592b395554a629a4d481f725e872a06357452427639e661ac5165d3ae8e40',
    'public/repair/2.pcm': '5f369d6c16ac9c74b926dc2cf761da9182e5c1f232eeb8bbc2857c826db99551',
    'public/repair/3.pcm': 'd42fdc94357ac7817249c102cc5b18114bb884bcb57e1b596c35b8a49c31a7ea',
    'public/pharmacy/1.pcm': 'daf124b3da2d4a400d2b5a15356cbeed705c233c4916b18eb6ff126f43d329b0',
    'public/pharmacy/2.pcm': '689267278220b5be3d7f4538ea31bda19ff106463fa2d4d6016b6b35c4736f26',
    'public/pharmacy/3.pcm': '639c9eb9d02ab641bac090413e94cbb6b95af495e671421e6c597625e60b84aa',
    'public/clinic/1.pcm': 'fde313e2bc8bd2dddd8163e6f7724dac706af4c60d9c475de7bfb25d557f2fe6',
    'public/clinic/2.pcm': '1dde20b9f72bfd44fea2e06eddfabd9bb9b8ed39b0ce3e78e3214ba2dbff45a8',
    'public/clinic/3.pcm': 'a056913ccb915e9396d3a605c7db57cc745043898062bbea7919f242a2b8e410',
    'docs/three-tones.png': '56a03c97d9835d06de6459af0f001e0aa842c73228520d268d1e1080465e916b',
    'public/asl/signs.json': 'e21e48cdc78f691f0554973c212a0bfa8bc974094f3d3c13f2682dea93dcbcf1',
    'public/art/dm-sans/LICENSE.txt': '2af94f4fb533be8fa23282eb33e08ca311ddf47c2f32777e2040b282deeec65c',
    'public/art/dm-sans/dm-sans.woff2': 'd9c47d4d3a742912d96a286753e8149c1cb6a1bee6a3abb78d8919c47f22e31b',
    'public/art/voice.svg': 'e52e85c81b43f5971dc0656575ca473d6ea4552344309861291afcc81d80f231',
    'public/art/wave-hand.jpg': '1704b0f1f88b4eae941843b2844915d8281c359c9ce6043b3f02bcf5a2d0b3bb',
    'public/asl/NOTICE.txt': 'e507bce4e1e1b29d3c5331a1fe47e251f78d852ab63fef4257615bd95a490589',
    'public/asl/vendor/gesturesign/LICENSE': '25c4e0ffa628fd593cd08cdc4bbe07183b1a766a9e07bd5a1ab642d37b545c06',
    'public/asl/vendor/gesturesign/assemble.js': '78624fab44ced62695066c2882edbe1ca47e98e3ad2e5ed9db2fb133b921bade',
    'public/asl/vendor/gesturesign/clips.js': '50750f5c33c07b245f63aa23e0ce634635e0705918a1fd6dad0935196e528373',
    'public/asl/vendor/gesturesign/clips.json': 'e3ff24f17258a0de6dfb0d13a07483b04025a3c919a73f2199f0dd633de045a3',
    'public/asl/vendor/gesturesign/decision.js': '88fdb881b85445bfb70ed552e88e898ff1ac0addbaeecd432527c53af918fa12',
    'public/asl/vendor/gesturesign/features.js': '609611a96b18525e2df384b7b1051d327145dafb35f40bc761356d1aa06761c9',
    'public/asl/vendor/gesturesign/landmarks.js': '43f1bd8348949a0f1797f5934dca035eec588384d1ad658bab1061c1297b8e00',
    'public/asl/vendor/gesturesign/model-meta.json': '1a3f2378c270838f0f315f3151aadd669edf2336a515b8d57be96ce29b8d914d',
    'public/asl/vendor/gesturesign/model.onnx': '2fc9038cc409a5117a3eb2bb350b005663957a03e19f24c24b1f209c703c753d',
    'public/asl/vendor/ort/LICENSE': '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c',
    'public/asl/vendor/ort/ThirdPartyNotices.txt': '143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3',
    'public/asl/vendor/ort/ort-wasm-simd-threaded.mjs': '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
    'public/asl/vendor/ort/ort-wasm-simd-threaded.wasm': '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
    'public/asl/vendor/ort/ort.wasm.min.mjs': 'c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234',
    'public/asl/words.json': 'f14315202426d92c9f0d32f58912ae4220bd3f6576469c8673f2d4677755b980',
    'public/vision/LICENSE': '8707eef0533987efc5b155d64761eeb6e20793f50b9bd1a68dad1cf4719d0ed8',
    'public/vision/NOTICE.txt': '081098324001e4daa00858428ac296bc542f1e75b6b4107436179a6b3bbfa91c',
    'public/vision/holistic_landmarker.task': 'e2dab61191e2dcd0a15f943d8e3ed1dce13c82dfa597b9dd39f562975a50c3f8',
    'public/vision/vision_bundle.mjs': '40f4123dfcd75cfa58add046919cc6f52fde66f009ff582997c09ba54c6ba27c',
    'public/vision/wasm/vision_wasm_internal.js': '4a97e2520ba506c680ecd6ba6acfb146888afa0e2746d57f205352bc6ebb82eb',
    'public/vision/wasm/vision_wasm_internal.wasm': 'f00ec4731faa23b3e714d00e88d4d10e2df5c0a427d3a2b4ae6e3526fdd14ef7',
    'public/vision/wasm/vision_wasm_nosimd_internal.js': '927def7b465c51b86e4b3060f93646aca4e27121f4b8fc0483786e407ea9cf1f',
    'public/vision/wasm/vision_wasm_nosimd_internal.wasm': '3821ea9b1f7fb8c549ef2a064ef5c85750bf375c545a49fd6eea0df44a95f1f4',
    'voice_assets/SHA256SUMS': '3d78db8c67885262b0a62152eb2255109a01e3b8fd60a43142f11e8160f441cd',
    'voice_assets/assets/config.json': 'e4b186d08a0b64821492fe6d2115fce28137283bf3e7516ef83b7d0a08db5ad5',
    'voice_assets/assets/model.fp16.onnx': '9db6437b636c1c693cdf371c95b813f01f5d2d794475e069f67a3536937a0f86',
    'voice_assets/assets/phonemizer/LICENSE.cmudict': 'bd4ce8e44170a5f9f481310ca85c51de3c4f851a65e679b40e603b143bd3542a',
    'voice_assets/assets/phonemizer/LICENSE.homograph-data': 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    'voice_assets/assets/phonemizer/align.json': '864763dbd558a864950266b2c30627f1cad203e75062ee842ee63c653e823b75',
    'voice_assets/assets/phonemizer/g2p.json': 'c518fd839ea0109c0b2b4f778c17506bf0d7653557b8b8c97a4c8dd9883d4432',
    'voice_assets/assets/phonemizer/g2p.npz': 'eb3fd519ff00e72d850928d2fccb968adc36134bca2f3bda09de7e794c2ed01b',
    'voice_assets/assets/phonemizer/homographs.json': '969aee6186208fa600558b30c6e64bff7e02d6a6048e371fd2504ed3468b15b5',
    'voice_assets/assets/phonemizer/lexicon.tsv': 'c712b62efe6ddf89ccfd597cae5c391f93c938dbadc65f8ac397e33a222523a1',
    'voice_assets/vendor/LICENSE': 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    'voice_assets/vendor/dizione/__init__.py': '24217fbe139a40de36a7cbb73dafb771559c87194c9ce9098e8e65b9d7f4a4f3',
    'voice_assets/vendor/dizione/align.py': '9c14ba39de859f8008df6138dbd8cbed50f254043ddadfd4ebfef1dd3ca9b794',
    'voice_assets/vendor/dizione/convert.py': 'a88320f514615ec5e790983ddd800f9de6849af096fa36d0b4c962122d986405',
    'voice_assets/vendor/dizione/data/abbreviations.txt': '89064821a56c06aa38756642b9774b561edc53399b433f2b2dbc07156c6df2f7',
    'voice_assets/vendor/dizione/data/chat.txt': '6b8e80ffca0c15917aff103d5805a0a62b43d7e3fbce5a7c9a4ca0b707eec1ce',
    'voice_assets/vendor/dizione/data/endings.txt': 'ce4ab4798e96b6adec09d3bd5d1d0413976460cb8d02092377d67bd18f34d9c3',
    'voice_assets/vendor/dizione/data/exceptions.txt': '978f6687c0c919b59ef391f29d64d2f82ef43d37150ef4b5a88a6c9394c1fcbd',
    'voice_assets/vendor/dizione/data/function_words.txt': 'd74956771ca5dcd8247b2eb9c2ceadcf525ad3e6df621361071a3e1ee6f9e148',
    'voice_assets/vendor/dizione/data/homograph_fixes.txt': 'fcaa38ab846ed3f9122c90a027b770e59f37d46581295acb2a797f33e7e5e504',
    'voice_assets/vendor/dizione/data/homograph_rules.txt': '7971282ac2f3ed80934881f4c9f9a2348b2f1e7634df6947cb5f1847a87782ec',
    'voice_assets/vendor/dizione/data/letters.txt': '1cb533378c70c437b952b3938df48f5e94e18187bf612f4881b339ccf5b06882',
    'voice_assets/vendor/dizione/data/phrases.txt': '9cd5e6b2ed62cfe838738aae88287a163055ae09493a56568ccdd9daab9183bd',
    'voice_assets/vendor/dizione/data/units.txt': 'b1ebe3d00c9da9579e9d6dcef6cd6a843505c82f1553fa7ec111a740b7a06e5a',
    'voice_assets/vendor/dizione/engine.py': '19934b30b8a2ad4f9d0c74df2fb9b74ff3c295d9e41a8d429ada3d99fd9c2a97',
    'voice_assets/vendor/dizione/g2p.py': '7eae21ddbb9722f45e68f514eeaf6720cec9b7b230b9215b2dd05b84a80ea79a',
    'voice_assets/vendor/dizione/homographs.py': '3d194cedfaab6351e7f70690b22fe46ca30d29edac56ce0c07b0b19cf6eee2b9',
    'voice_assets/vendor/dizione/morphology.py': '20dd237575001b85e9740f16d4acd59dbd77cd28f784bf149a6836fc663a3dfb',
    'voice_assets/vendor/dizione/normalize.py': 'e08cace2700af81ac6b06a5aa7b45b9072cf5b10d2cb4fbd071585e963612a30',
    'voice_assets/vendor/dizione/sentence.py': 'e2f973a67d7d681d6fc88a28d3337687b095da297dbfa2fcd7f0f1c2e131876b',
    'voice_assets/vendor/dizione/symbols.py': 'e66f42fc7f14f7971151abd28b1c1c4c080e2697552a934ee445afd91e8ee879',
    'voice_assets/vendor/dizione/tables.py': '3ea77dd4ce7eb1c11af4ea59befff912c64ab0810c44048acd2f7ac4638ec567',
}
ALLOWED = SOURCE | OPTIONAL | PINNED.keys()
DIRECTORIES = {parent.as_posix() for key in ALLOWED for parent in Path(key).parents}
# ORT redistribution notices contain upstream author contacts. MediaPipe binaries
# contain an upstream build path. Emscripten JS sets up a virtual home directory.
# Permit those two specific findings only on exact, pinned upstream bytes.
CONTACT_NOTICE = 'public/asl/vendor/ort/ThirdPartyNotices.txt'
BUILD_PATHS = {'public/vision/wasm/vision_wasm_' + version + '.' + ext
               for version in ('internal','nosimd_internal') for ext in ('wasm','js')}
BUILD_PATHS.add('public/asl/vendor/ort/ort-wasm-simd-threaded.mjs')

ADDRESS = re.compile(rb'(?i)[a-z0-9_-]+\.(?:sprites\.app|fly\.dev)\b|\bconn_[a-z0-9_-]{10,}')
HOME = re.compile(rb'(?i)[/\\](?:users|home)[/\\][^/\\\s"\'\x00]+|/private/(?:tmp|var/folders)/')
EMAIL = re.compile(rb'(?i)[a-z0-9._%+-]@(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}\b')
SECRET = re.compile(
    rb'(?i)(?:s8k_[a-z0-9_-]{14,}|\b(?:fm[12]_|sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|hf_)[a-z0-9_-]{14,}'
    rb'|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\bbearer\s+[a-z0-9._/-]{16,}'
    rb'|\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|password|sprites?[_-]?token)'
    rb'["\']?\s*[:=]\s*["\'][a-z0-9._+/-]{8,}["\'])')


def inspect(key, data, terms=()):
    """Return categories only. Never echo a line or any part of a private term."""
    issues = []
    pinned = key in PINNED and sha256(data).hexdigest() == PINNED[key]
    if key in PINNED and not pinned:
        issues.append('asset checksum changed')
    lowered = data.lower()
    if key not in PINNED:
        try:
            lowered = data.decode('utf-8').casefold().encode()
        except UnicodeDecodeError:
            issues.append('unexpected binary')
        if b'\0' in data:
            issues.append('NUL byte in source')
    # Case-sensitive fixed substrings are not sufficient for email or host checks.
    if b'@' in data and EMAIL.search(data) and not (pinned and key == CONTACT_NOTICE):
        issues.append('email')
    if any(s in lowered for s in (b'users', b'home', b'private')) and HOME.search(data) and not (pinned and key in BUILD_PATHS):
        issues.append('local path')
    if any(s in lowered for s in (b'.sprites.', b'.fly.', b'conn_')) and ADDRESS.search(data):
        issues.append('private address or connector ID')
    if any(s in lowered for s in (b'fm1_', b'fm2_', b's8k_', b'sk-', b'gh', b'xox', b'akia', b'hf_',
                                  b'begin ', b'bearer', b'key', b'secret', b'token', b'password')) and SECRET.search(data):
        issues.append('possible credential')
    if any(term.strip().casefold().encode() in lowered for term in terms if term.strip()):
        issues.append('private term')
    return issues


def check(root=ROOT, terms=()):
    """Do not follow links, enter unknown directories or read unexpected files."""
    root = Path(root)
    found, errors = set(), []
    def walk(folder):
        parent = folder.relative_to(root).as_posix()
        try:
            entries = sorted(folder.iterdir())
        except OSError:
            errors.append(f'{parent}: cannot inspect directory')
            return
        for path in entries:
            key = path.relative_to(root).as_posix()
            safe = key if key in ALLOWED or key in DIRECTORIES else parent
            try:
                if path.is_symlink():
                    errors.append(f'{safe}: symbolic link')
                elif path.is_dir() and key in DIRECTORIES:
                    walk(path)
                elif key not in ALLOWED or not path.is_file():
                    errors.append(f'{safe}: unexpected entry')
                elif path.stat().st_size >= MAX_SIZE:
                    errors.append(f'{safe}: must be smaller than 50 MB')
                else:
                    found.add(key)
                    errors.extend(f'{safe}: {issue}' for issue in inspect(key,path.read_bytes(),terms))
            except OSError:
                errors.append(f'{safe}: unreadable entry')
    if root.is_symlink() or not root.is_dir():
        return set(), ['A regular project directory is required.']
    walk(root)
    errors.extend(f'{key}: missing' for key in sorted(ALLOWED - OPTIONAL - found))
    return found, errors


def main():
    terms = os.environ.get('MV_PRIVATE_TERMS','').splitlines()
    if not any(word.strip() for word in terms):
        print('Review private names manually or set MV_PRIVATE_TERMS, one name per line.')
    found, errors = check(terms=terms)
    if 'RESULTS.md' not in found:
        print('Pending RESULTS.md. Add it before sharing the submission.')
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        return 1
    print(f'Local checks passed for {len(found)} files. Third-party notices and runtime assets verified.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
