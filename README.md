# My Voice

**Sign it. Type the rest.** The camera reads your signs, one at a time. Type names, numbers and anything it misses. Both go into one message. Check the English, choose how it should sound, then press Speak.

![My Voice after Hear it three ways. The same sentence, Thank you so much, is drawn as three different voice curves for Happy, Playful and Sad.](docs/three-tones.png)

The picture shows one sentence spoken in three tones. The curves are measured from the audio, so you can check the tone without hearing it. The app linked at the top right of the repository page is the version without the agent. This branch runs at its own address, the demo link in our Fly.io Hack-mas entry. Neither needs a sign-in.

My Voice helps you speak an English message in the tone you choose. Start with a sign, mix in a typed sentence and keep signing. You can teach a new gesture or use the keyboard alone. The microphone stays off unless you start a conversation.

**Taking over? Start with the [handoff](HANDOFF.md).**

**New: [your agent](AGENT.md).** Say once what you need to get done. It plans, follows the captions and works out your next line by itself. It asks you when a fact is missing, code checks every line, and only you can make it speak. Try **Plan with my agent → Watch it at a repair shop**.

**[Conversation Mode](CONVERSATION.md).** The hearing partner speaks, and Deepgram Nova-3 turns each spoken turn into a large caption through the Fly.io Sprites connector. You answer by signing or typing and choose the tone of your voice. It appears only when the server has that connector.

**250 ASL signs · teach your own · or type**

By default My Voice reads one sign at a time. Lower your hands between signs. Review every message before speaking. Do not rely on this prototype for emergencies or medical interpretation.

## Try it in one minute

1. Tap **Hear it three ways** below **Speak**. Hear “Thank you so much” in Happy, Playful and Sad tones. Follow the highlighted curve. The pitch rises with the line. Thicker strokes are louder. Breaks indicate pauses or frames without measurable pitch.
2. Choose **Start over → Try a sample** and pick one of seven everyday scenes. You don't need a camera or any ASL. The model reads a real signer's recorded motion in your browser, and the page reveals the reference label afterward. Tap the sentence it offers. Then hear the same words in three feelings that fit the scene, such as calm, sad and angry, pick the one you mean and press **Speak**. **Pharmacy** shows signs and typing together: the sign says which pill, and you type the dose. A new scene replaces the last one unless you changed the words. With captions on, **Clinic** and **Pharmacy** can go on as a short talk with a made-up front desk or pharmacist. Their lines are a computer voice, and real captions show what it said. Tap a word to check its alternatives, type between words or delete one sign. Twenty common signs offer an optional one-tap sentence when used alone.
3. Press **Start signing** on the front page, or **Add a sign** next to your words, on HTTPS or localhost. Type before, between or after signs. Sign once, lower your hands and hold your expression. Wait for **Ready for the next sign** before the next gesture. Choose a match if a sign stays out of the draft. **Done** closes the camera. It also stops after a minute without signing. Up to eight sign blocks and 240 characters fit in a draft.
4. **Teach it your own** works without ASL. Record the same motion three times, name the word or sentence, and press **Save gesture**. Sign again to test it. Six missing words including *help* and *doctor* are offered as starting points.
5. Tap **Make a sentence** to send your draft and context to OpenRouter for suggestions. With just typed text the action is called **More ways to say it**. Review any substitutions. A card changes the words. Its delivery hint is a separate choice. **Undo** restores the original text and sign choices. Without a connector the button is hidden and you edit the draft yourself.
6. **Write your lines first** before a conversation, one per row. Tap a close match above the editor to use it. A short search like *5* can find *5%* or *5 pm*. A full amount must match, including the sign, decimal value, currency and common units. Up to 100 lines stay in this browser until you delete them. If the browser blocks storage or runs out of space, changes stay on this page only. In browsers with Web Locks, tabs take turns updating the list.
7. Choose a tone and tap **See it first** for a silent preview. In **Emphasis**, tap a word to stress it and tap again to reset. Try *so*, or a number such as the 15 in “8:15, not 8:50”. Type … for a longer pause. Word selection refreshes an open preview. **Speak** reuses the same decoded audio for unchanged text, emphasis, tone and voice settings. **Adjust** offers three voices and sliders for strength, speed, pitch and volume. The device voice has no preview and follows speed, pitch and volume only.

