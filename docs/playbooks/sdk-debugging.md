---
name: SDK Debugging
description: Lessons learned and diagnostic steps for debugging third-party SDK integration issues.
---

# Third-Party SDK Debugging: Lessons Learned

> **When to use**: Diagnose failed third-party SDK calls.

## Case Background

**Problem**: Deepgram TTS/STT calls failed despite multiple attempted fixes.

**Root cause**: The installed Deepgram SDK was **v5.3.0**, but MCP documentation and online resources mostly described the v3/v4 API. As a result:

1. `from deepgram import SpeakOptions` failed because that class does not exist in v5.
2. `speak.rest.v("1").save()` had a different method signature.
3. `listen.rest.v("1").transcribe_file()` used a different argument format.

## Solution

Remove the SDK and call the REST API directly with `httpx`.

## Diagnostic Checklist

1. **Check the SDK version**

   ```bash
   uv pip show <package-name>
   ```

2. **Compare documentation versions**
   - Confirm which SDK version the online documentation describes.
   - Check the changelog for breaking changes.

3. **Verify import paths**

   ```python
   import <package>
   print(dir(<package>))  # Inspect available classes and functions
   ```

4. **Consider the raw API as an alternative**
   - When an SDK repeatedly causes problems, direct REST API calls can be more reliable.
   - See [Voice Integrations](./voice-integrations.md).

## Lessons Learned

> When a third-party SDK repeatedly causes problems, consider calling its REST API directly.
