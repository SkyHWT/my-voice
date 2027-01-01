# GoPro over Wi-Fi
With MediaMTX running locally, launch Start-MediaMTX.cmd and select the PC Wi-Fi IPv4 address. Keep the terminal open. The browser opens http://127.0.0.1:8766/. On a trusted LAN, send from Quik to the RTMP URL shown on screen. The adapter reads rtsp://127.0.0.1:8554/live/myvoice via TCP. Wait for Live signal and select Copy a sign, then Open camera. Uncheck GoPro via Wi-Fi for USB. Stop the broadcast in Quik and the adapter with Ctrl+C.
Only use Start-Wireless.cmd when MediaMTX is stopped. This alternative binds TCP 1935 itself and will conflict with MediaMTX.
Local RTMP is unencrypted. Audio may be transmitted by the camera. This adapter discards it and stores no video. Closing the tab alone does not stop transmission. Use a private network.
This is a local build. Hosted connectors remain separate.

## Requirements and alternatives

Use Python 3.11+, project dependencies and FFmpeg on PATH. For direct reception run python wireless.py or Start-Wireless.cmd. For an existing local MediaMTX instance run python wireless.py --mediamtx or Start-MediaMTX.cmd. The receiver expects a single trusted publisher. Keep port 1935 off the public Internet. The direct listener has no authentication. Stop the broadcast before leaving the network.

## Experimental Fly relay

The optional experimental-fly.toml and experimental-mediamtx.template.yml describe a separate relay. No cloud resources are created by the local app. The relay was deployed but the HERO12 did not successfully publish during testing. Use the local receiver for demos.

For development only, substitute your app name and replace @HOST@ with its fly.dev hostname. Replace @PUBLISH@ and @READ@ with separate random URL-safe credentials in memory. Store the base64-encoded rendered YAML in the MYVOICE_CONFIG Fly secret. Keep all private values out of Git. The shared IPv4 configuration expects TLS with the app hostname on port 1935, RTSPS on 8554 and authenticated HTTPS preview on 443. The relay does not connect automatically to the Sprite. Check billing and remove test Machines after use.
