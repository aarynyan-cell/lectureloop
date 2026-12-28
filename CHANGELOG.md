# Changelog

## 0.5.9 (Web) / 0.5.4 (Extension)

- Restore pending translations for saved speech after resuming retranscription or restoring a subtitle backup.
- Reset the displayed pending count when queues are replaced so it cannot report work that is no longer queued.
- Add controller coverage for resuming already-transcribed audio with untranslated saved cues.

## 0.5.8 (Web) / 0.5.4 (Extension)

- Preserve the exact speech-provider error when saved-recording retranscription pauses, instead of replacing it with a generic message.
- Refuse to advance saved progress when an audio segment cannot enter the speech queue.
- Production check: an existing French recording completed automatic retranscription with the old subtitles backed up; Chinese translation continued asynchronously.

## 0.5.7 (Web) / 0.5.4 (Extension)

- Remove English instruction prompts from multilingual speech transcription; language changes cancel stale requests and apply to queued audio.
- Avoid duplicate translation work, memoize transcript rows and send only a nearby subtitle window to the video.
- Add transparent/semitransparent subtitle backgrounds, original/translated/bilingual display, source/target language selection, and sentence/word/phrase favorites on the original video.
- Pause capture during detected YouTube ads and avoid mixing native captions into active speech transcription.
- Re-transcribe saved recording segments with pause/resume and a restorable subtitle backup, retaining audio and favorites.
- Validation and limits: [review report](docs/REVIEW-0.5.7.md).

## 0.5.6 (Web) / 0.5.3 (Extension)

- Timestamp PCM batches in the audio worklet so delayed main-thread delivery cannot move already-captured audio into the future.
- Preserve real capture gaps, including repeated gaps shorter than half a second and missing input at the start of an epoch; reset the audio/session clock mapping after pause or context interruption.
- Clear a PCM block before notifying its consumer, preventing duplicate saves if a storage error synchronously pauses recording.
- Keep the worklet bundled with the extension in sync; existing extension messages remain compatible.
- Validation and limits: [capture timing review](docs/REVIEW-0.5.6.md).

## 0.5.5 (Web) / 0.5.2 (Extension)

- Preserve sentence replay across the seek initiated by replay itself; later manual seeking still cancels replay.
- Keep the extension connection until the final audio blocks are saved, then prepare local playback. Process disconnect events after previously received messages.
- Honor speed changes made while a recording segment loads, and release metadata listeners after each load.
- Wait for actual utterance completion in TTS sentence replay instead of cutting speech at an estimated subtitle timestamp; retain replay through pause/resume.
- Tolerate invalid Unicode numeric entities in imported subtitles.
- Ignore stale speaker results after backup restore/cache reset, and refuse destructive data replacement during active recording.
- Delete material audio from persistent metadata even when the tape library has not loaded its mode controller yet.
- Preserve cancellation during Claude client initialization and classify fallback timeouts correctly.
- Validation and remaining limits: [review report](docs/REVIEW-0.5.5.md).

## 0.5.4 (Web) / 0.5.1 (Extension) — 2026-12-26

- **Recording & playback integrity**:
  - Align live microphone PCM archive timestamps with `LiveSession.elapsed()` after mic permission resolves; reset `PCMRecorder` failure flag and worklet buffers cleanly on pause/resume.
  - Reuse loaded 12-second WAV segments in `SegmentedEngine` for same-block seeks, wait for metadata on segment switches, and preserve full subtitle duration on partial recordings.
  - Ensure `Player.replayCue()` settles inside the replayed cue on adjacent-cue boundaries (including at 2× speed, with sentence-repeat active, or on short final cues), and fix Classroom `R` hotkey to replay once instead of looping infinitely.
  - Pass `recordingId` in Drill (`精听训练`) so live-recorded lessons play real segmented audio instead of falling back to TTS/clock.
  - Recover audio-only live classroom drafts and clean up orphaned recording segments on draft discard or `attachAudio`.