After speaking a single-sign message, **Remember** saves your approved phrase and tone as options for the next visit. Correct the same word in three distinct captures to get an optional **Learn** prompt. **My phrases** lets you inspect or delete saved entries.

With expressive speech, a held smile can suggest **softer**, **normal** or **stronger** (50%, 75% or 100%). Tap the hint to see both controls change for this message. **Undo tone** restores the previous setting. Other face cues use normal strength. We calibrated the two cutoffs on 95 smile cues in a replay of 200 static photos. We have no labels for intended strength or live signer validation.

**Emphasis** stays manual. The experimental motion rule flagged 9 of 15 unmodified sign pairs and picked the intended sign in 137 of 270 synthetic variations. We need repeated plain and emphasized versions of each sign from multiple signers.

**Give a speech.** Paste up to 3,000 English characters and choose a tone per line. The draft stays in this browser, or in this tab if storage is blocked. **Get ready** requests silent previews for up to three lines at a time. Tap **Say this line**, Space or → once per line. Use ← to go back and Esc to stop. With **Follow my hands** on, raising a hand starts a line and a clear expression can strengthen it. A hand resting in view does not start one. If a preview could not be prepared, the line is asked for once more when it is due, before the device voice steps in. Tests used simulated landmarks. A physical camera check is still needed.

**Chinese.** Type one or two Chinese characters to find a saved line. A message containing Han characters uses a local Chinese device voice, including for **Hear it three ways**. Six tones adjust speed and pitch. Exclamation marks, ellipses and dashes add pauses. Without a local Chinese voice the text gets larger. Tests simulated voices and checked the controls and timing. Pronunciation and device support still need a listening test.

## What we measured

