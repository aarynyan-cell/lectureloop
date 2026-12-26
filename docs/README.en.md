# LectureLoop

Learn from lectures, online video and your own speaking conversations. Three modes share a cassette-inspired workspace, materials library, phrasebook, journal and grouped settings. Bring your own cloud API key or use a local Ollama model.

## Start locally

Install Node.js 22+, download/unzip the repository, and run `start-mac.command`, `start-windows.bat`, or `bash start.sh`. Alternatively:

```sh
git clone https://github.com/aarynyan-cell/lectureloop.git
cd lectureloop/app
npm ci
npm start
```

Open http://127.0.0.1:8787. The UI currently uses Chinese; imported lecture content can be English, French or Chinese. Original synthetic examples are included.

For local AI, install/start Ollama, run `ollama pull qwen3:8b` (optionally `ollama pull qwen3:4b` for faster translation), then use Settings → AI & models → Ollama → detect and enable. No API key is required. Native local inference uses a bounded context, structured JSON and sequential processing. Local notes use a concise overview/parts/key-points schema. Selected local tasks never silently fall back to a cloud API.

For cloud AI, add your own key in Settings and test generation. Model discovery does not guarantee generation quota. Free-tier queues, bounded retries and resumable chunks reduce avoidable errors but do not increase provider quotas.

## Long lectures and privacy

Text processing supports 1–3 hour transcripts via chunks and persistent checkpoints. Keep the page open while processing; completed chunks survive reload and can be resumed. Tests cover a synthetic three-hour, 2,160-cue transcript, not a three-hour real classroom recording session.

Audio and transcripts remain in browser storage unless you invoke a connected provider. Browser Web Speech may use the browser vendor's cloud. Optional Groq Whisper uploads audio and has separate quotas; Ollama integration is for text and is not local speech recognition. The existing browser decoder protects against large (>24 MB) recordings longer than 70 minutes. Prepare external transcripts or split long recordings before re-transcription.

Back up recordings with the full ZIP export. Different origins, ports and browsers have independent storage. API keys stay in localStorage and are excluded from backups. See [Privacy](../PRIVACY.md).

Run `npm test` from `app` for key-free unit tests. See [deployment](DEPLOY.md), [contributing](../CONTRIBUTING.md) and [roadmap](../ROADMAP.md). MIT licensed; third-party models and libraries have their own licenses.

## Video and speaking

[Watch mode](WATCH.md) uses a manually loaded Chrome / Edge MV3 extension for top-level HTML5 video. Import SRT/VTT, adjust timing, sync bilingual captions, replay and save lines. Optional live tab-audio transcription uses Groq and has latency and separate quotas. Explanations use only watched dialogue and preceding watched context. Custom/embedded/DRM players may be unsupported.

[Speaking practice](SPEAKING.md) exports instructions and selected material for external AI or human conversations. Record the microphone and optionally a shared tab, or import text chat with speaker labels. Reports cite learner utterances, while the journal visualizes practice activity rather than invented proficiency or pronunciation scores. Practice audio is saved in incremental local segments and included in full backups.

Build the extension download with `npm --prefix app run package:extension`; the source is in `extension/`.

## Local speakers and tape series (0.5.0)

All three modes can label speakers A/B/C, with manual names, corrections and merges. Install Python and run `bash start-speakers.sh` (Windows: `start-speakers-windows.bat`). This optional CPU service processes saved audio locally; it is separate from ASR and Ollama. Captions arrive first. Recordings use 12-second PCM blocks (about 115 MB/hour), including silence, and play locally without the original video connection. Only recorded audio is available offline; video frames are not archived. Three-hour buffering is tested with synthetic data, not a three-hour live human session.

Each mode has its own tape library. Tracks are grouped into series; title, transcript and translation searches stay within the selected mode and provide timestamp links. Unwatched dialogue is excluded from watch search. [Installation, privacy and limitations](LOCAL-SPEAKERS.md).
