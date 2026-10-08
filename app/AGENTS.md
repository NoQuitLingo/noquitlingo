# app 目录文件树与职责说明

## 文件数生成命令

```bash
python -c "import os; print(sum(len(files) for root, dirs, files in os.walk('app') if os.path.basename(root) != '__pycache__'))"
```

## 文件树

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

## 文件说明

- `app/AGENTS.md`: 维护 app 目录文件树与逐文件职责。
- `app/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/deps/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/deps/auth.py`: Provides router-facing compatibility exports/wrappers for authentication dependencies owned by `app/api/security/auth_deps.py`.
- `app/api/router.py`: 聚合并注册所有 API 子路由。
- `app/api/routers/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/ai_tools/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/ai_tools/context_router.py`: 处理该业务域 API 路由。
- `app/api/routers/ai_tools/images.py`: 处理该业务域 API 路由。
- `app/api/routers/ai_tools/inspect.py`: 处理该业务域 API 路由。
- `app/api/routers/ai_tools/voice_practice.py`: 处理语音练习 API 路由。
- `app/api/routers/aui/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/aui/aui_debug.py`: 处理该业务域 API 路由。
- `app/api/routers/aui/aui_input.py`: 实现 AUI 输入解析。
- `app/api/routers/aui/aui_websocket.py`: 处理该业务域 API 路由。
- `app/api/routers/content_interfaces/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/content_interfaces/audiobook.py`: 处理有声书接口逻辑。
- `app/api/routers/content_interfaces/books.py`: 处理书籍与阅读资源接口。
- `app/api/routers/content_interfaces/content.py`: 聚合内容域路由或服务逻辑。
- `app/api/routers/content_interfaces/content_annotations.py`: 提供 PDF 高亮批注接口。
- `app/api/routers/content_interfaces/content_notes.py`: 提供版本化阅读笔记 CRUD、分页与乐观并发接口。
- `app/api/routers/content_interfaces/content_bundle.py`: 返回统一内容 bundle 数据。
- `app/api/routers/content_interfaces/content_catalog.py`: 返回目录与单元列表数据。
- `app/api/routers/content_interfaces/content_continue.py`: 聚合 Continue Learning 的模式化续学入口数据。
- `app/api/routers/content_interfaces/content_player.py`: 返回统一播放器数据。
- `app/api/routers/content_interfaces/content_uploads.py`: 将鉴权后的学习内容上传、状态、历史与管理员移除映射到 HTTP。
- `app/api/routers/content_interfaces/podcast.py`: 聚合播客域路由逻辑。
- `app/api/routers/content_interfaces/podcast_common.py`: 封装播客共享逻辑。
- `app/api/routers/content_interfaces/podcast_download_routes.py`: 处理播客下载与代理接口。
- `app/api/routers/content_interfaces/podcast_feed_routes.py`: 处理播客订阅与剧集接口。
- `app/api/routers/content_interfaces/podcast_session_routes.py`: 处理播客进度与会话接口。
- `app/api/routers/content_interfaces/podcast_transcription_routes.py`: 处理播客转写任务接口。
- `app/api/routers/content_interfaces/reading.py`: 处理阅读内容与状态逻辑。
- `app/api/routers/content_interfaces/source_shelf.py`: 处理内容源书架刷新、模式能力与打开入口。
- `app/api/routers/content_interfaces/source_subscriptions.py`: 处理已知来源详情与用户订阅编排接口。
- `app/api/routers/content_interfaces/transcription.py`: 处理转写任务接口逻辑。
- `app/api/routers/core/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/core/auth.py`: 处理认证相关业务。
- `app/api/routers/core/preview_diagnostics.py`: 提供受开关、鉴权和模块筛选保护的通用 Preview 诊断接口。
- `app/api/routers/core/stats.py`: 提供统计数据接口。
- `app/api/routers/core/verify.py`: 提供健康检查与校验接口。
- `app/api/routers/learning/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/learning/dictionary.py`: 处理词典查询与聚合逻辑。
- `app/api/routers/learning/proficiency.py`: 处理熟练度接口逻辑。
- `app/api/routers/learning/reading_review.py`: 映射 Reading Review 队列与 Session 命令，不计算 Rating 或 FSRS。
- `app/api/routers/learning/review.py`: 处理复习调度接口逻辑。
- `app/api/routers/learning/sentence_study.py`: 处理句子学习接口逻辑。
- `app/api/routers/learning/study_basket.py`: 处理学习篮子接口逻辑。
- `app/api/routers/learning/wordbooks.py`: 处理共享词书查询与命令的 HTTP 映射。
- `app/api/routers/learning/vocabulary.py`: 处理词汇学习接口逻辑。
- `app/api/routers/voice_interfaces/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/voice_interfaces/deepgram/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/routers/voice_interfaces/deepgram/live_stt.py`: 处理实时语音识别接口。
- `app/api/routers/voice_interfaces/deepgram/router.py`: 聚合子路由并统一注册。
- `app/api/routers/voice_interfaces/deepgram/streaming_tts.py`: 处理流式语音合成接口。
- `app/api/routers/voice_interfaces/deepgram/unified_agent.py`: 处理统一语音 Agent 接口。
- `app/api/routers/voice_interfaces/deepgram/voice_agent.py`: 处理语音 Agent 会话接口。
- `app/api/routers/voice_interfaces/interactive_synthesis.py`: 映射经过鉴权和 Origin 检查的增量文本语音合成 Profile 与 WebSocket V1 协议。
- `app/api/routers/voice_interfaces/realtime_caption.py`: 映射经过鉴权和 Origin 检查的实时字幕能力探测与 Provider-neutral WebSocket V1 协议。
- `app/api/routers/voice_interfaces/realtime_conversation.py`: 映射经过鉴权和 Origin 检查的 Realtime Conversation V1 WebSocket。
- `app/api/routers/voice_interfaces/speech_synthesis.py`: 将正式语音合成能力映射为经过鉴权的流式 HTTP 接口。
- `app/api/routers/voice_interfaces/voice_lab.py`: 处理 Voice Lab 逻辑。
- `app/api/routers/voice_interfaces/voice_session.py`: 处理语音会话管理逻辑。
- `app/api/security/__init__.py`: 声明 Python 包并导出模块入口。
- `app/api/security/auth_deps.py`: 提供鉴权依赖与用户解析。
- `app/app_factory.py`: Builds the FastAPI app and middleware, including the composed `api_router` from `app/api/router.py`.
- `app/config.py`: 集中定义环境变量与运行配置。
- `app/core/__init__.py`: 声明 Python 包并导出模块入口。
- `app/core/db.py`: 提供数据库连接与会话工厂。
- `app/core/utils.py`: 提供跨模块通用工具函数。
- `app/database/__init__.py`: 声明 Python 包并导出模块入口。
- `app/database/core.py`: 封装该子域数据访问逻辑。
- `app/database/performance.py`: 封装该子域数据访问逻辑。
- `app/database/reading.py`: 处理阅读内容与状态逻辑。
- `app/main.py`: 后端服务启动入口。
- `app/models/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/ai_tools/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/ai_tools/cache_orm.py`: 定义缓存数据库实体。
- `app/models/ai_tools/context_schemas.py`: 定义该子域数据模型。
- `app/models/ai_tools/voice_practice_schemas.py`: 定义语音练习数据模型。
- `app/models/aui/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/aui/aui_orm.py`: 定义 AUI 数据库实体。
- `app/models/auth/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/auth/auth_schemas.py`: 定义认证相关数据模型。
- `app/models/auth/user_orm.py`: 定义用户数据库实体。
- `app/models/content/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/content/content_upload_orm.py`: 定义去重上传资产与私有上传者 Claim 实体。
- `app/models/content/content_upload_schemas.py`: 定义学习内容上传状态、历史与移除响应模型。
- `app/models/content/content_annotation_schemas.py`: 定义 PDF 高亮批注接口模型。
- `app/models/content/content_note_schemas.py`: 定义章节、句子和单句文本范围笔记接口模型。
- `app/models/content/content_orm.py`: 定义内容数据库实体。
- `app/models/content/content_schemas.py`: 定义该子域数据模型。
- `app/models/content/podcast_orm.py`: 定义播客数据库实体。
- `app/models/content/podcast_schemas.py`: 定义该子域数据模型。
- `app/models/content/source_subscription_schemas.py`: 定义内容源订阅/书架/下载接口模型。
- `app/models/content/word_example_schemas.py`: 定义该子域数据模型。
- `app/models/core/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/core/preview_diagnostics_schemas.py`: 定义严格、无正文和音频的通用 Preview 诊断协议。
- `app/models/core/schemas.py`: 定义该子域数据模型。
- `app/models/dictionary/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/dictionary/collins_schemas.py`: 定义该子域数据模型。
- `app/models/dictionary/ldoce_schemas.py`: 定义该子域数据模型。
- `app/models/learning/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/learning/learning_orm.py`: 定义学习记录数据库实体。
- `app/models/learning/reading_review_orm.py`: 定义 Reading Item、Evidence、Session 与 Session Signal 实体。
- `app/models/learning/reading_review_schemas.py`: 定义 Reading Review 独立 HTTP 协议。
- `app/models/learning/review_orm.py`: 定义复习数据库实体。
- `app/models/learning/review_scheduling_orm.py`: 定义共享 Review Schedule 与 Transition 数据库实体。
- `app/models/learning/review_schemas.py`: 定义该子域数据模型。
- `app/models/learning/sentence_study_schemas.py`: 定义该子域数据模型。
- `app/models/learning/study_basket_schemas.py`: 定义该子域数据模型。
- `app/models/learning/wordbook_schemas.py`: 定义共享词书接口模型。
- `app/models/learning/vocabulary_schemas.py`: 定义该子域数据模型。
- `app/models/orm/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/voice/__init__.py`: 声明 Python 包并导出模块入口。
- `app/models/voice/interactive_synthesis_schemas.py`: 定义不含密钥和 Provider 原始设置的交互式 TTS Profile 发现响应。
- `app/models/voice/realtime_caption_schemas.py`: 定义不暴露 Provider 配置的实时字幕能力响应。
- `app/models/voice/speech_synthesis_schemas.py`: 定义产品语音合成 HTTP 请求模型并转换为领域请求。
- `app/models/voice/voice_orm.py`: 定义语音数据库实体。
- `app/prompts.yaml`: 集中维护 LLM Prompt 模板。
- `app/services/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/ai_tools/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/ai_tools/agent_functions.py`: 提供 Agent 可调用工具函数。
- `app/services/ai_tools/context_service.py`: 实现上下文推理服务。
- `app/services/ai_tools/image_generation.py`: 实现 AI 图片生成服务。
- `app/services/ai_tools/voice_practice_service.py`: 实现语音练习会话服务。
- `app/services/aui/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/aui/aui_events.py`: 定义 AUI 事件协议。
- `app/services/aui/aui_input.py`: 实现 AUI 输入解析。
- `app/services/aui/aui_schema.py`: 定义 AUI 数据协议。
- `app/services/aui/demos/dashboard.py`: 提供 AUI 仪表盘演示。
- `app/services/aui/demos/general.py`: 提供 AUI 通用演示。
- `app/services/aui/demos/interactive.py`: 提供 AUI 交互演示。
- `app/services/aui/renderer.py`: 实现 AUI 渲染编排。
- `app/services/aui/service.py`: 编排 AUI 主服务流程。
- `app/services/aui/story.py`: 实现 AUI 故事模式逻辑。
- `app/services/aui/timing.py`: 提供 AUI 演示流可替换的延迟边界。
- `app/services/aui/vocabulary.py`: 处理词汇学习接口逻辑。
- `app/services/content/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/content/upload/module.py`: 统一编排上传接收、去重 Claim、状态、发布、索引、恢复与移除。
- `app/services/content/upload/store.py`: 定义 `ContentUploadStore` 存储接口与当前 `FilesystemContentUploadStore` 适配器，管理 CONTENT_ROOT 下的安全暂存、原子发布、隔离删除与校验和。
- `app/services/content/upload/validation.py`: 在受限 worker 中校验上传格式并提取安全元数据。
- `app/services/content/core/content_annotation_service.py`: 实现 PDF 高亮批注持久化。
- `app/services/content/core/content_bundle_overlay_service.py`: 构建 Reading bundle 的用户学习、高亮、查词与恢复位置覆盖层。
- `app/services/content/core/content_note_service.py`: 编排阅读笔记规范化、权限、版本、墓碑与本地变更事务。
- `app/services/content/core/reading_bootstrap_service.py`: 投影 Reading 首屏所需的有界导航、查词计数和版本信息。
- `app/services/content/reading/content_note_locator_migration.py`: 在 EPUB 重建索引时安全迁移笔记定位器。
- `app/services/content/reading/epub_unit_migration.py`: 迁移 EPUB 单元引用并在不安全映射时阻止激活。
- `app/services/content/content_feeder.py`: 组织学习场景内容与示例。
- `app/services/content/content_service.py`: 编排内容域主流程。
- `app/services/content/podcast_service.py`: 实现播客业务主流程。
- `app/services/content/podcast/podcast_chapter_service.py`: 安全抓取、规范化并缓存 Podcasting 2.0 章节文档。
- `app/services/content/source_subscription_service.py`: 编排内容源详情解析、订阅、书架缓存与下载记录。
- `app/services/content/subscription/library_collection_intent_service.py`: 编排本地电子书自然语言分类的两阶段预览、结果复核/降级、确认保存，以及新书的手动 Preview/Apply 归类。
- `app/services/content_providers/audiobook_provider.py`: 实现该子域服务逻辑。
- `app/services/content_providers/base.py`: 定义该子域基础抽象。
- `app/services/content_providers/epub_provider.py`: 适配 EPUB 内容源。
- `app/services/content_providers/plain_text_provider.py`: 适配纯文本内容源。
- `app/services/content_providers/podcast_provider.py`: 适配播客内容源。
- `app/services/content_providers/rss_provider.py`: 抓取并解析 RSS 订阅源。
- `app/services/core/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/core/auth.py`: 处理认证相关业务。
- `app/services/core/bounded_memory_cache.py`: 提供按条目数与估算字节数双重有界的进程内 TTL/LRU 存储。
- `app/services/core/cache_service.py`: 提供通用进程内缓存、命名空间版本与清理统计。
- `app/services/core/llm.py`: 封装 LLM 客户端与调用入口。
- `app/services/core/log_collector.py`: 仅在开发环境接收并保存前端日志到 `logs/unified.log`。
- `app/services/core/observability.py`: 提供生产后端结构化 stdout、请求关联、安全诊断字段与稳定应用错误。
- `app/services/core/prompt_manager.py`: 加载并分发 Prompt 模板。
- `app/services/core/process_isolation.py`: 在一次性 spawn 子进程中执行 CPU/内存密集型工作并回收 worker。
- `app/services/core/preview_diagnostics_service.py`: 保存、限流、筛选并按保留期清理通用 Preview 诊断快照。
- `app/services/core/runtime_diagnostics.py`: 记录进程内存、页错误、缓存 census 与事件循环延迟。
- `app/services/core/source_id.py`: 解析和构造统一 source_id。
- `app/services/core/swr_cache.py`: 提供有界 stale-while-revalidate 缓存与 single-flight 刷新。
- `app/services/dictionary/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/dictionary/collins_parser.py`: 解析 Collins 词典条目。
- `app/services/dictionary/dictionary.py`: 处理词典查询与聚合逻辑。
- `app/services/dictionary/ldoce_parser.py`: 解析 LDOCE 词典条目。
- `app/services/learning/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/learning/lexical_item.py`: 规范化账号级单词与短语身份。
- `app/services/learning/lexical_mastery_service.py`: 读写用户明确执行的词项掌握覆盖。
- `app/services/learning/collocation_bootstrap_service.py`: 为阅读 bundle 构建锚点附近、只读取既有缓存且不触发生成的搭配词快照。
- `app/services/learning/progress_activity.py`: 投影与排序时读取独立于技术更新时间的用户进度活动时钟。
- `app/services/learning/progress_cursor_service.py`: 封装跨内容学习进度游标 upsert 与 locator 构造。
- `app/services/learning/reading_review_service.py`: 编排 Reading enrollment、Evidence、Session、Rating 映射、mastery 与队列投影。
- `app/services/learning/review_command_service.py`: 编排 Sentence Review 注册、语义回答和当前回答改档。
- `app/services/learning/review_projection_service.py`: 按明确 mastery 计算 Sentence Review 的有效目标与队列可见性。
- `app/services/learning/review_scheduling_service.py`: 封装全局 FSRS 策略、历史重放和共享调度写入边界。
- `app/services/learning/sentence_study_recording_service.py`: 编排 Sentence Study 写入及 Sentence Review 注册。
- `app/services/learning/sentence_study_service.py`: 实现句子学习业务流程。
- `app/services/learning/wordbook_parser.py`: 解析和规范化共享词书上传内容。
- `app/services/learning/wordbook_settings_service.py`: 编排共享词书事务、配额和存储。
- `app/services/learning/vocabulary_service.py`: 实现词汇学习与上下文聚合。
- `app/services/learning/word_list_service.py`: 实现词单管理逻辑。
- `app/services/transcription/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/transcription/aligned_asr_engine.py`: 以单一深模块封装 Qwen3/Cohere 识别、自动 CUDA 精度、FFmpeg 有界分块、顺序卸载、Qwen 强制对齐与结果校验。
- `app/services/transcription/base.py`: 定义该子域基础抽象。
- `app/services/transcription/faster_whisper_engine.py`: 实现本地 faster-whisper 转写与损坏压缩音频恢复。
- `app/services/transcription/playback_audio_repair.py`: 为 Desktop 本地转写以 FFmpeg/PyAV 探测异常媒体时间轴；无 FFmpeg 时阻止保存已确认错位的字幕，并在可修复且 ASR 成功后提交持久化播放资源。
- `app/services/transcription/remote.py`: 对接远程转写服务。
- `app/services/transcription/schemas.py`: 定义该子域数据模型。
- `app/services/transcription/sensevoice.py`: 实现本地 SenseVoice 转写。
- `app/services/transcription/utils.py`: 提供该子域通用工具函数。
- `app/services/voice/__init__.py`: 声明 Python 包并导出模块入口。
- `app/services/voice/shared/*`: 提供固定 PCM、稳定错误、ID、安全 Profile、generation gate、串行 Writer 和无敏感信息 Telemetry 等小型共享内核。
- `app/services/voice/realtime_caption/models.py`: 定义听写/连续字幕的 Provider seam、标准事件与 typed settings。
- `app/services/voice/realtime_caption/module.py`: 编排二进制 PCM 输入、可替换 partial revision、final、时限、唯一终态与清理。
- `app/services/voice/realtime_caption/protocol.py`: 定义不含 Provider 命令或凭据的 Realtime Caption Protocol V1。
- `app/services/voice/realtime_caption/configured.py`: 从显式后端配置解析安全默认 Profile 并注册 Adapter。
- `app/services/voice/realtime_caption/providers/*`: 将 Voxtral、Fun-ASR 与讯飞 RTASR 协议适配为标准字幕事件。
- `app/services/voice/realtime_conversation/models.py`: 定义麦克风对话的 command/event Provider seam 与 Gemini typed settings。
- `app/services/voice/realtime_conversation/module.py`: 编排 V1 Session/Turn/Response/Transcript ID、中断、terminal、Binary PCM 和清理。
- `app/services/voice/realtime_conversation/protocol.py`: 定义不含 Provider 命令或凭据的 Realtime Conversation Protocol V1。
- `app/services/voice/realtime_conversation/configured.py`: 将固定安全 Profile 解析为 Backend-owned Gemini 配置。
- `app/services/voice/realtime_conversation/gemini.py`: 将 Gemini Live SDK 适配成标准化对话 Event。
- `app/services/voice/speech_synthesis/interactive/models.py`: 定义 incremental text → canonical PCM 的 Provider-neutral typed contract。
- `app/services/voice/speech_synthesis/interactive/module.py`: 编排单 active utterance、bounded queue、interrupt suppression、timeout、cleanup 和 exactly-once terminal。
- `app/services/voice/speech_synthesis/interactive/protocol.py`: 定义不含 Provider 命令的 Interactive Speech Synthesis Protocol V1。
- `app/services/voice/speech_synthesis/interactive/configured.py`: 从 Backend 配置构建显式安全 Profile、Adapter Registry 和正式 Module。
- `app/services/voice/speech_synthesis/interactive/qwen_tts.py`: 将 Qwen-TTS Realtime server-commit 协议适配为增量文本和 24 kHz PCM。
- `app/services/voice/speech_synthesis/interactive/deepgram_flux.py`: 将 Deepgram Flux Speak/Flush/Interrupt 和 clean Idle 复用边界隔离在 Adapter 内。
- `app/services/voice/speech_synthesis/interactive/registry.py`: 只保存显式允许的 Interactive TTS Adapter。
- `app/services/voice/speech_synthesis/interactive/text_queue.py`: 提供每个 utterance 的单消费者有界文本流。
- `app/services/voice/speech_synthesis/base.py`: 定义 Provider 无关的语音合成请求、能力和流式输出合约。
- `app/services/voice/speech_synthesis/configured.py`: 从后端设置构建显式 Provider registry 和正式 Service 单例。
- `app/services/voice/speech_synthesis/errors.py`: 定义稳定、可映射的语音合成错误。
- `app/services/voice/speech_synthesis/registry.py`: 保存允许使用的显式 Provider Adapter。
- `app/services/voice/speech_synthesis/service.py`: 负责语音合成语义校验、能力校验和 Provider 编排。
- `app/services/voice/speech_synthesis/worker_protocol.py`: 定义版本化 Worker wire model 和兼容性元数据。
- `app/services/voice/speech_synthesis/providers/deepgram.py`: 通过 raw HTTP 流式调用 Deepgram TTS。
- `app/services/voice/speech_synthesis/providers/disabled.py`: 表示显式关闭的语音合成配置。
- `app/services/voice/speech_synthesis/providers/edge.py`: 适配 Edge TTS 并输出异步音频流。
- `app/services/voice/speech_synthesis/providers/remote_worker.py`: 调用实现 Lumora Worker V1 协议的本地、LAN 或远程模型运行时。
- `app/services/voice/voice_lab.py`: 处理 Voice Lab 逻辑。

