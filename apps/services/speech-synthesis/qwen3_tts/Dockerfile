FROM nvidia/cuda:12.8.0-cudnn-runtime-ubuntu22.04

ARG QWEN3_TTS_REVISION=022e286b98fbec7e1e916cb940cdf532cd9f488e
ENV DEBIAN_FRONTEND=noninteractive \
    PIP_DEFAULT_TIMEOUT=120 \
    PIP_RETRIES=10 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/opt/worker:/opt/engines/Qwen3-TTS

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates ffmpeg git libsox-fmt-all python3 python3-pip sox \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m pip install --no-cache-dir \
      torch==2.8.0 torchaudio==2.8.0 \
      --index-url https://download.pytorch.org/whl/cu128
RUN git clone --filter=blob:none https://github.com/QwenLM/Qwen3-TTS.git /opt/engines/Qwen3-TTS \
    && git -C /opt/engines/Qwen3-TTS checkout "${QWEN3_TTS_REVISION}" \
    && test "$(git -C /opt/engines/Qwen3-TTS rev-parse HEAD)" = "${QWEN3_TTS_REVISION}"
RUN python3 -m pip install --no-cache-dir numpy==2.2.6 \
    && python3 -m pip install --no-cache-dir \
       accelerate==1.12.0 einops==0.8.2 librosa==0.11.0 \
       onnxruntime==1.23.2 soundfile==0.14.0 \
       transformers==4.57.3 \
    && python3 -m pip install --no-cache-dir --no-build-isolation sox==1.5.0
RUN python3 -m pip install --no-cache-dir \
      fastapi==0.115.6 pydantic==2.10.6 python-multipart==0.0.20 \
      uvicorn==0.34.0

COPY apps/services/speech-synthesis /opt/worker
EXPOSE 8023
CMD ["python3", "-m", "uvicorn", "qwen3_tts.app:app", "--host", "0.0.0.0", "--port", "8023"]
