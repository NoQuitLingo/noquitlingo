# vLLM Voxtral Realtime On WSL2

This playbook records the working setup for running `mistralai/Voxtral-Mini-4B-Realtime-2602` with vLLM on WSL2 using `uv`.

The tested machine used an RTX 2080 Ti. This GPU has compute capability 7.5, so it cannot use BF16 or FlashAttention 2. Use `float16` and force Triton attention.

## Working Command

From WSL inside the project venv:

```bash
cd ~/desktop/github/vllm/vllm-mistral-realtime-3b-test
source .venv/bin/activate

export NVRTC_DIR="$(python - <<'PY'
import site, pathlib
for root in site.getsitepackages():
    for f in pathlib.Path(root).rglob("libnvrtc-builtins.so.13.0"):
        print(f.parent)
        raise SystemExit
raise SystemExit("libnvrtc-builtins.so.13.0 not found")
PY
)"

export TORCH_LIB_DIR="$(python - <<'PY'
import torch, pathlib
print(pathlib.Path(torch.__file__).parent / "lib")
PY
)"

export LD_LIBRARY_PATH="$NVRTC_DIR:$TORCH_LIB_DIR"

vllm serve mistralai/Voxtral-Mini-4B-Realtime-2602 \
  --dtype float16 \
  --max-model-len 4096 \
  --max-num-seqs 1 \
  --gpu-memory-utilization 0.80 \
  --attention-backend TRITON_ATTN \
  --compilation_config '{"cudagraph_mode": "PIECEWISE"}'
```

## Driver Check

WSL uses the Windows NVIDIA driver. Check Windows first:

```powershell
nvidia-smi
```

For CUDA 13 PyTorch/vLLM wheels, the Windows output should report CUDA 13.x. After updating the Windows driver, restart WSL:

```powershell
wsl --shutdown
```

Then reopen WSL and verify:

```bash
nvidia-smi
```

## Python CUDA Sanity Check

Before testing vLLM, plain PyTorch CUDA must work:

```bash
cd ~/desktop/github/vllm/vllm-mistral-realtime-3b-test
source .venv/bin/activate
unset LD_LIBRARY_PATH

python - <<'PY'
import torch
print("torch:", torch.__version__)
print("torch cuda:", torch.version.cuda)
print("available:", torch.cuda.is_available())
print("device:", torch.cuda.get_device_name(0))
x = torch.ones((1,), device="cuda")
print("tensor:", x)
PY
```

If this segfaults, repair the Python CUDA package set before running vLLM.

## Repair Package Set

Use `uv` inside the venv:

```bash
cd ~/desktop/github/vllm/vllm-mistral-realtime-3b-test
source .venv/bin/activate
unset LD_LIBRARY_PATH

uv pip uninstall -y torch torchvision torchaudio triton vllm flashinfer flashinfer-python flashinfer_python nvidia-cuda-runtime nvidia-cuda-nvrtc
uv pip install --reinstall torch vllm
```

If vLLM later reports missing NVRTC builtins, install the renamed NVRTC package:

```bash
uv pip install --reinstall nvidia-cuda-nvrtc
```

## Locate CUDA Runtime Files

Use this to inspect what is installed in the venv:

```bash
python - <<'PY'
import site, pathlib, importlib.metadata as md

print("packages:")
for name in ["torch", "vllm", "triton", "nvidia-cuda-nvrtc", "nvidia-cuda-runtime", "nvidia-cuda-nvrtc-cu13", "nvidia-cuda-runtime-cu13"]:
    try:
        print(name, md.version(name))
    except md.PackageNotFoundError:
        print(name, "NOT INSTALLED")

print("\nCUDA libs:")
for root in site.getsitepackages():
    root = pathlib.Path(root)
    for pattern in ["libnvrtc.so*", "libnvrtc-builtins.so*", "libcudart.so*"]:
        for f in root.rglob(pattern):
            print(f)
PY
```

## Realtime Timestamp Approximation

Voxtral realtime does not directly return precise per-word timestamps. The model can expose timing through the position of the `[STREAMING_WORD]` token, which marks the end of an emitted word group in the streaming token timeline.

One streaming token/frame represents `80ms` of audio time. To approximate the end timestamp for an emission group:

```text
delay_frames = transcription_delay_ms / 80
end_frame = streaming_word_token_index - delay_frames
end_time_seconds = end_frame * 0.08
```

Example with the recommended `480ms` transcription delay:

```text
delay_frames = 480 / 80 = 6
streaming_word_token_index = 37
end_frame = 37 - 6 = 31
end_time_seconds = 31 * 0.08 = 2.48s
```

If consecutive `[STREAMING_WORD]` markers appear at indices `37` and `49`, their approximate group end times are:

```text
first_end = (37 - 6) * 0.08 = 2.48s
second_end = (49 - 6) * 0.08 = 3.44s
```

The second emitted text group can be treated as roughly spanning `2.48s` to `3.44s`.

This is group-level timing, not exact per-word alignment. If the serving API only returns `transcription.delta` text without token indices or `[STREAMING_WORD]` positions, a browser client cannot compute these timestamps by itself; vLLM or a server-side debug/metadata mode must expose the token positions.

## Failure Signatures

### `libcudart.so.13: cannot open shared object file`

The installed `vllm` extension was linked against CUDA 13, but CUDA 13 runtime libraries were not visible. Check package versions and driver support.

### `The NVIDIA driver on your system is too old`

PyTorch CUDA 13 is installed, but the Windows/WSL driver only supports CUDA 12.x. Update the Windows NVIDIA driver, then run `wsl --shutdown`.

### `Unknown vLLM environment variable detected: VLLM_ATTENTION_BACKEND`

This vLLM version ignores the old `VLLM_ATTENTION_BACKEND` env var. Use the CLI flag instead:

```bash
--attention-backend TRITON_ATTN
```

### `FlashInferBackend is not yet supported`

vLLM selected FlashInfer, but Voxtral realtime's Whisper block-pooling path did not support that backend in this version. Force Triton attention with `--attention-backend TRITON_ATTN`.

### `FA2 is only supported on devices with compute capability >= 8`

The RTX 2080 Ti is compute capability 7.5. This warning is expected. Use `--dtype float16`; do not rely on BF16 or FA2.

### `failed to open libnvrtc-builtins.so.13.0`

Install `nvidia-cuda-nvrtc`, locate `libnvrtc-builtins.so.13.0`, and set `LD_LIBRARY_PATH` to include only the NVRTC lib directory plus `torch/lib`.

Avoid adding `nvidia/cuda_runtime/lib` to `LD_LIBRARY_PATH` unless there is a specific need; mixing runtime libraries caused PyTorch CUDA segfaults during debugging.
