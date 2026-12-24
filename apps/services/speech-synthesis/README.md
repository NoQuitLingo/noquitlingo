# Speech Synthesis Workers

This directory owns NoQuitLingo's independently deployable speech-synthesis
workers. The main backend talks to every worker through the same versioned HTTP
protocol; model and CUDA dependencies stay outside the backend and standard
Desktop sidecar.

The maintained runtime set is:

| Profile       | Engine ID             | Host port | Runtime behavior                                                                    |
| ------------- | --------------------- | --------: | ----------------------------------------------------------------------------------- |
| `cosyvoice3`  | `cosyvoice3`          |      8021 | Incremental PCM (`auto`), complete WAV, reference voice, instruction, speaking rate |
| `indextts2_5` | `indextts2_5`         |      8022 | Incremental PCM (`auto`), complete WAV, reference voice, speaking rate              |
| `qwen3_tts`   | `qwen3_tts_0_6b_base` |      8023 | Complete WAV response, reference voice                                              |

Start only one GPU worker at a time on an ordinary consumer GPU. Each worker
uses execution concurrency `1` and rejects excess work with `429`.

## Model supply chain

`models.lock.json` is the source of truth for engine commits, model revisions,
auxiliary IndexTTS files, and the shared reference recording. Never replace a
pinned revision with a branch name such as `main`.

Weights are deliberately external to the repository and are owned by the
Worker operator, not by the NoQuitLingo product configuration. Prepare one
models directory outside the Git checkout with this layout:

```text
<SPEECH_SYNTHESIS_MODELS_DIR>/
  cosyvoice3/
      Fun-CosyVoice3-0.5B-2512/
  indextts2_5/
      IndexTTS-2.5/
        hf_cache/
          w2v-bert-2.0/
            config.json
            model.safetensors
            preprocessor_config.json
          bigvgan/
            config.json
            bigvgan_generator.pt
          campplus_cn_common.bin
          semantic_codec_model.safetensors
  qwen3_tts/
      Qwen3-TTS-12Hz-0.6B-Base/
  references/
      zero_shot_prompt.wav
```

The Compose file mounts that directory at `/models:ro`. Local upstream source
checkouts are optional development material and are neither part of this
runtime layout nor mounted/imported by a worker image. The workers enable
`HF_HUB_OFFLINE=1` plus `TRANSFORMERS_OFFLINE=1`. A worker must fail at startup
when an artifact is missing; it must not download into the mounted model tree.

### Download or resume

`hf download` is resumable, so rerunning a command against the same exact
`--local-dir` is supported. A relative `--local-dir=checkpoints` also works at
the CLI level, but it is not the layout expected by this compose file. On this
Windows host, use:

```powershell
$modelsRoot = "C:\work\lumoralingo-runtime\speech-synthesis\models"

hf download FunAudioLLM/Fun-CosyVoice3-0.5B-2512 `
  --revision 29e01c4e8d000f4bcd70751be16fa94bf3d85a18 `
  --local-dir "$modelsRoot\cosyvoice3\Fun-CosyVoice3-0.5B-2512"

hf download IndexTeam/IndexTTS-2.5 `
  --revision c39ce5ba981572cb187443877ff559dfb246ce63 `
  --exclude conformer_shaw.pt `
  --local-dir "$modelsRoot\indextts2_5\IndexTTS-2.5"

hf download Qwen/Qwen3-TTS-12Hz-0.6B-Base `
  --revision 5d83992436eae1d760afd27aff78a71d676296fc `
  --local-dir "$modelsRoot\qwen3_tts\Qwen3-TTS-12Hz-0.6B-Base"
```

IndexTTS also needs four upstream auxiliary repositories. Install their files
at the exact targets recorded in `models.lock.json`:

```powershell
$indexRoot = "$modelsRoot\indextts2_5\IndexTTS-2.5"

