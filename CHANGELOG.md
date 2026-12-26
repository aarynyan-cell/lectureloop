# Changelog

## 0.3.0 — 2026-12-26

- Gemini/Groq-aware request queues, per-minute budgets, clearer quota errors and bounded retries.
- Persistent chunk checkpoints for 1–3 hour transcripts; cancellation/resumption and original cue mapping.
- Live translation batches retain pending text on failure; queue waits no longer consume network timeout.
- Native Ollama discovery and JSON generation, independent notes/translation model choices, and loopback-only local bridge.
- Concise local notes schema, original synthetic demos, MIT license, startup scripts and public documentation.
- 130 unit tests: 129 passed and one optional user-supplied DOCX fixture skipped. Includes a synthetic three-hour transcript; no claim of a three-hour real classroom recording soak test.

Audio transcription remains separate: optional Groq Whisper quotas and the existing large-audio browser decoding guard still apply.
