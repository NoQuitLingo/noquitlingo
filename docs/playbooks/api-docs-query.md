---
name: API Docs Query
description: Local CLI tool for querying offline API documentation for ElevenLabs and Deepgram.
---

# API Documentation Query Tool

> **When to use**: Look up offline API documentation for ElevenLabs or Deepgram.

This local CLI queries offline API documentation without requiring you to browse the files manually.

## Usage

```bash
# General syntax
uv run python scripts/analyze_voice_api.py [query] [options]
```

## Examples

```bash
# 0. Get the API index in compact form
# List all available endpoints
uv run python scripts/analyze_voice_api.py --compact

# 1. Search for endpoints related to "websocket"
uv run python scripts/analyze_voice_api.py "websocket"

# 2. List all ElevenLabs endpoints
uv run python scripts/analyze_voice_api.py --provider elevenlabs

# 3. Get the detailed YAML specification for a particular endpoint
uv run python scripts/analyze_voice_api.py "/v1/speak" --details
```

## Options

| Option           | Description                                 |
| ---------------- | ------------------------------------------- |
| `query`          | Search term (path, summary, or description) |
| `-p, --provider` | Filter by provider (elevenlabs, deepgram)   |
| `-m, --method`   | Filter by HTTP method (GET, POST)           |
| `-d, --details`  | Show the full OpenAPI specification         |
| `--compact`      | Use the compact index format                |
