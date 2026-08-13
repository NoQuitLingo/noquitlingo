FROM pytorch/pytorch:2.3.1-cuda12.1-cudnn8-runtime

ARG COSYVOICE_REVISION=074ca6dc9e80a2f424f1f74b48bdd7d3fea531cc
ENV DEBIAN_FRONTEND=noninteractive \
    PIP_DEFAULT_TIMEOUT=120 \
    PIP_RETRIES=10 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/opt/worker:/opt/engines/CosyVoice:/opt/engines/CosyVoice/third_party/Matcha-TTS \
    LD_LIBRARY_PATH=/opt/conda/lib/python3.10/site-packages/nvidia/cudnn/lib:/opt/conda/lib:/opt/conda/lib/python3.10/site-packages/torch/lib:/usr/local/nvidia/lib:/usr/local/nvidia/lib64

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates ffmpeg git git-lfs libsndfile1 sox \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --filter=blob:none --recurse-submodules https://github.com/FunAudioLLM/CosyVoice.git /opt/engines/CosyVoice \
    && git -C /opt/engines/CosyVoice checkout "${COSYVOICE_REVISION}" \
    && git -C /opt/engines/CosyVoice submodule update --init --recursive
ARG WETEXT_REVISION=b04bc07588601f7619b20efbb01cd1fa7278ccbc
RUN git clone --filter=blob:none https://www.modelscope.cn/pengzhendong/wetext.git /opt/resources/wetext \
    && git -C /opt/resources/wetext checkout "${WETEXT_REVISION}" \
    && git -C /opt/resources/wetext lfs pull \
    && test -s /opt/resources/wetext/zh/tn/tagger.fst \
    && test -s /opt/resources/wetext/en/tn/verbalizer.fst
RUN python -m pip install --no-cache-dir \
      conformer==0.3.2 diffusers==0.29.0 hydra-core==1.3.2 \
      gdown==5.1.0 HyperPyYAML==1.2.3 inflect==7.3.1 librosa==0.10.2 \
      lightning==2.2.4 matplotlib==3.7.5 modelscope==1.20.0 \
      networkx==3.1 numpy==1.26.4 omegaconf==2.3.0 onnx==1.16.0 \
      onnxruntime-gpu==1.19.2 protobuf==4.25 pyarrow==18.1.0 \
      pydantic==2.7.0 pytorch-lightning==2.2.4 pyworld==0.3.4 \
      rich==13.7.1 soundfile==0.12.1 tensorboard==2.14.0 \
      transformers==4.51.3 x-transformers==2.11.24 wetext==0.0.4 \
      wget==3.2 fastapi==0.115.6 python-multipart==0.0.20 uvicorn==0.30.0
RUN python -m pip install --no-cache-dir --no-deps \
      nvidia-cudnn-cu12==9.1.0.70
RUN python -m pip install --no-cache-dir --no-build-isolation \
      openai-whisper==20231117

COPY apps/services/speech-synthesis /opt/worker
EXPOSE 8021
CMD ["python", "-m", "uvicorn", "cosyvoice3.app:app", "--host", "0.0.0.0", "--port", "8021"]
