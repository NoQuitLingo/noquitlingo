# Self-host first-run guidance

**Status: Draft.** Proposed copy for the [host CLI](../../deploy/self-host/lumora), not an installed feature. Show it once after a successful first installation and any first-admin prompt. Keep the sign-in URL and admin instructions intact. Do not require provider keys or add a setup wizard.

## Proposed terminal output

```text
✓ LumoraLingo is ready!

You can start reading, listening to podcasts and audiobooks,
and reviewing vocabulary without any AI API keys.

────────────────────────────────────────────────────────────
  Optional AI Features
────────────────────────────────────────────────────────────

  1. Text AI
     Explain words and phrases, simplify sentences, and
     answer follow-up questions.

     Providers: OpenAI, DeepSeek, Qwen, and compatible APIs
     Configure: LLM_PRIMARY_BASE_URL
                LLM_PRIMARY_API_KEY
                LLM_PRIMARY_MODEL

  2. Live Assistant
     Have real-time voice conversations with AI.

     Providers: OpenAI Realtime, GPT-Live, or Gemini Live
     Configure: OPENAI_API_KEY or GEMINI_API_KEY
                LIVE_ASSISTANT_ENABLED_MODELS

  3. Podcast Clip & Transcription
     Clip: Transcribe the last 15 seconds of playback.
     Transcription: Generate full-episode transcripts
     for intensive listening.

     Clip: Alibaba Cloud or Deepgram
     Full episode: Alibaba Cloud, a worker, or a local engine
     Features: clip,podcast_transcription

  4. Podcast Subtitles
     Show live captions and synchronize existing subtitles
     with the audio.

     Live CC: Alibaba Cloud, iFLYTEK, or local Voxtral
     Alignment: Alibaba Cloud Fun-ASR Realtime
     Features: live_cc,podcast_alignment

────────────────────────────────────────────────────────────
  Configuration
────────────────────────────────────────────────────────────

  Edit your configuration:
    sudoedit /opt/lumoralingo/shared/.env

  Example for sections 3 and 4, plus dictation:
    ASR_MAIN_PROVIDER=aliyun
    ASR_MAIN_WORKSPACE_HOST=example-workspace.cn-beijing.maas.aliyuncs.com
    ASR_MAIN_API_KEY='<workspace-key>'
    ASR_MAIN_FEATURES=live_cc,podcast_alignment,dictation,clip,podcast_transcription

  Replace the hostname and key. Keep only the features you need.

  Apply changes:
    sudo lumora compose up -d --no-build --no-deps --force-recreate app

  Full configuration guide:
    <configuration-guide-url>

  Cloud providers may charge for usage.
```

## Full configuration guide

For each feature, show what it does, supported providers, where to get credentials, a copy-paste example, any client opt-in, and one way to verify it. Explain what leaves the device, potential costs, and local alternatives where available.

- **Text AI:** Chat Completions examples for multiple providers, optional fallback, and which destinations support phrase and library permissions. Protocol compatibility alone does not enable every feature.
- **Live Assistant:** OpenAI and Gemini examples, the model list, GPT-Live's additional backend model access, and **Settings → Beta features → Live Assistant**. Text AI credentials do not enable voice calls.
- **Podcast Clip:** Short audio transcription without a full transcript. Asking questions about the result also needs Text AI. Link to [moving Clip to Deepgram](../playbooks/environment-configuration.md#podcast-clip-transcription) and [other speech providers](../playbooks/environment-configuration.md#other-speech-recognition-providers).
- **Full episodes:** Cloud and self-hosted transcription, mobile publisher URLs versus audio uploads, connected Desktop's local default, and studying existing transcripts on Web.
- **Podcast subtitles:** Live CC and tap-to-align share the **Podcast subtitles** permission. Alignment needs an existing transcript and its own enabled recognition route. It does not start Live CC.
- **Other options:** Dictation, additional read-aloud voices, audiobook transcription, OCR, dictionary resources, Podcast Index, advanced settings, and troubleshooting.

## Before publishing

Replace the guide URL, use the actual operator-owned environment path, and check the example names against the [self-host template](../../deploy/self-host/.env.example). Include Live Assistant settings in the template. Never print credentials. Explain why recreating the App is necessary, then verify with `sudo lumora status`.

References: [Self-host installation](../../deploy/self-host/README.md), [environment configuration](../playbooks/environment-configuration.md), [voice integrations](../playbooks/voice-integrations.md), and [podcast transcription](../playbooks/podcast-transcription-deployment-modes.md).