[GestureSign](https://github.com/shashank11yadav/GestureSign) author Shashank Yadav reports **72.1% top one and 85.3% top three** for the 250 signs on 14,396 clips from three held-out signers. See the [author’s published metrics](https://github.com/shashank11yadav/GestureSign/blob/cfe3345beb7567129409977356aaeabe7931f31a/pipeline/reports/metrics.json). The categories under **All 250 signs** describe how often a particular target was recognized in that test. They do not predict the reliability of a current result. [How we tested it](RESULTS.md) includes earlier experiments. These figures do not establish camera, phrase or conversation accuracy.

## What runs where

```mermaid
flowchart TD
  A[Camera or recorded landmarks] --> B[Browser · MediaPipe and GestureSign]
  B --> C[Check matches and edit words]
  K[Keyboard] --> C
  P[Your lines · this browser only] -->|Closest matches| C
  J[Whole sentence · after consent] -->|Silent clip when you finish| N[Server memory]
  N -->|Managed upload| M[Sign-Speak IRIS]
  M -->|Upload result via server| C
  M -.->|Live result via WebRTC| C
  J -.->|Optional real time · session and SDP| L[Server · private signalling]
  L -.->|Managed session and authenticated offer| M
  J -.->|WebRTC · test pattern, then video while signing| M
  C -->|Request suggestions| D[Sprite · writing agent]
  D -->|Managed connector if enabled| E[OpenRouter]
  E --> D
  D -->|Review draft and optional tone| C
  C --> F[Choose a tone]
  F -->|Preview or speak| G[Sprite · Parlando Expressive]
  G --> H[Browser preview and optional playback]
  H -->|Remember for 24 hours| I[Private visitor memory on Sprite disk]
  B -->|Save gesture for 24 hours| I
  H -->|Keep on this device| K[Browser storage for this visitor]
  B -->|Keep on this device| K
  K --> C
  I -->|Approved wording and tone| C
  Q[Partner speaks · after consent] -->|One spoken turn at a time| R[Sprite · captions]
  R -->|Managed connector if enabled| V[Deepgram Nova-3]
  V --> R
  R -->|Text only| W[Conversation · You and Partner]
  H -->|Your spoken words| W
```

- The browser uses ONNX Runtime Web with one WASM thread. It checks personal gestures and all 250 classes. A hand at rest on the desk, in the lap or folded at the waist does not count as signing, and the model reads the other one. A hand that is still in the picture or relative to the shoulders counts as at rest, so a phone may move. If the picture drifted or was tilted, the shoulders are leveled first. A recording of a second or more is read whole and in its middle, and each counts for half. Probabilities are summed for shh/quiet, wake/awake, nap/sleep and kitty/cat. A first choice below 0.29 stays out of the draft until selected. Scores of at least 0.5 with a lead of at least 0.2 count as confident. Intermediate results get a question mark. Three choices stay visible for the selected block. A known confusion partner or original alias may occupy an additional fourth slot.
- A sign ends when both hands have been down or at rest for 600 ms, when a pose is held for 1.5 seconds, or after four seconds of capture. An arm on its way down is not read as a sign. The model sees at most 90 ms after the last active frame. A gap of at least 300 ms with 200 ms of activity on each side, or a span over 2.2 seconds, prompts review and **Redo**. Typing inside a block makes it ordinary text.
- The camera and recognition files total about 23 MB on first use with gzip and SIMD, down from 44 MB uncompressed. Browser caching reduces repeat transfers. Under 10 processed frames per second the page suggests signing more slowly and, outside Safari, offers **Read faster**. The graphics chip then reads the same pictures next to the usual tracker for a moment. It takes over for this visit only if it sees the same points and is at least 1.3 times as fast. After hands lower, the tracker waits 120 ms before using ordinary facial cues and prioritizes stable cues from that interval over cues during signing.
- Teaching uses three recordings. For each one the model reads the middle of the movement in three sizes, and the average is kept as 128 numbers. The three averages become one prototype. This skips the way the hands come up and go down. Words are scored on the same scale, so a gesture and a word can be compared. A taught gesture is listed from a cosine of 0.4. It comes first from 0.5 if it is at least 0.1 closer than the best word. It counts as confident from 0.65 with a lead of 0.2 over your other gestures. Everything else gets a question mark. Recognition never triggers speech. See [the test](RESULTS.md#teaching-a-new-gesture).
- The Sprite stores approved choices, renders English speech with Parlando Expressive and can use **one managed OpenRouter connector**. The connector sends a short JSON writing request through the Sprites 2 gateway. The browser has no provider token. The models are configured once in [suggest.py](suggest.py): two [free models](https://openrouter.ai/models?q=free), the second used when the first is busy. Their providers may keep the text and train on it. A free account gets 50 requests a day, shared by all visitors. Availability varies. Check the plan and usage policy before enabling any live traffic.
- A model response should contain two or three drafts. Each needs a valid zero-based choice for every sign. The server checks numbers and negations against that reading, validates optional tone and emphasis separately, and treats instruction-like input as quoted data. If two numbers or a *not* seem to have moved to another part of the sentence, the card says so. These checks cannot guarantee meaning. Invalid replies and timeouts leave the original unchanged. The deadline is 12 seconds.
- Voice curves come from decoded PCM, autocorrelation pitch and RMS level. Word times come from model durations in the X-Word-Times response header. The shading identifies the comparison or selected word. A number is matched to the words it is read as, and its last telling word takes the stress, such as *five* in 25. A piece without a word of its own, such as the 000 in 1,000, cannot be stressed, and the page says so. Emphasis adjusts loudness, pitch and timing. The stressed vowel can stretch up to 2.1 times its length in a word with one vowel sound, or 1.4 times with more.
- Your lines are compared in the browser by shared words, word forms and letter groups. No model or network is involved. A match needs less overlap in a long sentence than in a short one, and a word you type next to a signed sentence counts extra. A short search allows related word forms. Longer typed passages between signs must match in order. Review warnings about numbers, negation, switched details and added phrases like “she said” before choosing a line.
- Without the speech model or its runtime the page can use an installed local English device voice. Expressiveness varies by device. If a request fails, **Device voice** provides a fresh tap for browser playback restrictions. With no device voice installed, show the text.
- The voice does not guess. Dates and fractions such as 5/12 have more than one reading, and signs such as > or ½ have none here, so the server answers 422 and the page asks for words instead. 24/7 and 50/50 are read as usual. Special spaces and invisible marks in pasted text are cleaned before reading.

## Run locally

Use Python 3.11–3.14. The requirements file selects NumPy 2.2.6 and ONNX Runtime 1.23.2 below Python 3.14, or NumPy 2.3.4 and ONNX Runtime 1.24.3 on Python 3.14 and above. The web app has no JavaScript build step and all models are bundled. With only the standard library you can try device speech, camera input, samples and memory.

```sh
python3 -B agent.py --port 8080
```

Open [localhost](http://127.0.0.1:8080). A camera requires a secure browser context, usually localhost or HTTPS, camera permission and WebGL. Without WebGL the page says what to turn on. We checked Chrome and Safari's engine on a Mac, but no real phone yet. No sign-in is needed. To install the two pinned speech dependencies in a separate environment, run the following from a clean copy. The install needs a package source. The running application needs no network provider in its default configuration.

```sh
python3 -m venv ../my-voice-env
../my-voice-env/bin/python -m pip install -r requirements.txt
../my-voice-env/bin/python -B agent.py --port 8080
```

### GoPro over local Wi-Fi

Use [the wireless receiver](WIRELESS.md) with FFmpeg on a trusted LAN. A computer receives the video and runs the local browser app. The hosted app keeps its usual camera and sample inputs. Public RTMPS relay support is experimental and has not passed a HERO12 broadcast test.

### Use a GoPro as the camera (Windows)

You can use a GoPro over USB instead of a built-in webcam. It needs the GoPro Webcam utility.

1. Connect the GoPro over USB, keep GoPro Webcam running and close **Show Preview**.
2. Open the hosted app in Chrome or Edge. To run it on your own computer, install Python 3.11+ and start `Start-GoPro.cmd` (localhost port 8765). That version has no hosted connectors.
3. Press **Open camera** and allow the camera. Auto uses the GoPro if exactly one is listed.
4. Cover the lens for a moment to check that you see the GoPro picture.

Open **Camera source · GoPro** to pick a camera yourself. The choice lasts until you leave the page, and switching closes the camera.

- **Several GoPros, or the wrong camera:** pick one from the list.
- **A logo instead of a picture:** check the USB cable and close other camera apps, or pick the built-in camera. The utility can stay in the list after you unplug the GoPro.
- **After unplugging:** press **Open camera** again. In Auto, My Voice returns to your usual camera once the GoPro has left the list. A camera you picked yourself is never replaced.

We tested live USB video with a HERO12 Black in Edge, choosing it by hand. Automatic selection and reconnecting were tested with simulated devices only. There is no Wi-Fi or RTMP support.

## Set up a new Sprite

These are installation instructions for a **new, dedicated Sprites 2** instance. The commands do not create an account, upload the tree, change URL visibility or attach credentials. Use the [Fly quickstart](https://docs.fly.io/sprites/quickstart) and [service registration guide](https://docs.fly.io/sprites/concepts/services). Start inside the new Sprite, in a clean copy of this directory. Keep the environment and private database outside the web root.

```sh
APP="$(pwd)"
ENV="$HOME/my-voice-env"
DATA="$HOME/.local/share/my-voice-hackmas"
python3 -m venv "$ENV"
"$ENV/bin/python" -m pip install -r "$APP/requirements.txt"
"$ENV/bin/python" -B "$APP/agent.py" --host 127.0.0.1 --port 8080 --data-dir "$DATA"
```

Check the private instance first. Stop the foreground process before registering a service. In the [connector settings](https://docs.fly.io/sprites/concepts/connectors), grant **only this Sprite** access to a managed OpenRouter connection and its chat completions POST path. Get the connection ID from the connection details. The gateway supplies the credentials. Confirm the provider-relative route there. The default suffix is `/v1/chat/completions`, which works with Fly's OpenRouter connector. Other base paths can use `--endpoint /chat/completions` or `--endpoint /api/v1/chat/completions`. There is no direct-provider fallback.

After approval, define `OPENROUTER_CONNECTION_ID` in the provisioning shell using the connection ID, never a provider key. Register the service from that shell.

```sh
sprite-env service register http --port 8080 --protocol http -- \
  "$ENV/bin/python" -B "$APP/agent.py" --host 0.0.0.0 --port 8080 \
  --data-dir "$DATA" --openrouter-id "${OPENROUTER_CONNECTION_ID:?Set the connection ID first}"
```

For a local-only preview, omit both `--openrouter-id` and `--iris-gateway`. The writing service health flag reports configuration. The whole-sentence flags also reflect the current visitor’s access. To check the writing connector privately, add a sign, tap **Make a sentence** and look for **OpenRouter**. An unavailable notice means there was no valid provider result. Verify real speech, a new visitor and deletion before any public launch. No live connector or hosted URL is needed for the test suite.

## Optional whole-sentence signing

**One sign at a time** stays on your device. By invitation you can turn on **Double-check signs with IRIS**: a sign the on-device model is unsure of, or one you ask about, is also read by Sign-Speak IRIS. You choose the word, and nothing IRIS says trains the gesture model. For this and for **Whole sentence**, the host needs a Sign-Speak account and a Custom API connector. With a gateway, access is by invitation unless explicitly made public. The default model is `iris.5.view`. See [private configuration](SPRITE.md#who-can-use-it) for the link, routes, limits and the `--iris-gateway`, `--iris-model`, `--iris-live` and `--iris-public` options. Omit the gateway to remove the selector, assets and API routes.

Get written approval from Sign-Speak before making this interface available to the public under [section 3.4](https://www.sign-speak.com/legal/commercial). Do not use transcripts for training or distillation. Do not rely on the results for medical, emergency or police purposes.

1. Read and accept the [End User License Agreement](https://develop.sign-speak.com/eula) and [Privacy Policy](https://develop.sign-speak.com/privacy) on each page visit. Only film people who agreed. Sign-Speak may keep video and use it to improve its AI.
2. The preview shows the whole camera picture and stays on this device. The camera requests 1280 × 720 for sentences and 640 × 480 for individual signs. A lower resolution or portrait orientation also works. **Move a little closer.** appears when the estimated face width falls below 75 pixels in the outgoing picture and clears at 80 pixels. The suggestion never blocks recording.
3. Press **Start signing**. The browser records a silent clip at the original camera size. No microphone track is requested. Lower your hands for 1.5 seconds, press **Done** or reach 20 seconds to stop.
4. The clip then goes through this server to Sign-Speak. That can take about 30 seconds, with a 75-second server deadline. Only the final text enters the draft. No hands detected means no clip upload. Live video starts when you tap **Start signing**. If the clip exceeds 8 MiB, try a shorter sentence. If no words come back, try moving closer. Your existing words stay in place. Canceling stops local work and requests cancellation where possible. Already delivered video cannot be recalled.
5. Check every word, especially names, numbers and negation. A reported confidence below 0.9 triggers a warning. Even a high score can accompany an error. **Check first** flags numbers, negations and possible names in the latest signed sentence. Tap to inspect one. Edit or undo the insertion, choose your tone and press **Speak** yourself. **Try again** can replace the last unedited insertion.

### Real time

Add `--iris-live` to translate while you sign. It is off by default, costs twice as much per second and has only been checked against a simulated provider. After consent the camera preview and connection start together. Sign-Speak and the network relays may see your network address during setup. Until **Start signing**, the outgoing video is a moving test pattern. Wait for **Live ready** after admission and a five-second warmup.

Live framing uses 4:3 in landscape and 3:4 in portrait. Square video stays square. The bright area follows your face until you start, then locks unless camera dimensions change. The browser also records the full picture as a temporary backup and discards it after a successful result. If the connection is not ready, fails, returns no text or has no final result ten seconds after stopping, that backup takes the route above. **Next sentence** reuses a healthy session. Leaving the mode, hiding the tab or closing the page ends it.

## Data and limits

| Action | What leaves the browser | What persists on the app server |
|---|---|---|
| One sign at a time, samples, choosing a tone, typing | No recordings, joint positions or face cues | Nothing |
| Saved lines and settings | Matching stays local. A selected line can be sent for preview, speech, writing help or an explicit save. Volume stays local. | Only explicit saves below. Browser storage may be unavailable or cleared |
| Whole sentence after consent | A silent MP4, or WebM if MP4 is unavailable, goes through the app server to Sign-Speak when you finish | Aggregate daily seconds only. No clip or transcript is saved by this endpoint |
| Double-check signs with IRIS, after consent | A silent clip of a sign the on-device model is unsure of, or one you ask about, goes the same way. Other clips stay in the tab | Aggregate daily seconds only |
| Conversation if enabled, after consent | Each spoken turn, as audio, goes through the app server to Deepgram | Aggregate daily seconds and request count only. No audio or caption |
| Real-time setup if enabled | Network address and connection details, followed by a moving test pattern. No camera images before Start signing | Aggregate daily seconds only |
| Real-time signing if enabled | Silent camera video goes to Sign-Speak while signing. Final text returns to the browser | No video, SDP or transcript stored by the app |
| See it first, refresh emphasis, speak or compare with Parlando | Text, tone, changed settings except volume and optional emphasis. Settings can refresh an open preview | Nothing |
| Request alternatives | Draft text including translations and selected lines, up to four scored choices per sign, optional tone cue and up to three recent spoken messages | Nothing |
| Remember, default | Confirmed phrase, tone and gesture label | Server for 24 hours |
| Save gesture or Learn, default | Confirmed phrase, tone, sign label and one 128-number prototype | Server for 24 hours |
| Keep on this device | Visitor check and the label if removing a previous server copy | Nothing. The browser keeps the entry in localStorage until deletion |

The optional connector sends the above writing inputs to OpenRouter. The server sends this visitor’s saved wording for custom gesture choices. Messages you already spoke are not sent. The providers of the free models may keep the text and train on it, and the page says so next to the button. Visitors who came through the private link for whole sentences don't get the button. The writing connector never receives video, joint positions, face measurements or gesture vectors. Personal gesture scores are cosine similarities. Avoid sensitive information. Provider policies apply. Use **My phrases → Clear recent speech context** to forget the in-tab context. The device fallback uses only voices marked local by the browser.

The app uses a random HttpOnly visitor cookie and SQLite on the Sprite disk. Reloading with the same cookie preserves choices. Another browser or phone gets a separate visitor. There is no cross-device identity service. Clearing cookies disconnects server records. On shared devices, clear site data and close the tabs to remove local lines and settings too. No message text is written to application logs. Normal request routing, infrastructure logs and provider handling are outside this application.

Choose **Keep on this device** before saving, or tap it in **My phrases** to move a server entry. Only text, tone and an optional 128-number pattern are kept under a visitor and sign key. **Delete** removes both copies. A confident match to a taught gesture replaces its old meaning. Local records have no app expiry. Access needs the same browser profile and visitor cookie, renewed for up to 400 days on use. Browser limits and clearing cookies or site data can end access sooner. Blocked or full storage leaves new local entries on this page only. Tabs use Web Locks where available and separate records per sign. Preview and speech still send the current message when requested. Writing help skips on-device entries.

Server records expire 24 hours after their last explicit save. Reads and writes purge expired entries. An active service also sweeps roughly every 30 seconds and on startup after sleep. At most 40 phrases per visitor. Fixed one-minute request limits are 24 per visitor and 120 overall for voice, 6 and 30 for writing, and 60 and 600 for memory. Up to five speech requests and five writing requests can be in flight. Speech synthesis runs one at a time. A sixth speech request waits up to two seconds for a place before the page offers the device voice. These minute counters are in process memory. The shared IRIS budget is 1,800 upload-equivalent seconds per UTC day. An upload second uses one unit and a live second uses two. The app reserves 60 units for 30 seconds of live signing and reconciles them against observed usage. If both routes process a sentence, both count. At the configured estimate of $0.20 per uploaded minute and $0.40 per live minute for View, a full budget represents about $6. The daily counter persists separately. Actual provider billing can differ. A new cookie gets its own quota, so the site cap is important.

`POST /api/listen` exists only with a Deepgram gateway and needs a consent header. See [Conversation Mode](CONVERSATION.md).

The optional [IRIS routes and lifecycle](SPRITE.md) require same-origin consent. The default API paths are `GET /api/health`, `POST /api/speak`, `POST /api/suggest`, and `GET/POST/DELETE /api/memory`. Default writes require same-origin JSON and an application header. The static server exposes the public directory and the test report only.

## Verify a clean copy

Use the speech environment for real audio checks. Node 22.18+ or 24 and a local Chrome or Chromium are needed for the full suite. Main and WebRTC checks accept `CHROME`. Upload and saved-line checks look for `google-chrome` or `chromium` on PATH, then Chrome in the usual macOS location. Browser checks use a temporary profile, loopback only, a virtual camera, synthetic connector responses and muted audio output.

```sh
PY=../my-voice-env/bin/python
node --test tests/*.test.mjs
node tests/gesture-stress.mjs
"$PY" -B tests/browser_strength.py
"$PY" -B tests/browser_preferences.py
"$PY" -B -m unittest discover -s tests
"$PY" -B tests/browser.py
"$PY" -B tests/browser_speech.py
"$PY" -B tests/browser_chinese.py
"$PY" -B tests/browser_lines.py --width 390
"$PY" -B tests/browser_lines.py --width 1440
"$PY" -B tests/browser_upload.py
"$PY" -B tests/browser_live.py
"$PY" -B tests/browser_conversation.py
"$PY" -B tests/live_deadlines.py
"$PY" -B tests/bench.py
"$PY" -B check_release.py
```

The commands are independent, so they can run side by side. The WebRTC check uses two local browser processes and a simulated second endpoint. See [offline checks](SPRITE.md#offline-verification) for paths and the optional face-size check. The teaching checks use transformed versions of the same recorded gestures. They verify wiring, not recognition accuracy on new signers. The browser suite checks a trusted tap before audio initialization. Verify on an actual iPhone separately. The benchmark times five concurrent local requests with an already loaded model. Neither the browser tests nor the benchmark measures hosted latency.

Run the release check on a tree without `.git`, for example the output of `git archive`. The checker expects a clean tree without caches, local databases, hidden configuration or unrelated files. For an additional local name check, pass newline-separated private terms through `MV_PRIVATE_TERMS` without storing them in this tree.

## Credits

- [GestureSign, ASL recordings and ONNX Runtime](public/asl/NOTICE.txt). Includes the original MIT notices, runtime third-party notices and CC BY 4.0 credits for processed DPAN and Georgia Tech examples.
- [MediaPipe Tasks Vision and Holistic](public/vision/NOTICE.txt), Apache 2.0.
- [Parlando, Dizione and pronunciation resources](voice_assets/NOTICE.md), including model, dictionary and homograph licenses.
- [DM Sans](public/art/dm-sans/LICENSE.txt), SIL Open Font License. The wave mark, line icons and welcome illustration come from My Voice. The illustration is decorative.
- The practice prompts link to [ASL University](https://www.lifeprint.com/). The search links use [Signing Savvy](https://www.signingsavvy.com/). Both sites open only when you choose a link.