- **Watch mode, word cards & translation**:
  - Keep unseen `00:00` SRT/VTT cues hidden before playback; decode `&#39;`/`&quot;` HTML entities; skip WebVTT `NOTE` blocks containing timestamps; prevent 1 ms boundary overlap from bleeding adjacent bilingual translations.
  - Stop Watch/Practice word cards from short-circuiting everyday English words (`leaf`, `split`, `feature`, `margin`, `loss`, etc.) with Machine Learning classroom dictionary definitions or French-accent classroom fixes; add retry button in `WordSheet` and avoid re-opening word cards on `Space` after mouse-closing.
  - Add offline local `autoPause` (句末暂停) and review hotkeys (`Space`, `←/→`, `R`, `H`) in Watch mode; keep `trQueue` usable after `disconnect()` and prevent untranslatable cues from deadlocking subsequent translations.
  - Strengthen translation prompts to explicitly preserve negations, subject pronouns, tense, French gender/number agreement, and `en-fr` accent hints; use `FAST_MODEL` for server Watch translation.
  - Sync Tape Library `moveMaterial` through `watch.moveSeries`/`practice.moveSeries` so moving a material to a tape never triggers false cross-tab save conflicts.
- **Speakers, practice & backup**:
  - Deduplicate `useRecording()` IndexedDB reads (fixing per-row $O(N^2)$ re-render storms in long transcripts); exclude aliased speakers and use highest-cosine pairing in `matchSpeakers`; retry transient HTTP 429 in background diarization; fall back to longest segment in `local-speakers/server.py` when speakers overlap and accept local fallback ports `8787–8797`.
  - Fix Practice "重新分析" (`reportGeneration` increment), skip partner-only report chunks, normalize Watch `auto`/`en-fr` languages into Practice, infer `end` for imported timestamped turns, recognize Claude/DeepSeek/Qwen/Kimi/Doubao/Human chat roles, fix CJK word counts and French accented word boundaries, and scroll to cited turns.
  - Reload Watch/Practice state and reset recording caches after backup restore or `resetAll()`; preserve manually favorited classroom words when running language extraction; exclude orphaned audio blobs from ZIP backups.
- **Responsive UI & ergonomics**:
  - Fix conflicting `max-width: 900px` / `850px` breakpoints that collapsed `<main>` to 72 px on tablet viewports (`561–900 px`), offset sticky mobile `NOW PLAYING` dock below the sticky top nav, fix Live font-size slider (`!important` override) and desktop Live viewport height, and fix dark-mode `.hero .big-cta` contrast.
  - Add material and tape-series deletion plus Classroom course settings link (`#/course/:id`) in Tape Library; sync Settings `?section=` query and stop background polling on inactive tabs; show saved sentence context in Classroom Phrasebook and count word favorites in Watch Progress.
- **Extension 0.5.1**:
  - Pause capture and resync timestamps during video buffering stalls in `offscreen.js`; clear `replayEnd` on manual seek and prevent `autoPause` from interrupting active replay in `content.js`; clear badge/acks on workspace disconnect and tolerate timestamp/hash URL changes on the same video in `background.js`; include `audio-worklet.js` in extension packaging.

## 0.4.5 — 2026-12-26

- Replace deprecated ScriptProcessorNode tab capture with AudioWorklet PCM processing. Preserve the final buffered speech on stop and reset sample epochs after seeking or speed changes.
- Stop stale video scripts and capture safely when an extension reload invalidates messaging, including synchronous sendMessage failures.
- Clamp a reconnected workspace's saved position to the current video time, so restarting an already-recorded video cannot hide new live subtitles until the old position is reached.
- Add an original French spoken demo alongside the English demo, with native captions explicitly switchable off for automatic-language speech tests.

## 0.4.4 — 2026-12-26

- Prevent an unchanged older workspace tab from overwriting newly recorded subtitles when hidden, refreshed or closed.
- Save watch records with an atomic revision check. Conflicting stale edits stop writing and show an explicit message; reopening a record reads the latest stored version.
- Includes the 0.4.3 extension and all automatic language detection, live subtitle, playback and translation fixes below.

## 0.4.3 — 2026-12-26

