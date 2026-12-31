# My Voice handoff

## Start here

My Voice lets you sign or type an English message, check the words, choose a tone and press **Speak**.
In Conversation Mode, you can read the other person's spoken English as captions after each pause.

**For the public demo, see the Website field of this repository.**
The app has been public since Dec 31, 13:33 Tokyo. Fly has a $4 monthly limit.
Only the owner has the Fly account and can deploy. Send changes by pull request.

Use `feature/deepgram-conversation`, the newest branch. `main` and the tag `before-conversation` point to the version before captions.

Use Git and Python 3.11–3.14 on Mac or Linux. Check `python3 --version` and use `python3.14` in place of `python3` if needed.
Replace `REPO_URL` with the HTTPS URL under **Code** on GitHub.

```sh
git clone --branch feature/deepgram-conversation REPO_URL my-voice
cd my-voice
python3 -m venv ../my-voice-env
. ../my-voice-env/bin/activate
python -m pip install -r requirements.txt
python -B agent.py --port 8080
```

Open [the local app](http://127.0.0.1:8080). Type a line, choose a tone and tap **See it first**.
The preview stays silent. Press **Speak** to hear it. Try the [one-minute tour](README.md#try-it-in-one-minute). Stop the server with Ctrl+C.

- Without a key, you can type, try recorded signs, teach gestures, save lines and use expressive speech. The camera needs permission and WebGL.
- To skip the speech packages, run `python3 -B agent.py --port 8080` from the repo. The app can use an installed device voice.
- Three features stay off locally without Fly connectors. Deepgram provides captions, Sign-Speak IRIS handles whole sentences by invitation and OpenRouter suggests wording.

## What is done

- The browser reads 250 American Sign Language (ASL) signs one at a time, plus gestures you teach it. See `public/camera.mjs`, `public/recognition.mjs` and `public/compose.mjs`.
- Saved lines, phrases and settings live in `public/lines.mjs`, `public/preferences.mjs` and `memory.py`.
- Three English voices, six tones, emphasis and silent previews use `voice.py`, `voice_assets/` and `public/speech.mjs`.
- Prepared speeches and Chinese device speech use `public/speech-deck.mjs` and `public/chinese.mjs`.
- Whole-sentence signing uses `public/iris.mjs`, `iris.py` and `iris_live.py`. Optional wording help uses `suggest.py`.
- `public/listening.mjs` detects pauses. `public/conversation.mjs` shows captions and pauses listening during playback. `agent.py` and `listen.py` handle consent, limits and Deepgram requests.

## What is left, by deadline

**Sign-Speak IRIS 5 Hackathon** closes **Jan 1, 13:59 Tokyo = Dec 31, 23:59 US Eastern**. Aim for **11:00 Tokyo**.
Agree who will submit. **One entry only. You cannot edit it after submission.**

**Fly.io Hack-mas** closes **Jan 2, 16:59 Tokyo = Jan 1, 23:59 US Pacific**. Aim for **12:00 Tokyo**.

| # | Task | Who | When (Tokyo) | Done when |
|---|---|---|---|---|
| 1 | Record a new demo | Partner | Before Jan 1, 11:00 | The video shows Conversation Mode and lasts at most 3 minutes. |
| 2 | Submit the Sign-Speak form | Either | Aim for Jan 1, 11:00 | The form is submitted once with a working app link and the new video. |
| 3 | Add a card to Fly | Owner only | By Jan 1 | The account has a payment card. Free credit ends Jan 2. |
| 4 | Merge captions into `main` | Either | After owner approval, before the repo goes public | The owner has said yes and `main` includes Conversation Mode. Visitors see `main` first. |
| 5 | Choose a licence and make the repo public | Owner only | By Jan 2, before the Fly entry | The owner approves both steps. The repo includes the licence and opens on GitHub while signed out. |
| 6 | Publish a social post | Partner | Before the Fly entry | The post is public and tags @flydotio. |
| 7 | Submit the Fly form | Either | Aim for Jan 2, 12:00 | The submitted form includes the public repo, demo link, social post and names of the connectors used. |
| 8 | Test Conversation Mode | Either | No date set | People test real voices and loudspeaker echo on a real phone. Repeat in Safari, last checked before captions. |
| 9 | Check signing and tone | Either | No date set | Deaf or fluent signers try the app and listeners describe how natural the tones sound. |
| 10 | Check Deepgram pricing | Either | No date set | The current rate is confirmed. The report assumes $0.0077 per minute. |
| 11 | Get a second independent code review | Either | No date set | A second reviewer has checked the code and shared findings. |
| 12 | Fix the **Read faster** check (see below) | Partner | No date set | A faster tracker that finds no hands is refused, and all tests still pass. |
| 13 | Enable OpenRouter | Owner only | Optional | Suggestions work through the connector. They stay off without it. |
| 14 | Request permission for public whole-sentence signing | Owner only | Before opening it to everyone | The owner sends the letter and Sign-Speak gives written approval. |

**Known problem: Read faster.** Before switching to the graphics chip, the app compares both trackers for a few pictures (`compareTrackers` in `public/graphics.mjs`). It can pass even when the faster tracker finds no hands in any of them. We reproduced this with injected faults, not on a real device. One idea that worked in simulation: if neither tracker has seen a hand yet, ask the signer to raise their usual hand, then compare again before switching.

## How to test

Run from the repo root with Node 22.18+ or 24. In a new terminal, run `. ../my-voice-env/bin/activate` again.
Local tests need no keys or running app. Allow seconds for Node and a few minutes for Python, including two for `live_deadlines.py`.

```sh
node --test tests/*.test.mjs
node tests/gesture-stress.mjs
python -B -m unittest discover -s tests
python -B tests/bench.py
python -B tests/live_deadlines.py
```

Allow several more minutes for all nine browser tests with simulated services and inputs.
Use Chrome in its usual Mac location or put `google-chrome` or `chromium` on your PATH.
For captions alone, run `python -B tests/browser_conversation.py`. For all nine, run the loop below.

```sh
for script in tests/browser*.py
do
  python -B "$script" || break
done
```

The **optional Mac test** sends 60 synthetic clips and uses Deepgram credit. Allow at least two minutes.
It needs three installed English voices and a server connected to Deepgram at the URL below. The default local server cannot do this.

```sh
python -B eval/captions.py --url http://127.0.0.1:8080/api/listen --out ../captions-results.json
```

For a one-minute check on the hosted app, follow [the conversation demo](CONVERSATION.md#demo-about-one-minute).
Ask permission before listening. Check that captions leave your draft alone, playback pauses listening and **Close** turns off the microphone.

## How to change something safely

Start from a clean checkout. Choose a new branch name for each change.

```sh
git fetch origin
git switch --no-track -c fix/my-change origin/feature/deepgram-conversation
```

Run the local and browser tests above. Commit only the files you meant to change on your branch.
Run `check_release.py` only on a fresh export. It rejects `.git` in the working folder. `git archive HEAD` omits uncommitted edits.

```sh
out=$(mktemp -d) &&
git archive HEAD | tar -xf - -C "$out" &&
python -B "$out/check_release.py"
```

Fix any failures and check a fresh export. Publish your branch and open a pull request into `feature/deepgram-conversation` with the test results.

## Rules that must not be broken

- Keep keys only in Fly connectors. Never copy them into files, commands, messages or screenshots.
- Never put the judges' private whole-sentence link in code, GitHub, posts or videos.
- Keep Sign-Speak IRIS translations and performance details out of the repo, posts and public videos. Its terms treat them as confidential.
- Never speak a message without a press on **Speak**. Ask for consent before using the microphone or sending video.
- Call captions **turn-based**. Never call them streaming. Label simulated tests and synthetic speech clearly.
- Do not use My Voice for medical, emergency or police work.
- Check the licence before adding anyone else's music, clips or models.
