# app Directory Tree and File Responsibilities

## File Count Command

```bash
python -c "import os; print(sum(len(files) for root, dirs, files in os.walk('app') if os.path.basename(root) != '__pycache__'))"
```

## Directory Tree

```text
app/
|-- api/
|   |-- deps/
|   |   |-- __init__.py
|   |   `-- auth.py
|   |-- routers/
|   |   |-- ai_tools/
|   |   |   |-- __init__.py
|   |   |   |-- context_router.py
|   |   |   |-- images.py
|   |   |   |-- inspect.py
|   |   |   `-- voice_practice.py
|   |   |-- aui/
|   |   |   |-- __init__.py
|   |   |   |-- aui_debug.py
|   |   |   |-- aui_input.py
|   |   |   `-- aui_websocket.py
|   |   |-- content_interfaces/
|   |   |   |-- __init__.py
|   |   |   |-- audiobook.py
|   |   |   |-- books.py
|   |   |   |-- content.py
|   |   |   |-- content_annotations.py
|   |   |   |-- content_notes.py
|   |   |   |-- content_bundle.py
|   |   |   |-- content_catalog.py
|   |   |   |-- content_continue.py
|   |   |   |-- content_player.py
|   |   |   |-- content_uploads.py
|   |   |   |-- podcast.py
|   |   |   |-- podcast_common.py
|   |   |   |-- podcast_download_routes.py
|   |   |   |-- podcast_feed_routes.py
|   |   |   |-- podcast_session_routes.py
|   |   |   |-- podcast_transcription_routes.py
|   |   |   |-- reading.py
|   |   |   |-- source_shelf.py
|   |   |   |-- source_subscriptions.py
|   |   |   `-- transcription.py
|   |   |-- core/
|   |   |   |-- __init__.py
|   |   |   |-- auth.py
|   |   |   |-- preview_diagnostics.py
|   |   |   |-- stats.py
|   |   |   `-- verify.py
|   |   |-- learning/
|   |   |   |-- __init__.py
|   |   |   |-- dictionary.py
|   |   |   |-- proficiency.py
|   |   |   |-- reading_review.py
|   |   |   |-- review.py
|   |   |   |-- sentence_study.py
|   |   |   |-- study_basket.py
|   |   |   |-- wordbooks.py
|   |   |   `-- vocabulary.py
|   |   |-- voice_interfaces/
|   |   |   |-- deepgram/
|   |   |   |   |-- __init__.py
|   |   |   |   |-- live_stt.py
|   |   |   |   |-- router.py
|   |   |   |   |-- streaming_tts.py
|   |   |   |   |-- unified_agent.py
|   |   |   |   `-- voice_agent.py
|   |   |   |-- __init__.py
|   |   |   |-- interactive_synthesis.py
|   |   |   |-- realtime_caption.py
|   |   |   |-- realtime_conversation.py
|   |   |   |-- speech_synthesis.py
|   |   |   |-- voice_lab.py
|   |   |   `-- voice_session.py
|   |   `-- __init__.py
|   |-- security/
|   |   |-- __init__.py
|   |   `-- auth_deps.py
|   |-- __init__.py
|   `-- router.py
|-- core/
|   |-- __init__.py
|   |-- db.py
|   `-- utils.py
|-- database/
|   |-- __init__.py
|   |-- core.py
|   |-- performance.py
|   `-- reading.py
|-- models/
|   |-- ai_tools/
|   |   |-- __init__.py
|   |   |-- cache_orm.py
|   |   |-- context_schemas.py
|   |   `-- voice_practice_schemas.py
|   |-- aui/
|   |   |-- __init__.py
|   |   `-- aui_orm.py
|   |-- auth/
|   |   |-- __init__.py
|   |   |-- auth_schemas.py
|   |   `-- user_orm.py
|   |-- content/
|   |   |-- __init__.py
|   |   |-- content_upload_orm.py
|   |   |-- content_upload_schemas.py
|   |   |-- content_annotation_schemas.py
|   |   |-- content_note_schemas.py
|   |   |-- content_orm.py
|   |   |-- content_schemas.py
|   |   |-- podcast_orm.py
|   |   |-- podcast_schemas.py
|   |   |-- source_subscription_schemas.py
|   |   `-- word_example_schemas.py
|   |-- core/
|   |   |-- __init__.py
|   |   |-- preview_diagnostics_schemas.py
|   |   `-- schemas.py
|   |-- dictionary/
|   |   |-- __init__.py
|   |   |-- collins_schemas.py
|   |   `-- ldoce_schemas.py
|   |-- learning/
|   |   |-- __init__.py
|   |   |-- learning_orm.py
|   |   |-- reading_review_orm.py
|   |   |-- reading_review_schemas.py
|   |   |-- review_orm.py
|   |   |-- review_scheduling_orm.py
|   |   |-- review_schemas.py
|   |   |-- sentence_study_schemas.py
|   |   |-- study_basket_schemas.py
|   |   |-- wordbook_schemas.py
|   |   `-- vocabulary_schemas.py
|   |-- orm/
|   |   `-- __init__.py
|   |-- voice/
|   |   |-- __init__.py
|   |   |-- interactive_synthesis_schemas.py
|   |   |-- realtime_caption_schemas.py
|   |   |-- speech_synthesis_schemas.py
|   |   `-- voice_orm.py
|   `-- __init__.py
|-- services/
|   |-- ai_tools/
|   |   |-- __init__.py
|   |   |-- agent_functions.py
|   |   |-- context_service.py
|   |   |-- image_generation.py
|   |   `-- voice_practice_service.py
|   |-- aui/
|   |   |-- demos/
|   |   |   |-- dashboard.py
|   |   |   |-- general.py
|   |   |   `-- interactive.py
|   |   |-- __init__.py
|   |   |-- aui_events.py
|   |   |-- aui_input.py
|   |   |-- aui_schema.py
|   |   |-- renderer.py
|   |   |-- service.py
|   |   |-- story.py
|   |   |-- timing.py
|   |   `-- vocabulary.py
|   |-- content/
|   |   |-- upload/
|   |   |   |-- __init__.py
|   |   |   |-- module.py
|   |   |   |-- store.py
|   |   |   `-- validation.py
|   |   |-- core/
|   |   |   |-- content_annotation_service.py
|   |   |   |-- content_bundle_overlay_service.py
|   |   |   |-- content_note_service.py
|   |   |   `-- reading_bootstrap_service.py
|   |   |-- reading/
|   |   |   |-- content_note_locator_migration.py
|   |   |   `-- epub_unit_migration.py
|   |   |-- __init__.py
|   |   |-- content_feeder.py
|   |   |-- content_service.py
|   |   |-- podcast_service.py
|   |   `-- source_subscription_service.py
|   |-- content_providers/
|   |   |-- audiobook_provider.py
|   |   |-- base.py
|   |   |-- epub_provider.py
|   |   |-- plain_text_provider.py
|   |   |-- podcast_provider.py
|   |   `-- rss_provider.py
|   |-- core/
|   |   |-- __init__.py
|   |   |-- auth.py
|   |   |-- bounded_memory_cache.py
|   |   |-- cache_service.py
|   |   |-- llm.py
|   |   |-- log_collector.py
|   |   |-- observability.py
|   |   |-- prompt_manager.py
|   |   |-- process_isolation.py
|   |   |-- preview_diagnostics_service.py
|   |   |-- runtime_diagnostics.py
|   |   |-- source_id.py
|   |   `-- swr_cache.py
|   |-- dictionary/
|   |   |-- __init__.py
|   |   |-- collins_parser.py
|   |   |-- dictionary.py
|   |   `-- ldoce_parser.py
|   |-- learning/
|   |   |-- __init__.py
|   |   |-- lexical_item.py
|   |   |-- lexical_mastery_service.py
|   |   |-- progress_activity.py
|   |   |-- progress_cursor_service.py
|   |   |-- reading_review_service.py
|   |   |-- review_command_service.py
|   |   |-- review_projection_service.py
|   |   |-- review_scheduling_service.py
|   |   |-- sentence_study_recording_service.py
|   |   |-- sentence_study_service.py
|   |   |-- wordbook_parser.py
|   |   |-- wordbook_settings_service.py
|   |   |-- vocabulary_service.py
|   |   `-- word_list_service.py
|   |-- transcription/
|   |   |-- __init__.py
|   |   |-- aligned_asr_engine.py
|   |   |-- base.py
|   |   |-- faster_whisper_engine.py
|   |   |-- playback_audio_repair.py
|   |   |-- remote.py
|   |   |-- schemas.py
|   |   |-- sensevoice.py
|   |   `-- utils.py
|   |-- voice/
|   |   |-- shared/
|   |   |   |-- __init__.py
|   |   |   |-- audio.py
|   |   |   |-- errors.py
|   |   |   |-- ids.py
|   |   |   |-- profiles.py
|   |   |   |-- runtime.py
|   |   |   `-- telemetry.py
|   |   |-- realtime_caption/
|   |   |   |-- providers/
|   |   |   |   |-- __init__.py
|   |   |   |   |-- _events.py
|   |   |   |   |-- fun_asr.py
|   |   |   |   |-- voxtral.py
|   |   |   |   `-- xfyun.py
|   |   |   |-- __init__.py
|   |   |   |-- configured.py
|   |   |   |-- models.py
|   |   |   |-- module.py
|   |   |   `-- protocol.py
|   |   |-- realtime_conversation/
|   |   |   |-- __init__.py
|   |   |   |-- configured.py
|   |   |   |-- gemini.py
|   |   |   |-- models.py
|   |   |   |-- module.py
|   |   |   `-- protocol.py
|   |   |-- speech_synthesis/
|   |   |   |-- interactive/
|   |   |   |   |-- __init__.py
|   |   |   |   |-- configured.py
|   |   |   |   |-- deepgram_flux.py
|   |   |   |   |-- models.py
|   |   |   |   |-- module.py
|   |   |   |   |-- protocol.py
|   |   |   |   |-- qwen_tts.py
|   |   |   |   |-- registry.py
|   |   |   |   `-- text_queue.py
|   |   |   |-- providers/
|   |   |   |   |-- __init__.py
|   |   |   |   |-- deepgram.py
|   |   |   |   |-- disabled.py
|   |   |   |   |-- edge.py
|   |   |   |   `-- remote_worker.py
|   |   |   |-- __init__.py
|   |   |   |-- base.py
|   |   |   |-- configured.py
|   |   |   |-- errors.py
|   |   |   |-- registry.py
|   |   |   |-- service.py
|   |   |   `-- worker_protocol.py
|   |   |-- __init__.py
|   |   `-- voice_lab.py
|   `-- __init__.py
|-- AGENTS.md
|-- __init__.py
|-- app_factory.py
|-- config.py
|-- main.py
`-- prompts.yaml
```

## File Responsibilities

- `app/AGENTS.md`: Maintains the app directory tree and per-file responsibilities.
- `app/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/deps/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/deps/auth.py`: Provides router-facing compatibility exports/wrappers for authentication dependencies owned by `app/api/security/auth_deps.py`.
- `app/api/router.py`: Aggregates and registers all API subrouters.
- `app/api/routers/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/ai_tools/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/ai_tools/context_router.py`: Handles API routes for this domain.
- `app/api/routers/ai_tools/images.py`: Handles API routes for this domain.
- `app/api/routers/ai_tools/inspect.py`: Handles API routes for this domain.
- `app/api/routers/ai_tools/voice_practice.py`: Handles voice-practice API routes.
- `app/api/routers/aui/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/aui/aui_debug.py`: Handles API routes for this domain.
- `app/api/routers/aui/aui_input.py`: Implements AUI input parsing.
- `app/api/routers/aui/aui_websocket.py`: Handles API routes for this domain.
- `app/api/routers/content_interfaces/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/content_interfaces/audiobook.py`: Handles audiobook API logic.
- `app/api/routers/content_interfaces/books.py`: Handles book and reading-resource endpoints.
- `app/api/routers/content_interfaces/content.py`: Aggregates content-domain routes or service logic.
- `app/api/routers/content_interfaces/content_annotations.py`: Provides PDF highlight-annotation endpoints.
- `app/api/routers/content_interfaces/content_notes.py`: Provides versioned reading-note CRUD, pagination, and optimistic-concurrency endpoints.
- `app/api/routers/content_interfaces/content_bundle.py`: Returns unified content bundle data.
- `app/api/routers/content_interfaces/content_catalog.py`: Returns catalog and unit-list data.
- `app/api/routers/content_interfaces/content_continue.py`: Aggregates mode-specific resume-entry data for Continue Learning.
- `app/api/routers/content_interfaces/content_player.py`: Returns unified player data.
- `app/api/routers/content_interfaces/content_uploads.py`: Maps authenticated learning-content uploads, status, history, and administrator removal to HTTP.
- `app/api/routers/content_interfaces/podcast.py`: Aggregates podcast-domain routing logic.
- `app/api/routers/content_interfaces/podcast_common.py`: Encapsulates shared podcast logic.
- `app/api/routers/content_interfaces/podcast_download_routes.py`: Handles podcast download and proxy endpoints.
- `app/api/routers/content_interfaces/podcast_feed_routes.py`: Handles podcast subscription and episode endpoints.
- `app/api/routers/content_interfaces/podcast_session_routes.py`: Handles podcast progress and session endpoints.
- `app/api/routers/content_interfaces/podcast_transcription_routes.py`: Handles podcast transcription-job endpoints.
- `app/api/routers/content_interfaces/reading.py`: Handles reading content and state logic.
- `app/api/routers/content_interfaces/source_shelf.py`: Handles content-source shelf refresh, mode capabilities, and open entry points.
- `app/api/routers/content_interfaces/source_subscriptions.py`: Handles known-source details and user-subscription orchestration endpoints.
- `app/api/routers/content_interfaces/transcription.py`: Handles transcription-job API logic.
- `app/api/routers/core/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/core/auth.py`: Handles authentication-related business logic.
- `app/api/routers/core/preview_diagnostics.py`: Provides general Preview diagnostic endpoints protected by feature flags, authentication, and module filtering.
- `app/api/routers/core/stats.py`: Provides statistics endpoints.
- `app/api/routers/core/verify.py`: Provides health-check and verification endpoints.
- `app/api/routers/learning/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/learning/dictionary.py`: Handles dictionary lookup and aggregation.
- `app/api/routers/learning/proficiency.py`: Handles proficiency API logic.
- `app/api/routers/learning/reading_review.py`: Maps Reading Review queue and Session commands without calculating Ratings or FSRS.
- `app/api/routers/learning/review.py`: Handles review-scheduling API logic.
- `app/api/routers/learning/sentence_study.py`: Handles sentence-study API logic.
- `app/api/routers/learning/study_basket.py`: Handles study-basket API logic.
- `app/api/routers/learning/wordbooks.py`: Maps shared wordbook queries and commands to HTTP.
- `app/api/routers/learning/vocabulary.py`: Handles vocabulary-learning API logic.
- `app/api/routers/voice_interfaces/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/voice_interfaces/deepgram/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/routers/voice_interfaces/deepgram/live_stt.py`: Handles real-time speech-recognition endpoints.
- `app/api/routers/voice_interfaces/deepgram/router.py`: Aggregates and centrally registers subrouters.
- `app/api/routers/voice_interfaces/deepgram/streaming_tts.py`: Handles streaming speech-synthesis endpoints.
- `app/api/routers/voice_interfaces/deepgram/unified_agent.py`: Handles unified voice Agent endpoints.
- `app/api/routers/voice_interfaces/deepgram/voice_agent.py`: Handles voice Agent session endpoints.
- `app/api/routers/voice_interfaces/interactive_synthesis.py`: Maps incremental-text speech-synthesis Profiles and the WebSocket V1 protocol with authentication and Origin checks.
- `app/api/routers/voice_interfaces/realtime_caption.py`: Maps real-time caption capability discovery and the provider-neutral WebSocket V1 protocol with authentication and Origin checks.
- `app/api/routers/voice_interfaces/realtime_conversation.py`: Maps the Realtime Conversation V1 WebSocket with authentication and Origin checks.
- `app/api/routers/voice_interfaces/speech_synthesis.py`: Maps production speech-synthesis capabilities to authenticated streaming HTTP endpoints.
- `app/api/routers/voice_interfaces/voice_lab.py`: Handles Voice Lab logic.
- `app/api/routers/voice_interfaces/voice_session.py`: Handles voice-session management.
- `app/api/security/__init__.py`: Declares the Python package and exports module entry points.
- `app/api/security/auth_deps.py`: Provides authentication dependencies and user resolution.
- `app/app_factory.py`: Builds the FastAPI app and middleware, including the composed `api_router` from `app/api/router.py`.
- `app/config.py`: Centrally defines environment variables and runtime configuration.
- `app/core/__init__.py`: Declares the Python package and exports module entry points.
- `app/core/db.py`: Provides database connections and session factories.
- `app/core/utils.py`: Provides shared cross-module utility functions.
- `app/database/__init__.py`: Declares the Python package and exports module entry points.
- `app/database/core.py`: Encapsulates data-access logic for this subdomain.
- `app/database/performance.py`: Encapsulates data-access logic for this subdomain.
- `app/database/reading.py`: Handles reading content and state logic.
- `app/main.py`: Starts the backend service.
- `app/models/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/ai_tools/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/ai_tools/cache_orm.py`: Defines cache database entities.
- `app/models/ai_tools/context_schemas.py`: Defines data models for this subdomain.
- `app/models/ai_tools/voice_practice_schemas.py`: Defines voice-practice data models.
- `app/models/aui/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/aui/aui_orm.py`: Defines AUI database entities.
- `app/models/auth/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/auth/auth_schemas.py`: Defines authentication-related data models.
- `app/models/auth/user_orm.py`: Defines user database entities.
- `app/models/content/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/content/content_upload_orm.py`: Defines deduplicated upload assets and private uploader Claim entities.
- `app/models/content/content_upload_schemas.py`: Defines learning-content upload status, history, and removal-response models.
- `app/models/content/content_annotation_schemas.py`: Defines PDF highlight-annotation API models.
- `app/models/content/content_note_schemas.py`: Defines API models for chapter, sentence, and single-sentence text-range notes.
- `app/models/content/content_orm.py`: Defines content database entities.
- `app/models/content/content_schemas.py`: Defines data models for this subdomain.
- `app/models/content/podcast_orm.py`: Defines podcast database entities.
- `app/models/content/podcast_schemas.py`: Defines data models for this subdomain.
- `app/models/content/source_subscription_schemas.py`: Defines content-source subscription, shelf, and download API models.
- `app/models/content/word_example_schemas.py`: Defines data models for this subdomain.
- `app/models/core/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/core/preview_diagnostics_schemas.py`: Defines the strict general Preview diagnostic protocol, excluding body text and audio.
- `app/models/core/schemas.py`: Defines data models for this subdomain.
- `app/models/dictionary/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/dictionary/collins_schemas.py`: Defines data models for this subdomain.
- `app/models/dictionary/ldoce_schemas.py`: Defines data models for this subdomain.
- `app/models/learning/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/learning/learning_orm.py`: Defines learning-record database entities.
- `app/models/learning/reading_review_orm.py`: Defines Reading Item, Evidence, Session, and Session Signal entities.
- `app/models/learning/reading_review_schemas.py`: Defines the independent Reading Review HTTP protocol.
- `app/models/learning/review_orm.py`: Defines review database entities.
- `app/models/learning/review_scheduling_orm.py`: Defines shared Review Schedule and Transition database entities.
- `app/models/learning/review_schemas.py`: Defines data models for this subdomain.
- `app/models/learning/sentence_study_schemas.py`: Defines data models for this subdomain.
- `app/models/learning/study_basket_schemas.py`: Defines data models for this subdomain.
- `app/models/learning/wordbook_schemas.py`: Defines shared wordbook API models.
- `app/models/learning/vocabulary_schemas.py`: Defines data models for this subdomain.
- `app/models/orm/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/voice/__init__.py`: Declares the Python package and exports module entry points.
- `app/models/voice/interactive_synthesis_schemas.py`: Defines interactive TTS Profile discovery responses without secrets or raw provider settings.
- `app/models/voice/realtime_caption_schemas.py`: Defines real-time caption capability responses without exposing provider configuration.
- `app/models/voice/speech_synthesis_schemas.py`: Defines product speech-synthesis HTTP request models and converts them to domain requests.
- `app/models/voice/voice_orm.py`: Defines voice database entities.
- `app/prompts.yaml`: Centrally maintains LLM prompt templates.
- `app/services/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/ai_tools/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/ai_tools/agent_functions.py`: Provides tool functions callable by Agents.
- `app/services/ai_tools/context_service.py`: Implements context-reasoning services.
- `app/services/ai_tools/image_generation.py`: Implements AI image-generation services.
- `app/services/ai_tools/voice_practice_service.py`: Implements voice-practice session services.
- `app/services/aui/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/aui/aui_events.py`: Defines the AUI event protocol.
- `app/services/aui/aui_input.py`: Implements AUI input parsing.
- `app/services/aui/aui_schema.py`: Defines the AUI data protocol.
- `app/services/aui/demos/dashboard.py`: Provides an AUI dashboard demo.
- `app/services/aui/demos/general.py`: Provides a general AUI demo.
- `app/services/aui/demos/interactive.py`: Provides an interactive AUI demo.
- `app/services/aui/renderer.py`: Implements AUI rendering orchestration.
- `app/services/aui/service.py`: Orchestrates the main AUI service flow.
- `app/services/aui/story.py`: Implements AUI story-mode logic.
- `app/services/aui/timing.py`: Provides a replaceable delay boundary for AUI demo streams.
- `app/services/aui/vocabulary.py`: Handles vocabulary-learning API logic.
- `app/services/content/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/content/upload/module.py`: Centrally orchestrates upload intake, deduplicated Claims, status, publication, indexing, recovery, and removal.
- `app/services/content/upload/store.py`: Defines the `ContentUploadStore` storage interface and current `FilesystemContentUploadStore` adapter, managing safe staging, atomic publication, isolated deletion, and checksums under CONTENT_ROOT.
- `app/services/content/upload/validation.py`: Validates upload formats and extracts safe metadata in a restricted worker.
- `app/services/content/core/content_annotation_service.py`: Implements PDF highlight-annotation persistence.
- `app/services/content/core/content_bundle_overlay_service.py`: Builds the Reading bundle overlay for user learning state, highlights, lookups, and resume positions.
- `app/services/content/core/content_note_service.py`: Orchestrates reading-note normalization, permissions, versions, tombstones, and local-mutation transactions.
- `app/services/content/core/reading_bootstrap_service.py`: Projects bounded navigation, lookup counts, and version information for Reading's first screen.
- `app/services/content/reading/content_note_locator_migration.py`: Safely migrates note locators during EPUB reindexing.
- `app/services/content/reading/epub_unit_migration.py`: Migrates EPUB unit references and blocks activation when mappings are unsafe.
- `app/services/content/content_feeder.py`: Organizes learning-scenario content and examples.
- `app/services/content/content_service.py`: Orchestrates the main content-domain flow.
- `app/services/content/podcast_service.py`: Implements the main podcast business flow.
- `app/services/content/podcast/podcast_chapter_service.py`: Safely fetches, normalizes, and caches Podcasting 2.0 chapter documents.
- `app/services/content/source_subscription_service.py`: Orchestrates content-source detail resolution, subscriptions, shelf caching, and download records.
- `app/services/content/subscription/library_collection_intent_service.py`: Orchestrates two-stage previews, result review/fallback, and confirmed persistence for natural-language classification of local ebooks, plus manual Preview/Apply classification for new books.
- `app/services/content_providers/audiobook_provider.py`: Implements service logic for this subdomain.
- `app/services/content_providers/base.py`: Defines base abstractions for this subdomain.
- `app/services/content_providers/epub_provider.py`: Adapts EPUB content sources.
- `app/services/content_providers/plain_text_provider.py`: Adapts plain-text content sources.
- `app/services/content_providers/podcast_provider.py`: Adapts podcast content sources.
- `app/services/content_providers/rss_provider.py`: Fetches and parses RSS feeds.
- `app/services/core/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/core/auth.py`: Handles authentication-related business logic.
- `app/services/core/bounded_memory_cache.py`: Provides in-process TTL/LRU storage bounded by both entry count and estimated bytes.
- `app/services/core/cache_service.py`: Provides general in-process caching, namespace versions, and cleanup statistics.
- `app/services/core/llm.py`: Encapsulates the LLM client and invocation entry point.
- `app/services/core/log_collector.py`: Receives frontend logs and saves them to `logs/unified.log` only in development.
- `app/services/core/observability.py`: Provides production backend structured stdout, request correlation, safe diagnostic fields, and stable application errors.
- `app/services/core/prompt_manager.py`: Loads and distributes prompt templates.
- `app/services/core/process_isolation.py`: Runs CPU/memory-intensive work in one-shot spawned subprocesses and reclaims workers.
- `app/services/core/preview_diagnostics_service.py`: Stores, rate-limits, filters, and expires general Preview diagnostic snapshots.
- `app/services/core/runtime_diagnostics.py`: Records process memory, page faults, cache census, and event-loop latency.
- `app/services/core/source_id.py`: Parses and constructs unified source_id values.
- `app/services/core/swr_cache.py`: Provides bounded stale-while-revalidate caching and single-flight refresh.
- `app/services/dictionary/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/dictionary/collins_parser.py`: Parses Collins dictionary entries.
- `app/services/dictionary/dictionary.py`: Handles dictionary lookup and aggregation.
- `app/services/dictionary/ldoce_parser.py`: Parses LDOCE dictionary entries.
- `app/services/learning/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/learning/lexical_item.py`: Normalizes account-level word and phrase identities.
- `app/services/learning/lexical_mastery_service.py`: Reads and writes lexical-mastery overrides explicitly set by users.
- `app/services/learning/collocation_bootstrap_service.py`: Builds collocation snapshots near the reading-bundle anchor, reading only existing caches without triggering generation.
- `app/services/learning/progress_activity.py`: Reads the user-progress activity clock for projection and sorting independently of technical update timestamps.
- `app/services/learning/progress_cursor_service.py`: Encapsulates cross-content learning-progress cursor upserts and locator construction.
- `app/services/learning/reading_review_service.py`: Orchestrates Reading enrollment, Evidence, Sessions, Rating mapping, mastery, and queue projection.
- `app/services/learning/review_command_service.py`: Orchestrates Sentence Review enrollment, semantic answers, and revisions to the current answer's rating.
- `app/services/learning/review_projection_service.py`: Calculates effective Sentence Review targets and queue visibility from explicit mastery.
- `app/services/learning/review_scheduling_service.py`: Encapsulates global FSRS policy, history replay, and the shared scheduling write boundary.
- `app/services/learning/sentence_study_recording_service.py`: Orchestrates Sentence Study writes and Sentence Review enrollment.
- `app/services/learning/sentence_study_service.py`: Implements the sentence-study business flow.
- `app/services/learning/wordbook_parser.py`: Parses and normalizes shared wordbook uploads.
- `app/services/learning/wordbook_settings_service.py`: Orchestrates shared wordbook transactions, quotas, and storage.
- `app/services/learning/vocabulary_service.py`: Implements vocabulary learning and context aggregation.
- `app/services/learning/word_list_service.py`: Implements word-list management.
- `app/services/transcription/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/transcription/aligned_asr_engine.py`: Encapsulates Qwen3/Cohere recognition, automatic CUDA precision, bounded FFmpeg chunking, sequential unloading, Qwen forced alignment, and result validation in a single deep module.
- `app/services/transcription/base.py`: Defines base abstractions for this subdomain.
- `app/services/transcription/faster_whisper_engine.py`: Implements local faster-whisper transcription and recovery of damaged compressed audio.
- `app/services/transcription/playback_audio_repair.py`: Detects anomalous media timelines with FFmpeg/PyAV for Desktop local transcription; blocks saving confirmed misaligned subtitles when FFmpeg is unavailable, and commits durable playback resources when repair is possible and ASR succeeds.
- `app/services/transcription/remote.py`: Integrates remote transcription services.
- `app/services/transcription/schemas.py`: Defines data models for this subdomain.
- `app/services/transcription/sensevoice.py`: Implements local SenseVoice transcription.
- `app/services/transcription/utils.py`: Provides common utility functions for this subdomain.
- `app/services/voice/__init__.py`: Declares the Python package and exports module entry points.
- `app/services/voice/shared/*`: Provides small shared primitives for fixed PCM, stable errors, IDs, safe Profiles, generation gates, serialized Writers, and non-sensitive Telemetry.
- `app/services/voice/realtime_caption/models.py`: Defines provider seams, standard events, and typed settings for dictation/continuous captions.
- `app/services/voice/realtime_caption/module.py`: Orchestrates binary PCM input, replaceable partial revisions, final results, time limits, a unique terminal state, and cleanup.
- `app/services/voice/realtime_caption/protocol.py`: Defines Realtime Caption Protocol V1 without provider commands or credentials.
- `app/services/voice/realtime_caption/configured.py`: Resolves safe default Profiles from explicit backend configuration and registers Adapters.
- `app/services/voice/realtime_caption/providers/*`: Adapts Voxtral, Fun-ASR, and iFlytek RTASR protocols to standard caption events.
- `app/services/voice/realtime_conversation/models.py`: Defines command/event provider seams and Gemini typed settings for microphone conversations.
- `app/services/voice/realtime_conversation/module.py`: Orchestrates V1 Session/Turn/Response/Transcript IDs, interruptions, terminal states, binary PCM, and cleanup.
- `app/services/voice/realtime_conversation/protocol.py`: Defines Realtime Conversation Protocol V1 without provider commands or credentials.
- `app/services/voice/realtime_conversation/configured.py`: Resolves fixed safe Profiles to backend-owned Gemini configuration.
- `app/services/voice/realtime_conversation/gemini.py`: Adapts the Gemini Live SDK to standardized conversation Events.
- `app/services/voice/speech_synthesis/interactive/models.py`: Defines the provider-neutral typed contract from incremental text to canonical PCM.
- `app/services/voice/speech_synthesis/interactive/module.py`: Orchestrates a single active utterance, bounded queue, interrupt suppression, timeouts, cleanup, and exactly-once terminal signaling.
- `app/services/voice/speech_synthesis/interactive/protocol.py`: Defines Interactive Speech Synthesis Protocol V1 without provider commands.
- `app/services/voice/speech_synthesis/interactive/configured.py`: Builds explicit safe Profiles, the Adapter Registry, and the production Module from backend configuration.
- `app/services/voice/speech_synthesis/interactive/qwen_tts.py`: Adapts the Qwen-TTS Realtime server-commit protocol to incremental text and 24 kHz PCM.
- `app/services/voice/speech_synthesis/interactive/deepgram_flux.py`: Isolates Deepgram Flux Speak/Flush/Interrupt and the clean-Idle reuse boundary inside the Adapter.
- `app/services/voice/speech_synthesis/interactive/registry.py`: Stores only explicitly allowed Interactive TTS Adapters.
- `app/services/voice/speech_synthesis/interactive/text_queue.py`: Provides a single-consumer bounded text stream for each utterance.
- `app/services/voice/speech_synthesis/base.py`: Defines provider-independent speech-synthesis requests, capabilities, and streaming-output contracts.
- `app/services/voice/speech_synthesis/configured.py`: Builds the explicit provider registry and production Service singleton from backend settings.
- `app/services/voice/speech_synthesis/errors.py`: Defines stable, mappable speech-synthesis errors.
- `app/services/voice/speech_synthesis/registry.py`: Stores explicitly allowed provider Adapters.
- `app/services/voice/speech_synthesis/service.py`: Owns speech-synthesis semantic validation, capability validation, and provider orchestration.
- `app/services/voice/speech_synthesis/worker_protocol.py`: Defines versioned Worker wire models and compatibility metadata.
- `app/services/voice/speech_synthesis/providers/deepgram.py`: Streams Deepgram TTS through raw HTTP.
- `app/services/voice/speech_synthesis/providers/disabled.py`: Represents explicitly disabled speech-synthesis configuration.
- `app/services/voice/speech_synthesis/providers/edge.py`: Adapts Edge TTS and emits asynchronous audio streams.
- `app/services/voice/speech_synthesis/providers/remote_worker.py`: Calls local, LAN, or remote model runtimes implementing the Lumora Worker V1 protocol.
- `app/services/voice/voice_lab.py`: Handles Voice Lab logic.

## Backend Maintainability Phase 2 Boundaries (Long-Term)

- **Preserve dependency direction**: `app/services/*` must not import `app.api.routers.*`; orchestration reused across routes belongs in the service layer.
- **Podcast transcription orchestration**: `app/services/content/podcast_transcription_service.py` owns queuing and job-execution state transitions; `podcast_transcription_routes.py` and `source_subscription_service.py` only call that service.
- **Learning write ownership**: `app/services/learning/review_command_service.py` and `app/services/learning/sentence_study_recording_service.py` own write-path orchestration; routers only parse requests, map responses, and translate HTTP exceptions.
- **Podcast subdomain split**:
  - Feed refresh and queries: `app/services/content/podcast_feed_service.py`
  - Playback state and recent playback: `app/services/content/podcast_playback_state_service.py`
  - Favorites: `app/services/content/podcast_favorite_service.py`
  - `podcast_service.py` delegates to these subservices as a facade.
- **Vocabulary usages aggregation pipeline**: `app/services/learning/vocabulary_usage_pipeline.py` owns row collection, deduplication, sorting, and schema mapping; `vocabulary_service.fetch_word_usages` retains its public signature.
- **Unfamiliar items aggregation pipeline**: `app/services/learning/unfamiliar_items_pipeline.py` owns accumulation, finalization, and sorting; `unfamiliar_items_service` only orchestrates caching, versioning, and calls.
- **Unified cache-invalidation entry point**: `app/services/core/cache_invalidation.py` provides `invalidate_vocab_review_content`, `invalidate_vocab_and_review`, and `invalidate_vocab_and_content`; Learning write paths should reuse this entry point rather than scattering multiple `bump_version` calls across routers/services.