- Default new videos to automatic English/French speech detection, with explicit English, French and French-accented English profiles. Save detected language per speech segment; language changes apply to newly queued audio.
- Enable Chinese translation for new videos and use a focused translation prompt with distinct source/output fields, fixing source-copying reproduced with local Qwen 3 4B.
- Show provider-budget waits during translation, and bound connection tests to 45 seconds including queue waits. Previously copied ASR translations are repaired without erasing cached text first.
- Stabilize the playback-speed menu during frequent player updates by preserving the control and using string option values.
- Display delayed live speech in the workspace and video overlay, clearly labelled as recently recognized; preserve original timestamps for replay and suppress stale captions after seeking.
- Simplify the extension to “Start learning” with explicit live dictation enabled by default, and distinguish the webpage location from local/cloud model selection.
- Show listening, saved-caption and translation status separately, with an audio level meter; cap speech segments at 12 seconds and buffer two startup segments while the workspace loads.
- Preserve successful translations immediately and retry only missing or copied-source items once. Resume untranslated saved lines after reconnecting, and report capture failures explicitly.
- Requires reloading the updated 0.4.3 extension for video-overlay, audio-meter and popup changes. Workspace fixes also work with the earlier extension.

## 0.4.2 — 2026-12-26

- Verified live Groq transcription, Chinese translation, remote sentence replay and sentence-end pause with a real YouTube MIT OpenCourseWare video (44 seconds of audio).
- Reject punctuation-only speech-recognition artifacts before saving captions or requesting translation, while preserving short replies, numbers and non-Latin scripts. Added regression coverage.
- Workspace-only update; the existing 0.4.1 browser extension remains compatible and does not need reloading.

## 0.4.1 — 2026-12-26

- Fix connecting the hosted original demo after Cloudflare canonicalizes `.html` URLs. Validate the actual pathname so query/hash text cannot masquerade as a demo page.
- Verified the reloaded extension with a real short recording stopped before the automatic segmentation threshold: final audio submitted, transcript persisted through refresh, reconnection and sentence replay succeeded.
- Added regression coverage for clean demo URLs, ordinary video pages and workspace URL lookalikes.

## 0.4.0 — 2026-12-26

- Three modes share a consistent workspace, material library, phrasebook, journal and grouped settings; cassette visuals adapted from the author's OoFR main site.
- Online video mode and Chrome/Edge MV3 extension: native/imported/live-transcribed captions, bilingual synchronization, offset calibration, replay, sentence-end pause, dialogue bookmarks and spoiler-bounded language explanations.
- Speaking practice: selected-material instruction packets for external partners, microphone/shared-tab recording, chat import and speaker correction, evidence-cited reports, explicit phrase favorites and activity-based progress/achievements.
- Incremental practice audio persistence and complete-backup restoration, including checksum verification before replacing existing data.
- Bounded ASR queues, final audio-tail flushing, seek/rate alignment, completed-range reuse and guarded extension messaging.
- 156 tests: 155 pass, 1 optional fixture skipped. Expanded synthetic long-text, three-hour recording-event, role/evidence, checkpoint, backup and extension lifecycle tests. Local Ollama report generation and browser workflows verified. No claim of a three-hour real recording soak test or universal streaming-site compatibility.


## 0.3.0 — 2026-12-26

- Gemini/Groq-aware request queues, per-minute budgets, clearer quota errors and bounded retries.
- Persistent chunk checkpoints for 1–3 hour transcripts; cancellation/resumption and original cue mapping.
- Live translation batches retain pending text on failure; queue waits no longer consume network timeout.
- Native Ollama discovery and JSON generation, independent notes/translation model choices, and loopback-only local bridge.
- Concise local notes schema, original synthetic demos, MIT license, startup scripts and public documentation.
- 130 unit tests: 129 passed and one optional user-supplied DOCX fixture skipped. Includes a synthetic three-hour transcript; no claim of a three-hour real classroom recording soak test.

Audio transcription remains separate: optional Groq Whisper quotas and the existing large-audio browser decoding guard still apply.
