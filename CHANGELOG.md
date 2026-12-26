# Changelog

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
