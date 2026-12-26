# LectureLoop browser extension (MV3)

Chrome / Edge 116+. No account or API keys in the extension.

1. Open `chrome://extensions` (Edge: `edge://extensions`). Enable Developer mode.
2. Choose **Load unpacked** and select this directory (the directory with `manifest.json`).
3. Open an ordinary HTML5 video page, start playback, click LectureLoop in the extensions menu, and choose the online or local workspace.
4. Click **Connect current video**. The opened workspace imports SRT/VTT, shows subtitles, controls sentence replay, and saves dialogue.
5. Audio transcription is optional, starts only from the popup checkbox, and uses the workspace's Groq key. Disable native subtitles when testing ASR alone. Stop from the workspace or popup. Closing either tab ends capture.

Try the original speech-only demonstration at `http://127.0.0.1:8787/watch-demo.html` or `https://lt.multape.workers.dev/watch-demo.html`.

Permissions: `activeTab` + `scripting` inject the video controller only when you click the extension; `tabCapture` captures that selected tab only when requested; `offscreen` processes small speech segments and preserves audible playback; `storage` stores the selected workspace and ephemeral connection. No blanket host permissions, cookies, browsing history, microphone permission, or API keys.

The workspace bridge is bound to the exact app tab, origin, source tab and a random session token. Allowed app addresses are listed in `background.js` and `manifest.json`. For self-hosting on another HTTPS origin, add that address to both allowlists and the workspace options in `popup.html` before building. Never use wildcard external origins.

Known limits: top-level HTML5 video only in v0.4. Cross-origin embedded video should be opened on its original website. Custom captions outside TextTrack are not scraped. Captions in a video element's native fullscreen or Picture-in-Picture may not support overlay controls; use the website's container fullscreen or the workspace. DRM/capture restrictions are respected. This does not download films or bypass site protections.

Source: https://github.com/aarynyan-cell/lectureloop · MIT

Version 0.5.0 archives complete audio blocks in the bound workspace for local replay and optional local speaker analysis. The workspace acknowledges saved blocks; capture stops explicitly if saves accumulate. Speaker labels can update independently of caption text. Reload this extension and refresh the source video tab after upgrading. Audio recording is separate from Groq ASR; no API key is stored here.
