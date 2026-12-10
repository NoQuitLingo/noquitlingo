# Nano English assets

The local pronunciation engine uses Kitten TTS **2 Nano English**, not the older
0.8 Kitten SDK. Downloaded graphs and the ten-voice pack are pinned by revision,
byte size, and SHA-256 in `../catalog.ts`. Platform adapters verify cached and
fresh downloads before inference. If a Hugging Face transfer or its integrity
check fails, preparation silently retries the same pinned path once through
`https://hf-mirror.com`, without changing cache identity or publishing an
intermediate error. Both sources must pass the same byte/hash checks. No key or
authenticated speech service is used.

## Bundled frontend

`english-frontend.bin` contains gzipped JSON: the complete Misaki gold/silver
lexicons, spaCy tokenizer rules, CMU-to-Misaki dictionary, and the full
`NOTICE.txt` text. Keep the binary extension so Vite serves the pinned bytes
without treating them as an HTTP gzip encoding. The notices travel with the
data on native, web, and desktop builds. Do not filter CMU by lexicon keys:
nullable lexicon entries can require fallback.

Source inputs:

- `@titan-design/speech-g2p@0.2.0`, MIT, by Henry Jewkes:
  `https://registry.npmjs.org/@titan-design/speech-g2p/-/speech-g2p-0.2.0.tgz`.
  Its `data/us_gold.json` and `data/us_silver.json` are verbatim Misaki 0.9.4
  data (Apache-2.0). Its `spacy-en-tokenizer.json` records spaCy 3.8.16 /
  `en_core_web_sm` 3.8.0 rules (MIT). All three input hashes are checked by
  `scripts/build_nano_english_assets.py`.
- KittenML/kitten-tts-2-nano revision
  `54526b8d8e45333cd720d3a082c106aacf416064`,
  `g2p/cmu_misaki_us.json` (CMU dictionary license in `NOTICE.txt`).
- `NOTICE.txt` combines the original port/Misaki/spaCy notices, CMU terms,
  and the Apache-2.0 license used by the Nano and BART models.

With the public source files extracted locally, run from the repository root:

```bash
python scripts/build_nano_english_assets.py \
  --titan-data /path/to/speech-g2p-0.2.0/package/data \
  --cmu /path/to/kitten-tts-2-nano/g2p/cmu_misaki_us.json
```

The builder does not load the app/environment, download data, or run inference.
It emits deterministic JSON and a timestamp/name-free level-9 gzip stream;
compression-library version changes can still change compressed bytes. When
regenerating intentionally, update `NANO_ENGLISH_FRONTEND` in `catalog.ts` with
the emitted byte count/hash. Both platforms consume that one descriptor.

`vocab.json` is the pinned Nano vocabulary. `g2p-config.json` contains the
character maps and model configuration of
`PeterReid/graphemes_to_phonemes_en_us`. The tiny BART ONNX encoder/decoder are
from `konecth/graphemes_to_phonemes_en_us_onnx` revision
`8b1b23a6cc963e228bd5ae599a9b3043658288b6` (Apache-2.0).

The vendored TypeScript port is in `../vendor/`, with its original licenses.
Local adaptations remove Node filesystem/RPC loading, inject the bundled
lexicon/tokenizer data, and use the ONNX BART fallback. POS tagging uses
`compromise`, not spaCy's statistical tagger; do not claim full Python/spaCy
heteronym or stress parity.

## Platform loading and updates

- Mobile: bundled gzip via Expo Asset; public model files under the private
  Documents `speech-models/nano` directory. Temporary WAVs live in Cache and are
  removed after playback/stop. The old validated acoustic cache can be migrated.
- Web/Electron: a dedicated worker owns inference. Its private public-asset
  Cache Storage namespace holds verified models, voices, frontend, and the
  pinned ORT 1.24.3 WASM binary. It never caches input text or generated audio.
  If Cache Storage is unavailable/full, verified assets stay in worker memory
  for session-only playback; durable offline availability cannot be promised.
- The WASM JS factory is embedded by `onnxruntime-web/wasm`; the binary is
  supplied via `env.wasm.wasmBinary`. Keep the WASM integrity descriptor in
  `apps/web/src/services/nanoSpeechAssets.ts` aligned with the exact package
  version. The large binary is excluded only from the normal PWA precache;
  its preparation cache is owned by Nano.

The admitted app shell prepares assets automatically on any connection while
open. Learning Settings represents the complete asset set as one compact,
neutral indented subrow below the voice row, with icon-only Download/Retry
controls and aggregate progress. Keep accessible action labels, not text buttons. It is visually secondary, not a full-height Settings item. Downloaded
status is passive; there is no status accessory, details popup, bottom sheet or
completion notice. A single device-local job
checks and reuses complete files; unsuccessful partial files can restart. All
three graphs and the complete frontend/voice pack are cached before file-ready
status, including the unseen-word fallback. Browser preparation also includes
the WASM binary; native English data is bundled. Browser cache failures are
labelled session-only rather than persisted downloads.

File preparation is separate from inference. Playback reads prepared assets only
and never silently downloads missing models. An eligible, visible text reader
can silently warm the Web worker or the native acoustic session after entry;
elsewhere initialization waits for playback. Native English-table construction
stays on demand. The BART sessions initialize only on the first dictionary miss.
Automatic pronunciation skips incomplete preparation, and completing a download
must not play an old selection. Closing/reopening rechecks actual files, not an
account-synced or persisted readiness flag. OS-suspended/terminated continuation
is not guaranteed; ordinary app updates reuse files, uninstall normally removes
the private model directory.

Model weights, frontend content, phoneme vocabulary and voice styles must be
updated together.
Changing the acoustic revision alone is not a supported model upgrade.