hf download facebook/w2v-bert-2.0 `
  model.safetensors config.json preprocessor_config.json `
  --revision da985ba0987f70aaeb84a80f2851cfac8c697a7b `
  --local-dir "$indexRoot\hf_cache\w2v-bert-2.0"

hf download funasr/campplus campplus_cn_common.bin `
  --revision e4b6ede7ce16997aff4ae69fbca1f0175e2afede `
  --local-dir "$indexRoot\hf_cache"

hf download nvidia/bigvgan_v2_22khz_80band_256x `
  config.json bigvgan_generator.pt `
  --revision 633ff708ed5b74903e86ff1298cf4a98e921c513 `
  --local-dir "$indexRoot\hf_cache\bigvgan"

$maskStage = "$modelsRoot\.downloads\MaskGCT"
hf download amphion/MaskGCT semantic_codec/model.safetensors `
  --revision 265c6cef07625665d0c28d2faafb1415562379dc `
  --local-dir $maskStage
Move-Item `
  -LiteralPath "$maskStage\semantic_codec\model.safetensors" `
  -Destination "$indexRoot\hf_cache\semantic_codec_model.safetensors" `
  -Force
Remove-Item -LiteralPath $maskStage -Recurse -Force
```

Install the pinned shared reference clip and verify its digest:

```powershell
New-Item -ItemType Directory -Force "$modelsRoot\references" | Out-Null
Invoke-WebRequest `
  "https://raw.githubusercontent.com/FunAudioLLM/CosyVoice/074ca6dc9e80a2f424f1f74b48bdd7d3fea531cc/asset/zero_shot_prompt.wav" `
  -OutFile "$modelsRoot\references\zero_shot_prompt.wav"
(Get-FileHash "$modelsRoot\references\zero_shot_prompt.wav" -Algorithm SHA256).Hash.ToLower()
```

The expected reference digest is
`c7b31d6dbe7cc6a716dded00550db5b50940bf209e424e4ad207b12e657c8ff6`.
IndexTTS auxiliary sizes and digests are all recorded in `models.lock.json`.
The lock also records a content manifest digest for every complete main-model
tree (relative path + size + per-file SHA-256; `.cache` metadata excluded).
Verify an installed root after download or transfer with:

```powershell
uv run python apps/services/speech-synthesis/verify_model_installation.py `
  --models-dir $modelsRoot
```

Do not retain `.incomplete` files, a MaskGCT staging copy, or
`hf_cache/w2v-bert-2.0/conformer_shaw.pt`. The pinned IndexTTS runtime loads
`model.safetensors`; keeping `conformer_shaw.pt` duplicates roughly 2.17 GiB.

## Run a real worker

Docker Desktop must expose an NVIDIA GPU to Linux containers. Copy the Worker
operator template to an ignored environment file, then add the shared key:

```powershell
Copy-Item apps/services/speech-synthesis/.env.example `
  apps/services/speech-synthesis/.env
```

```env
SPEECH_SYNTHESIS_MODELS_DIR=C:/work/lumoralingo-runtime/speech-synthesis/models
SPEECH_SYNTHESIS_WORKER_API_KEY=replace-with-a-random-secret
```

The product backend is configured independently through its root `.env` with
`SPEECH_SYNTHESIS_PROVIDER=worker`, the Worker URL, the same key, and expected
engine ID. Users connecting to a prepared Worker never need its model path.

Generate the secret once with
`uv run python -c "import secrets; print(secrets.token_hex(32))"`; do not commit
the resulting `.env`. From the repository root, start exactly one profile:

```powershell
# Choose exactly one profile/service pair.
docker compose --env-file apps/services/speech-synthesis/.env `
  -f apps/services/speech-synthesis/compose.gpu.yml `
  --profile cosyvoice3 up -d --build cosyvoice3
```

The other valid profile/service pairs are `indextts2_5` / `indextts2_5` and
`qwen3_tts` / `qwen3_tts`.

Readiness is authenticated when a key is configured:

```powershell
$workerKey = "replace-with-the-same-secret-from-.env"
Invoke-RestMethod `
  -Headers @{ Authorization = "Bearer $workerKey" } `
  http://127.0.0.1:8021/readyz
```

