# Self-host first-run guidance

**Status: Implemented in Runtime `1.0.19`.** The [host CLI](../../deploy/self-host/lumora) is the source of the terminal copy. Run `sudo lumora guide` to see it offline. The [Self-host README](../../deploy/self-host/README.md#ai-setup) and [environment playbook](../playbooks/environment-configuration.md) cover installation and provider details.

## Decisions

- Preserve the verified server address and first-admin instructions. Show the examples once after a successful interactive first install, including a completed connection retry or skipped admin setup. Do not add prompts to installs or print the guide during updates or recovery.
- Explain five capabilities before showing configuration: Text AI, Live Assistant, Podcast Clip & Transcription, Podcast Subtitles, and Dictation. Group the settings into Text AI, Live Assistant, and Speech Recognition.
- Keep all three groups optional. Show OpenAI and Gemini individually and together, and use a region-neutral workspace placeholder for speech recognition. Remind operators about provider charges and client permissions.
- Use the actual operator-owned configuration path without inspecting its contents. Keep the [Runtime template](../../deploy/self-host/.env.example) opt-in and preserve existing installations. Recreate the App only if the operator changes the settings.
