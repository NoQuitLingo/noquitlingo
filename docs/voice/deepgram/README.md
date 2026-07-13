# Deepgram Integration References

The current LumoraLingo source tree does not vendor copies of Deepgram
documentation. Use the provider-maintained references below so endpoint,
model, and authentication details stay current.

Last verified: 2026-07-12.

## Official documentation

- [Documentation home](https://developers.deepgram.com/)
- [Speech-to-text overview](https://developers.deepgram.com/docs/stt/getting-started)
- [Live speech-to-text API reference](https://developers.deepgram.com/reference/speech-to-text/listen-streaming)
- [Pre-recorded speech-to-text API reference](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded)
- [Text-to-speech overview](https://developers.deepgram.com/docs/text-to-speech)
- [Single-request text-to-speech API reference](https://developers.deepgram.com/reference/text-to-speech/speak-request)
- [Streaming text-to-speech API reference](https://developers.deepgram.com/reference/text-to-speech/speak-streaming)
- [Voice Agent guide](https://developers.deepgram.com/docs/voice-agent)
- [Machine-readable documentation index](https://developers.deepgram.com/llms.txt)
- [Terms of use](https://deepgram.com/terms)

## Repository integration

LumoraLingo integrates with Deepgram through raw HTTP and WebSocket calls. See
the [voice integration playbook](../../playbooks/voice-integrations.md), the
[Deepgram API routers](../../../app/api/routers/voice_interfaces/deepgram/),
and the [Voice Agent function definitions](../../../app/services/ai_tools/agent_functions.py).

Keep provider credentials on the backend and never commit API keys. Deepgram
is a third-party service governed by its own terms.
