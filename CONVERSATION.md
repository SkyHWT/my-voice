# Conversation Mode

My Voice already lets a Deaf or hard-of-hearing person speak: sign or type, choose a tone, press **Speak**. Conversation Mode adds the other direction. The hearing partner talks, and their words appear as large captions next to the user's own.

Captions are **turn-based**. A caption is final shortly after the partner pauses. It is not live streaming (see [Why not streaming](#why-not-streaming)).

## Demo, about one minute

1. Open My Voice and tap **Conversation**, then **Start listening**. Read the notice, ask your partner, and tap **They agreed. Start listening**. Allow the microphone.
2. Partner says: *“Hi, thanks for coming in. Are you free on Tuesday the fifteenth at half past two?”* The turn shows **Hearing…**, a **Draft** if it lasts over three seconds, then the final caption.
3. While your partner talks, type or sign your reply under **Your words**: *“I can do Tuesday. Is it far?”* New captions do not touch this draft.
4. Choose **Happy** and press **Speak**. The status changes to **Paused while My Voice speaks**, so the app does not caption itself. The reply joins the conversation under **You**, and listening resumes.
5. Partner answers with a *not* and a number: *“It’s not far, about 15 minutes.”* Check both words in the caption.
6. Tap **Stop listening**, then **Close**. The microphone turns off and the text is gone.

## How it works

```mermaid
flowchart LR
  subgraph Browser
    M[Partner's voice · microphone] --> S[Split into turns · 16 kHz WAV]
    T[Captions · You and Partner]
    E[Signs, typing, tone] --> P[Speak]
    P -->|pauses listening| S
  end
  S -->|one finished turn, after consent| A[My Voice server on Fly.io Sprites]
  A -->|no key, no visitor details| G[Sprites Connector gateway]
  G -->|adds the credential| D[Deepgram Nova-3, English]
  D --> A
  A -->|text only| T
  P --> T
```

| Part | File |
|---|---|
| Turn detection, resampling, WAV | `public/listening.mjs`, `public/listen-worklet.js` |
| Conversation screen | `public/conversation.mjs`, `public/conversation.css` |
| `POST /api/listen`, limits, gateway call | `listen.py`, one route in `agent.py` |
| Playback signal that pauses listening | `public/speech.mjs` |

- **Turns.** The browser compares each 20 ms of sound with the room's own level. A turn starts after 60 ms of sound, keeps the 300 ms before it, and ends after 700 ms of quiet or 12 seconds. A click or cough is dropped. Every turn is a complete WAV file, so each one can be decoded on its own.
- **Drafts.** Every three seconds of a longer turn, the audio so far is sent for a draft, shown in italics. The final caption replaces it.
- **No echo.** Echo cancellation is requested from the browser. When My Voice starts to prepare speech, the current turn is closed and the microphone track is muted. Listening returns 400 ms after playback, only if it was on before.
- **Switching.** Signing, typing and speaking work while listening is on. Speech never starts without a press on **Speak**.
- **When something fails.** The turn stays on screen with a reason and **Try again**. Signing, typing and speech keep working. There is no canned or simulated caption in the app.

### Why not streaming

Fly's setup page for the Deepgram connector says: “WebSocket realtime speech and Voice Agent are not supported.” It covers `POST /v1/listen` for prerecorded audio. Live transcription would need a WebSocket opened with a Deepgram credential outside the connector, so we chose reliable turns instead.

## Privacy

- The microphone policy is `microphone=()` unless the server has a Deepgram gateway. Then it is `microphone=(self)`.
- Nothing is recorded before the visitor reads the notice and taps **They agreed. Start listening**. The server rejects audio without that consent header.
- A red dot and **Stop listening** stay visible while the microphone is on. Clearing or closing the conversation, leaving the tab or losing the device stops the track. After **Clear** or **Close** the notice appears again, because the next partner may be someone else.
- Audio is held in memory for the length of one request. The server stores only the day, the seconds used and the number of requests.
- Requests carry [`mip_opt_out=true`](https://developers.deepgram.com/docs/the-deepgram-model-improvement-partnership-program), which excludes them from Deepgram's model improvement program. Deepgram says such data is kept only as long as processing needs.
- The conversation text lives in the open tab. It is never sent to OpenRouter. Writing help still sends only what the README lists, and only on request.

## Set up the connector

1. Create a project key in the [Deepgram console](https://console.deepgram.com). New accounts come with free credit. No payment is needed for this demo.
2. In the Fly dashboard, open **Connectors → Add connection → Deepgram** and paste the key there. It never goes into this repository, the Sprite or the browser.
3. Give access to this app's Sprite only. If endpoint limits are available, allow just `/v1/listen`.
4. On the Sprite, run `sprite-env connectors find deepgram` and copy the gateway address.
5. Start the server with one more option:

```sh
python3 -B agent.py --port 8080 --deepgram-gateway "http://sprite.internal/v1/gateway/deepgram/<connection_id>"
```

Without the option, the button, scripts and route do not exist.

**Limits.** One turn may last 15 seconds. Each visitor gets 40 requests a minute, and all visitors share 160. All visitors share 3,600 seconds of audio per UTC day. Drafts resend the audio so far, so a 12-second turn uses about 30 seconds.

## Roll back

- **Fastest:** restart the service without `--deepgram-gateway`. The app returns to its earlier behavior, including the blocked microphone.
- **Code:** the version before this feature is the tag `before-conversation`, which is also the `main` branch.
- **Access:** remove the Sprite from the connector in the Fly dashboard.

## Test report

<!-- report -->
