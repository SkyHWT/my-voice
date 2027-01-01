# Private whole-sentence configuration

The default preview uses no IRIS gateway. With a gateway, whole sentences still stay closed to ordinary visitors. They require prior written approval from Sign-Speak before being made available to the public. The [user instructions and privacy table](README.md#optional-whole-sentence-signing) describe the consent, video and fallback behavior. Keep all evaluation transcripts out of training and distillation.

## Startup

Run one threaded `agent.py` process. The local-only command has neither optional connector.

```sh
python3 -B agent.py --host 127.0.0.1 --port 8080
```

For an authorized private session the additional options are `--iris-gateway http://sprite.internal/v1/gateway/<provider>/<connection_id>` and `--iris-model iris.5.view`. Supply the managed connector address only. The full model choices are `iris.5.view` (default), `iris.5.glance` and `iris.5.gaze`. The default route starts one job per accepted clip. Add `--iris-live` for real-time calls. Without it the page has no real-time code, and the `/live` routes and the credential endpoint below stay unused. A separate writing connector is optional. The `iris` health flag reflects configuration and visitor access without calling the provider.

### Who can use it

On its first invitation-only start with a gateway the server writes a random code to the file `invite` in the data folder, readable by the owner only. Whole sentences open with `https://<your address>/#invite=<code>`. Browsers don't send the part after `#`, so the code stays out of request addresses and referrers. The page clears the address bar fragment and exchanges the code for a seven-day HttpOnly cookie. Without that cookie the health check reports no whole sentences. The IRIS API, scripts and stylesheet return 404. Keep the data directory outside the public folder.

Give the link only to people who may use your Sign-Speak account through this app, such as contest judges. It is not a login. Anyone who has it can use up the shared daily limit. To replace it, delete the `invite` file and restart. After the restart, browsers with the old cookie lose access to whole sentences.

Once Sign-Speak has approved the interface in writing, `--iris-public` offers it to every visitor and no code is made.

### Connector

Keep long-lived credentials exclusively in the private Custom API connector for the owner's Sign-Speak account. Its base URL is `https://api.sign-speak.com/v1`. Allow these relative paths for this app alone.

| Method | Path | Purpose |
|---|---|---|
| POST | `/realtime/client_secrets` | Only for `--iris-live`. Mint a single-use session credential, valid for 60 seconds |
| POST | `/sign/translations` | Submit the clip |
| GET | `/sign/translations/{id}` | Read its state and final text |
| POST | `/sign/translations/{id}/cancel` | Cancel an unfinished job |

For real time the server also needs outbound certificate-verified HTTPS to `api.sign-speak.com` for `POST /v1/realtime/calls` and `DELETE /v1/realtime/calls/{id}`. It uses the short-lived session credential in memory for those calls. It accepts only that host and a simple call path for deletion. The direct transport neither follows redirects nor uses a proxy. Do not enable request body, authorization header, ICE or SDP logging in the application or fronting infrastructure. Allow longer than 75 seconds for a backup HTTP response.

## Media and privacy

No session or camera is opened for this mode before the visitor accepts both agreements. The browser uses the app's same-origin HTTP endpoints. In real time its WebRTC connection carries media and events directly to the provider, potentially through STUN or TURN. Network addresses may be visible during connection setup, before signing. The browser receives a local call ID, the provider's ICE settings (which may include temporary TURN credentials) and an SDP answer. The session credential stays server-side. The HTTP content security policy remains unchanged.

Whole sentence requests a 1280 × 720 camera stream at 30 fps, accepts other sizes and falls back to the original 640 × 480 constraints if the device rejects the requested format. Returning to individual signs opens a fresh stream with those original constraints. The uploaded clip always keeps the full camera picture. The live sender uses the 960 × 720 canvas defined by `LIVE_SIZE` in `public/iris-live.mjs`. The bright area sent live is 4:3 in landscape, 3:4 in portrait, or square for a square source. Portrait fills 540 × 720 of the canvas without stretching. Framing follows the face until **Start signing**, then locks unless the camera dimensions change. While **Double-check signs with IRIS** is on, individual signs ask for 960 × 720 and each clip includes the pause before the sign.

After admission, the sender warms up for five seconds using a moving test pattern. The audio transceiver is empty. The sender asks to keep video resolution, starts at 2,000 kbps and caps its target at 3.5 Mbps. Bandwidth and the browser can change actual quality. Only **Start signing** swaps in camera video. **Done**, 1.5 seconds of lowered hands or the 20-second limit stops the utterance and restores the pattern. Before recording, a face estimate narrower than 75 pixels triggers a suggestion, which goes away at 80. The estimate pads the horizontal face mesh span by 10% on each side and multiplies the normalized width by the picture width. Live video uses its own scale. The upload route uses the source width. A missing face does not block signing. This suggestion cannot reliably predict recognition quality.

The browser discards interim guesses. It keeps a silent MP4 or WebM recording in memory for the current sentence. The recording uses the original camera track at a target of 2.5 Mbps. Actual file sizes can vary. Clips over 8 MiB or without detected hands skip upload. This does not undo video already streamed. In real time, if the call is unavailable, the final result is empty, the channel fails or the final event takes over ten seconds, a valid clip goes through the app server once. Both routes can incur usage if the live attempt was already processed. Sign-Speak may retain submitted video or use it for AI improvement.

## Same-origin endpoints and accounting

All optional calls are POST requests under `/api/iris`. They require the visitor cookie, a matching Origin and an explicit consent header. After `/consent` they also require the page session ID. The server never writes video, SDP, TURN details, transcripts or session credentials to disk or logs.

| Suffix | Action |
|---|---|
| `/consent` | Register acceptance for this page |
| `/live` | Real time only. Reserve 60 units for 30 live seconds and request only SLR at 15 fps with the selected model |
| `/live/offer` | Real time only. Accept one SDP offer up to 64 KiB. Forward it with the temporary credential and return only the answer |
| `/live/pulse` | Real time only. Track cumulative seconds and signing state on changes and every five seconds |
| `/live/end` | Real time only. Reconcile usage and request authenticated hangup |
| No suffix | Submit a silent 0.5–20 second clip up to 8 MiB and wait up to 75 seconds |
| `/cancel` | Cancel the specified upload job |

Up to three uploads run at the same time, one per browser. A live session starts only while no upload is running, and other visitors’ uploads get a busy notice until it ends. A visitor may start four sessions or independent uploads in a rolling minute. The page says which limit was reached. A single fallback can take over its own reserved slot without a second start charge against the minute limit. Both routes count toward the shared daily budget if both process video.

The UTC day limit is 1,800 upload-equivalent seconds. `--iris-daily SECONDS` lowers it for one server. Each server counts its own seconds, so two servers on one Sign-Speak account can use the sum of both limits. Each second of uploaded video costs one unit. Each live second costs two. At the project estimates for View ($0.20 per minute uploaded and $0.40 live), that allows about $6 for any mix of the two. Glance uses the same ratio ($0.125 and $0.25). The app persists only the UTC date and weighted total in `iris-usage.json` in the private data directory. Each call reserves 60 units. Live settlement takes the greater of the cumulative report and observed active time, bounds it by session length and charges twice that many units. The server ends the call when its allowance is spent. The server cannot independently see all WebRTC media or verify the provider's final bill. Uploads reserve declared duration and settle against returned usage. An uploaded clip reporting more than 30 seconds closes the daily budget.

Leaving the mode, hiding the tab, closing the page, a lost connection, a session reaching 120 seconds or a graceful server shutdown ends a call. A server watchdog also expires missing heartbeats after 16 seconds. Hangup is best effort if connectivity fails or there is no valid call ID. Allow the process to shut down gracefully to finish pending DELETE requests. An abrupt process kill cannot run cleanup.

## Offline verification

Run the commands in the [README](README.md#verify-a-clean-copy) using the available local dependencies. The app and test endpoints listen on loopback only. The browser test checks that the default page has no sentence mode, wording or requests. Pass `--baseline PATH` to compare its text, layout and requests with another copy of the app. It checks screenshots and decoded receiver frames in a temporary directory. Pass `--screens PATH` to `tests/browser_live.py` to retain them outside the source tree. The separate deadline checks take about two minutes. No real provider, external ICE service or provider credential is required.

The first optional check measures face size in four local clips. The second compares one clip with and without black bars. Both check framing only.

```sh
python3 -B tests/face_width.py ../../My-Voice-Research/eval100/data
python3 -B tests/face_width.py ../../My-Voice-Research/eval100/data/devtest_394_0.mp4
```
