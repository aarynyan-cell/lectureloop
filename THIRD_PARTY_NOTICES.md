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
