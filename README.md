# SoundRoom 🎙️

A mature church live meeting/broadcast + recording studio — built to beat Google Meet + Audacity
for this one job: preach live to a shareable link, record on the server, then trim, mark scriptures,
clean up, and export/share the sermon. Working name; easy to rename.

Separate product — it does not touch VOXA.

## How it works
- Host creates a room (church/branch, service/programme name, date, minister's name, optional topic, meeting/broadcast mode, optional lock). Programme info is editable live during the service — topic updates appear instantly in participants' scrolling ticker without rejoining, and carry into recording/Studio/share metadata → gets a
  **join link** (safe to share) and a **private host link + 6-digit host code** (never in the share text).
- **Video meeting (Zoom/Meet-style):** everyone who joins can enter name + church/branch in a
  pre-join lobby (camera/mic test, device pickers, level meter), then turn camera/mic on or off.
  WebRTC mesh with gallery + spotlight/active-speaker layouts, pin by tapping a tile, fullscreen
  (TV-friendly), picture-in-picture, speaking indicator, name/branch labels, connection-quality
  badges, screen share, raise hand, chat, 🙏 reactions, and automatic reconnect.
- **Host controls:** mute / ask-to-unmute / camera-off / remove / spotlight a branch, lock the room
  with a waiting room (admit/decline), and switch **Meeting mode** (everyone can speak) ⇄
  **Broadcast mode** (host only, others watch/listen). Host can also record the meeting video
  (composite of what they see/hear) on their own device as WebM, alongside the server MP3.
- Mesh limits: best for about **2–8 cameras** (each device sends video to every other device).
  Public STUN only, no paid TURN — on strict NAT/firewall networks a peer may fail to connect;
  they can still use listen-only HLS. Audio-only participants work fine.
- Host: mic test with live level meter, 5-second test playback, gain 0–200%, mute, optional camera
  preview, audio-only mode, recording on/off toggle.
- **🎚️ Audio mixer (media engine):** channel-strip board in the meeting (host + participants) —
  master volume, per-branch volume/mute/solo with level meters, speaker/output selection
  (`setSinkId` where the browser supports it), input selection for microphone or **USB
  mixer/interface**, speaker test tone, feedback guidance. Local strip: gain, 3-band EQ
  (bass/mid/treble), compressor + threshold, noise gate, echo-cancellation/noise-suppression/
  auto-gain toggles, limiter + clipping indicator. Church presets: Preaching, Worship/Choir,
  Prayer, Podcast/Audio-only, Branch Meeting. Settings persist per room/device. Host strip shapes
  the meeting, listen-only HLS, and server recording; a physical mixer's own faders still act
  before its USB feed.
- **🎛️ Many sound sources at once:** in the mixer (lobby or meeting) tap **Add sound source**
  to add extra channels alongside the main mic — a second microphone, USB mixer/interface,
  line-in or headset (each with name, gain, 3-band EQ, mute/solo, level meter, clipping,
  remove), a **music/backing-track file** (MP3/WAV, play/pause/seek/loop), or a **test-tone**
  source. All sources mix through the programme master bus (compressor + limiter) into the one
  published track for the meeting, listen-only HLS and recording; adding/removing a source never
  drops the programme. **Solo** tests one source alone; **Test all sources** solos each in turn
  and reports heard/silent. Mixer/line/music sources default to clean feed (echo processing off);
  microphone sources can enable it. Source setup persists per room/device (music files must be
  re-picked — browsers cannot keep files). Browsers may limit simultaneous devices, and picking
  the same physical device twice can echo (the board warns).
- Live transport: host `MediaRecorder` → WebSocket → server `ffmpeg` → **HLS** for listeners
  (reliable, works on phones; a few seconds behind real time). Listener waiting room, live status,
  listener count.
- Server recording (MP3) when enabled; download it from host controls after ending, or open it
  straight in the Studio. **Free-tier disk is ephemeral** — download immediately after the meeting.
- Studio (Audacity-style): waveform, play/pause/seek, drag selection trim, markers/chapters with
  scripture labels, gain, loudness normalize, silence trim, fade in/out, export MP3/WAV/M4A with
  title/artist metadata + chapters, small WhatsApp MP3 (64k mono), clip extraction (selection or
  ±30s around a marker), copy share text, export pack (ZIP: MP3 + markers.txt + share.txt).
  Markers can be added during the live meeting and carry into the studio.
- No accounts / no Google auth in this MVP: room-code model. Future admin account concept:
  `ADMIN_EMAIL` env (see `.env.example`).

## Roadmap (not faked — needs extra services/keys)
Automatic transcript, sermon highlights/scripture detection, multi-speaker rooms, camera broadcast
to listeners (camera is host-preview only in MVP), permanent cloud storage, host accounts.

## Run locally
Requires Node ≥18 and `ffmpeg` on PATH.
```bash
npm start          # http://localhost:3000
npm test           # smoke test: room, HLS + recording, exports, meeting signaling/host controls
```
Note: browsers only allow microphone on `localhost` or HTTPS.

## Deploy (Render free, Docker)
`Dockerfile` + `render.yaml` included. Create a **free** Web Service from this repo
(runtime: Docker, plan: Free, health check `/healthz`). No paid plan, no billing needed.
Free tier sleeps when idle — first visit after sleep can take ~1 minute to wake.

## Stack
Zero-dependency Node HTTP/WebSocket server (`server.js`), vanilla JS frontend (`public/`),
ffmpeg for HLS + recording + all studio exports. Rooms/recordings stored under `DATA_DIR`.