With the product backend configured for this Worker, clients continue to call only the authenticated
`POST /api/speech-synthesis`. For IndexTTS use port `8022` and engine
`indextts2_5`; for Qwen use port `8023` and engine
`qwen3_tts_0_6b_base`.

Stop and remove all speech-worker containers without deleting images or model
weights:

```powershell
docker compose --env-file apps/services/speech-synthesis/.env `
  -f apps/services/speech-synthesis/compose.gpu.yml `
  --profile cosyvoice3 --profile indextts2_5 --profile qwen3_tts down
```

## Benchmark

`benchmark_workers.py` waits for authenticated readiness, runs the shared
Mandarin/English/mixed corpus, saves WAV samples, and writes one JSON report.
Capture the monotonic timestamp immediately before container startup if a real
cold-start measurement is required:

```powershell
$workerKey = "replace-with-the-same-secret-from-.env"
$started = uv run python -c "import time; print(time.monotonic())"
docker compose --env-file apps/services/speech-synthesis/.env `
  -f apps/services/speech-synthesis/compose.gpu.yml `
  --profile cosyvoice3 up -d --no-build cosyvoice3
uv run python apps/services/speech-synthesis/benchmark_workers.py `
  --url http://127.0.0.1:8021 `
  --api-key $workerKey `
  --repetitions 2 `
  --environment-note "NVIDIA GeForce RTX 2080 Ti; one request at a time" `
  --worker-started-monotonic $started
```

By default, generated WAV files and JSON are written under
`.local/benchmarks/runs/speech-synthesis/<YYYY-MM-DD>/<engine-id>/`. The root
`.local/` tree is intentionally ignored by Git. Pass `--output-dir` only when
the run must be redirected to another local disk.

`--environment-note` must describe the machine that actually ran the command;
omit it when the hardware/runtime is unknown. The benchmark never guesses a
GPU model.

Machine-specific evaluation notes, generated audio, and raw JSON all stay in
the ignored local benchmark run directory; they are not committed to Git.

## Protocol and tests

Every worker exposes:

- authenticated `GET /readyz` with protocol, engine, model, and capabilities;
- authenticated `POST /v1/synthesize` with multipart JSON `request` and
  optional `reference_audio`;
- stable pre-stream `{ "error": { "code", "message" } }` failures;
- bounded capacity with `429` and `Retry-After`;
- cancellation-safe streaming cleanup.

The shared host is under `worker_common/`. Model workers may import it, but may
not import application routers or business services. The integration suite
runs the shared protocol conformance harness against each worker's real
metadata and host with an injected dependency-light engine, then separately
tests every real model adapter's upstream argument mapping. Run it with:

```powershell
uv run pytest tests/integration/test_speech_synthesis_model_workers.py -q
```

The real Uvicorn process-boundary check belongs to the E2E/process layer and
remains excluded from the default backend gate:

```powershell
uv run pytest tests/e2e/test_model_worker_process_boundary.py -q
```

Neither suite loads the multi-gigabyte checkpoints. Real checkpoint inference,
controls, streaming/cancellation, and the authenticated product path were run
on the target GPU. Machine-specific evidence is retained locally at
`.local/benchmarks/runs/speech-synthesis/<YYYY-MM-DD>/evaluation.md`.

The fake worker remains the protocol reference for backend development:

```powershell
$env:SPEECH_SYNTHESIS_WORKER_API_KEY = "dev-worker-key"
uv run uvicorn fake_worker.app:app `
  --app-dir apps/services/speech-synthesis `
  --host 127.0.0.1 `
  --port 8020
```

## License gates

- CosyVoice 3 and Qwen3-TTS model cards declare Apache-2.0.
- IndexTTS-2.5 ships the bilibili Model Use License Agreement. Development and
  evaluation are allowed only under its terms; production enablement requires
  an explicit product/legal review of the pinned license. In particular, read
  its additional-license threshold, downstream notice obligations, and use
  restrictions rather than treating it as Apache-2.0.

This runbook is operational guidance, not legal advice.
