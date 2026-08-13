FROM nvidia/cuda:12.8.0-cudnn-runtime-ubuntu22.04

ARG INDEXTTS_REVISION=a371df7d0746a0ae7fdf075798b6b04e34a0132e
ENV DEBIAN_FRONTEND=noninteractive \
    PIP_DEFAULT_TIMEOUT=120 \
    PIP_RETRIES=10 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/opt/worker:/opt/engines/index-tts \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_HTTP_TIMEOUT=120 \
    UV_HTTP_RETRIES=10

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates ffmpeg git libsndfile1 python3.10 \
      python3-pip python3.10-dev sox \
    && rm -rf /var/lib/apt/lists/*
RUN python3.10 -m pip install --no-cache-dir uv==0.8.14
RUN git clone --filter=blob:none https://github.com/index-tts/index-tts.git /opt/engines/index-tts \
    && git -C /opt/engines/index-tts checkout "${INDEXTTS_REVISION}" \
    && cd /opt/engines/index-tts \
    && uv sync --frozen --no-dev --no-extra webui --no-extra deepspeed \
       --no-extra accel --no-extra torch_compile
RUN uv pip install --python /opt/venv/bin/python --no-cache \
      fastapi==0.115.6 pydantic==2.10.6 python-multipart==0.0.20 \
      uvicorn==0.34.0

COPY apps/services/speech-synthesis /opt/worker
EXPOSE 8022
CMD ["/opt/venv/bin/python", "-m", "uvicorn", "indextts2_5.app:app", "--host", "0.0.0.0", "--port", "8022"]
