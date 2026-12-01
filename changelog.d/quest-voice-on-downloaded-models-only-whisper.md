---
bump: minor
---
### Added

- **Billion speaks with Kokoro-82M, on your computer.** Read aloud, Talk to Billion's replies and Telegram's spoken messages now use Kokoro-82M (open weights, Apache 2.0) through kokoro-js, in a warm child process of the server: loaded once, its memory given back after 10 idle minutes, restarted after a crash without taking the server down. Text goes a piece at a time (a short first piece so speech starts fast); the page plays one WAV while it fetches the next. `agent007 install --voice` asks which model (about 330 MB, or an 8-bit one of about 90 MB), shows its size, downloads it to `~/.agent-007/models/kokoro/` after you confirm and checks each file's size and sha256. Nothing is fetched at runtime.
- **Kokoro's runtime never blocks installing Agent 007.** kokoro-js is an optional dependency: where onnxruntime-node's install script fails (its Linux CUDA download), npm leaves it out and Agent 007 installs and runs, with voice saying it needs Kokoro's runtime. `agent007 install --voice` then installs it, asking first, with the CUDA download skipped.
- **Settings → Voice.** Says whether hearing (whisper.cpp) and speaking (Kokoro) are set up, picks Kokoro's voice and speed for this browser, and plays a sample. `KOKORO_VOICE` (default `af_heart`) and `KOKORO_SPEED` (default `1`) set Telegram's voice and the default.
- **Every mic is whisper.cpp.** The terminal mic and the Billion tab's text-box mic now use the same voice detector as Talk to Billion, with whisper.cpp transcribing on the server, so no audio goes to the browser's maker. `agent007 doctor` has a line for whisper.cpp and one for Kokoro.

### Removed

- **ElevenLabs.** `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE` and `ELEVENLABS_MODEL` are gone, and Talk's replies no longer go to a cloud service. Remove them from `~/.agent-007/.env`; they are ignored.
- **macOS `say`.** `SAY_VOICE` and `SAY_RATE` are gone; use `KOKORO_VOICE` and `KOKORO_SPEED`.
- **Browser speech.** The browser's speech recognition and speech synthesis fallbacks, and the one-time notice about the browser sending audio to its maker. Until `agent007 install --voice` has run, the mic, Talk, Read aloud and Telegram voice notes say so in one line with that command and do nothing else.