## Backend Maintainability Phase 2 边界约束（长期）

- **禁止依赖方向反转**：`app/services/*` 不得 import `app.api.routers.*`；跨路由复用编排必须放到 service 层。
- **Podcast 转写编排归属**：`app/services/content/podcast_transcription_service.py` 负责排队与任务执行状态迁移；`podcast_transcription_routes.py` 与 `source_subscription_service.py` 仅调用该 service。
- **Learning 写操作归属**：`app/services/learning/review_command_service.py`、`app/services/learning/sentence_study_recording_service.py` 负责写路径编排；router 仅做请求解析/响应映射/HTTP 异常转换。
- **Podcast 子域拆分**：
  - Feed/刷新与查询：`app/services/content/podcast_feed_service.py`
  - 播放状态与最近播放：`app/services/content/podcast_playback_state_service.py`
  - 收藏：`app/services/content/podcast_favorite_service.py`
  - `podcast_service.py` 作为 facade 委托上述子服务。
- **Vocabulary usages 聚合流水线**：`app/services/learning/vocabulary_usage_pipeline.py` 负责 rows 收集、去重排序、schema 映射；`vocabulary_service.fetch_word_usages` 保持对外签名不变。
- **Unfamiliar items 聚合流水线**：`app/services/learning/unfamiliar_items_pipeline.py` 负责累积、收尾、排序；`unfamiliar_items_service` 仅编排缓存/版本和调用流程。
- **缓存失效策略统一入口**：`app/services/core/cache_invalidation.py` 提供 `invalidate_vocab_review_content`、`invalidate_vocab_and_review` 与 `invalidate_vocab_and_content`；学习域写路径优先复用该入口，避免在 router/service 中散落多行 `bump_version`。
