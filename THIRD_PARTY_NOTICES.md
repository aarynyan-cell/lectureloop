# Third-party notices

LectureLoop's MIT license covers its original code and synthetic demo content. It does not replace third-party licenses.

- Preact and htm browser bundle (`app/public/vendor/htm-preact.js`): MIT, Jason Miller and contributors. License texts in `app/public/vendor/licenses/`.
- Anthropic TypeScript SDK browser bundle (`app/public/vendor/anthropic-sdk.mjs`): MIT, Anthropic, PBC. Installed/rebuilt from the version locked in `app/package-lock.json`; license in `app/public/vendor/licenses/`. Runtime imports do not require a public CDN.
- esbuild is a development build tool, MIT; dependencies retain their own package licenses.
- Ollama is installed separately, not bundled. Qwen3 model weights are downloaded separately and governed by their model license (Qwen3 8B/4B releases used here are Apache 2.0). Consult the actual selected model's page; arbitrary third-party models may differ.
- Cloud model APIs, browser speech services and Cloudflare/GitHub hosting are separate services with their own terms and quotas.

Upstream: https://github.com/preactjs/preact · https://github.com/developit/htm · https://github.com/anthropics/anthropic-sdk-typescript · https://ollama.com/library/qwen3

- Cassette artwork and visual tokens are adapted from the author's [OoFR / MulTape main site](https://aarynyan-cell.github.io/OoFR/) (`v2/src/ui/Cassette.tsx` and `v2/src/styles/tokens.css`), reused with the author's explicit permission. No external fonts or film assets are bundled.
- The video demonstration contains original dialogue and locally synthesized speech, with no music or third-party film footage.

## Optional local speaker service

Downloaded separately by the startup script; no model weights are bundled in the source or extension ZIP.

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx): Apache-2.0; CPU inference runtime.
- `sherpa-onnx-pyannote-segmentation-3-0/model.int8.onnx`: upstream package retains the MIT license, Copyright 2022 CNRS; its LICENSE is extracted alongside the weights. [Model releases](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models).
- `nemo_en_titanet_small.onnx`: ONNX conversion distributed in [sherpa-onnx speaker releases](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models). The [NVIDIA TitaNet-S model card](https://catalog.ngc.nvidia.com/orgs/nvidia/nemo/models/titanet_small) specifies the NeMo Toolkit license; consult that upstream model card for applicable terms.
- NumPy: BSD-3-Clause. imageio-ffmpeg: BSD-2-Clause; its platform FFmpeg executable has separate FFmpeg licensing. Dependencies retain their included license notices.

- The current-sentence reading interaction and French/English word tokenizer are adapted, with the author's permission, from MulTape (`v2/src/pages/LessonPage.tsx`, `v2/src/text/tokens.ts`). Dictionary data and media are not bundled.
