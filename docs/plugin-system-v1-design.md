# 插件系统 v1 设计文档（Connector Runtime）

## 1. 背景与问题定义

当前内容能力以内置 provider 为主（EPUB/Podcast/Audiobook），已经验证了学习链路，但在以下方面存在扩展瓶颈：

- 新内容源接入成本高（每加一个源都要改核心逻辑和前端入口）。
- 三端（Web/Electron/Mobile）能力不完全对齐，容易分叉。
- 内容源增长后，缺少统一的发现（Discover）和订阅（Subscription）机制。
- 面向未来源类型（WebDAV、alist/openlist、直链文件、第三方聚合源）缺少协议层抽象。

本设计目标是把“provider 模式”升级为“插件驱动连接器系统”，并从第一原理出发保证可扩展性与安全性。

---

## 2. 设计目标与非目标

### 2.1 目标

- 后端统一执行插件，客户端不执行第三方插件代码。
- 三端统一使用同一套内容协议和后端 API。
- 同时支持两种插件输出：
  - `resource`：仅提供原始地址/路径引用（raw）
  - `bundle`：提供已解析结构化内容（normalized）
- 支持插件市场（官方仓 + 白名单 + 签名校验）。
- 支持空内容用户冷启动：Discover -> 订阅源 -> 立即可学。
- 为 WebDAV/alist/openlist 等“远程文件系统源”提供一等支持。

### 2.2 非目标（v1 不做）

- 不支持任意脚本插件在客户端执行（Web/Mobile/Electron renderer）。
- 不支持用户上传任意未签名第三方代码直接运行。
- 不在 v1 做复杂多租户共享源策略（先用户隔离）。
- 不在 v1 强制做自动插件升级（默认手动升级 + 回滚）。

---

## 3. 第一原理与系统不变量

### 3.1 第一原理

- 运行不受信任代码的最佳位置是后端，不是客户端。
- 凭据（WebDAV 密码、alist token）应由后端托管，不应下发客户端。
- 三端一致性来自“统一后端协议”，不是“三端分别实现插件机制”。
- 内容消费层应与内容获取层解耦（协议稳定，插件可替换）。

### 3.2 系统不变量

- `Invariant-1`：插件执行位置固定为后端。
- `Invariant-2`：凭据只在后端明文可见，持久化必须密文。
- `Invariant-3`：客户端仅消费标准内容协议，不直接访问插件运行时。
- `Invariant-4`：外部资源访问必须经过后端治理（代理或短时签名直链）。
- `Invariant-5`：任何插件调用都可追踪、可审计、可熔断。

---

## 4. 总体架构

系统按三层平面划分：

- **Control Plane（控制面）**
  - 插件市场、发现、安装、版本管理、回滚、白名单校验。
- **Data Plane（数据面）**
  - 浏览集合、列条目、搜索、资源解析、下载/流式访问、增量同步。
- **Security Plane（安全面）**
  - 供应链校验、运行时隔离、网络策略、密钥管理、审计告警。

运行关系：

1. 客户端调用统一 API（plugins/sources/content）。
2. Connector Runtime 根据 `SourceInstance` 与 capability 调用插件。
3. 插件返回 `resource` 或 `bundle`。
4. 若是 `resource`，由平台 `resolve` 成学习可用 `bundle`。
5. 客户端始终消费统一 `bundle/assets` 协议。

---

## 5. 核心抽象

### 5.1 PluginDefinition

描述插件是什么、支持什么、需要什么配置。

关键字段：

- `plugin_key`
- `name`
- `api_version`（协议版本）
- `capabilities[]`
- `config_schema`（JSON Schema）
- `permissions`（network/storage）
- `compatibility`（后端版本范围）

### 5.2 PluginRelease

描述插件某个可安装版本。

关键字段：

- `plugin_key`
- `version`
- `package_url`
- `checksum_sha256`
- `signature`
- `published_at`
- `is_revoked`

### 5.3 SourceInstance

用户订阅插件并填入配置后形成的实际内容源实例。

关键字段：

- `id` (uuid)
- `user_id`
- `plugin_key`
- `plugin_version_pinned`
- `display_name`
- `config_encrypted`
- `status` (`draft/testing/active/degraded/disabled`)
- `health_state`
- `sync_policy`

### 5.4 ContentGraph（统一内容图）

- `Collection`：内容集合（书/频道/目录/仓库）
- `Item`：集合里的条目（可是 resource 或 bundle）
- `Bundle`：学习可消费结构（文本、句子块、时间轴、元数据）
- `Asset`：bundle 引用的二进制资源（封面、音频、图片、附件）

---

## 6. 双轨内容协议（核心）

### 6.1 设计意图

插件生态中存在两类现实输入：

- 只提供原始地址：epub/pdf/mp3/mp4 直链、网盘路径。
- 已有结构化输出：章节、句子、字幕、时间轴。

因此协议必须同时接纳 `resource` 与 `bundle`。

### 6.2 ContentItem 结构

```json
{
  "item_id": "item-123",
  "title": "Episode 12",
  "kind": "resource",
  "hints": {
    "preferred_mode": "prefer_bundle",
    "cache_ttl_seconds": 3600
  },
  "resource": {
    "media_type": "audio",
    "url": "https://cdn.example.com/a.mp3",
    "mime": "audio/mpeg",
    "size": 12345678,
    "checksum": "sha256:...",
    "subtitle_refs": [
      {
        "media_type": "subtitle",
        "url": "https://cdn.example.com/a.srt"
      }
    ]
  }
}
```

```json
{
  "item_id": "item-456",
  "title": "Chapter 3",
  "kind": "bundle",
  "bundle": {
    "id": "epub:book-a:3",
    "source_type": "epub",
    "title": "Chapter 3",
    "blocks": [],
    "metadata": {},
    "assets": []
  }
}
```

### 6.3 解析规则

- 若 `kind=bundle`：直接返回给客户端。
- 若 `kind=resource`：调用 `resolve` 进入平台解析管线。
- 若同时提供 raw + normalized：按 `hints.preferred_mode`，默认优先 `bundle`。

---

## 7. 能力模型（Capabilities）

插件通过 capability 声明功能，而不是通过硬编码 source type。

- `list_collections`
- `list_items`
- `search`
- `resolve_resource`
- `fetch_asset`
- `sync`
- `healthcheck`

说明：

- `resolve_resource` 为双轨协议关键能力。
- `sync` 必须可失败重试，并返回可观测状态。

---

## 8. 插件分发规范（manifest JSON + package）

v1 采用“双形态分发”，避免过度复杂：

- `manifest-only`：仅 JSON（推荐 MVP 起步）
- `package`：zip/tar（当插件需要附带额外资源时使用）

说明：

- JSON 负责声明能力、配置、权限和安装元信息。
- zip/tar 不是强制，仅在需要打包额外文件时启用。
- 两种形态统一由 `PluginRelease` 管理，运行时语义一致。

### 8.1 包结构

- `manifest-only` 形态：
  - `manifest.json`（必需）
  - `signature.sig`（推荐，生产必需）
- `package` 形态（zip/tar）：
  - `manifest.json`（必需）
  - `checksums.txt`（必需）
  - `signature.sig`（必需）
  - `README.md`（可选）
  - `icon.png`（可选）

### 8.2 manifest.json 示例

```json
{
  "plugin_key": "webdav-connector",
  "name": "WebDAV Connector",
  "version": "1.0.0",
  "api_version": "v1",
  "capabilities": [
    "list_collections",
    "list_items",
    "resolve_resource",
    "fetch_asset",
    "search",
    "healthcheck"
  ],
  "config_schema": {
    "type": "object",
    "required": ["base_url", "username", "password"],
    "properties": {
      "base_url": { "type": "string", "format": "uri" },
      "username": { "type": "string" },
      "password": { "type": "string", "x-secret": true },
      "root_path": { "type": "string", "default": "/" }
    }
  },
  "permissions": {
    "network": {
      "allow_hosts": ["dav.example.com"],
      "allow_schemes": ["https"]
    },
    "storage": { "cache_mb": 512 }
  },
  "compatibility": {
    "backend_min": "0.1.0",
    "backend_max": "0.x"
  },
  "entry": {
    "type": "connector",
    "name": "webdav"
  }
}
```

### 8.3 插件索引仓（Registry Index）

为降低 v1 复杂度，市场侧采用 GitHub 索引仓模型：

- 每个插件可发布在独立 GitHub 仓库。
- 平台维护一个官方 `plugin-index` 仓库（JSON 清单）。
- 后端定期拉取 index，前端 Discover 仅消费 index 数据。

索引示例：

```json
{
  "version": 1,
  "plugins": [
    {
      "plugin_key": "webdav-connector",
      "name": "WebDAV Connector",
      "repo": "https://github.com/example/webdav-connector",
      "releases": [
        {
          "version": "1.0.0",
          "distribution": "manifest-only",
          "manifest_url": "https://raw.githubusercontent.com/example/webdav-connector/main/manifest.json",
          "signature_url": "https://raw.githubusercontent.com/example/webdav-connector/main/signature.sig"
        },
        {
          "version": "1.1.0",
          "distribution": "package",
          "package_url": "https://github.com/example/webdav-connector/releases/download/v1.1.0/plugin.tar.gz",
          "checksum_sha256": "...",
          "signature_url": "https://github.com/example/webdav-connector/releases/download/v1.1.0/signature.sig"
        }
      ]
    }
  ]
}
```

---

## 9. API 设计草案（v1）

### 9.1 插件市场与安装

- `GET /api/plugins/discover`
- `POST /api/plugins/install`
- `GET /api/plugins/installed`

> 生产用户流量建议优先使用 source-first 简化接口：
>
> - `GET /api/discover/sources`
> - `POST /api/reading-sources/subscribe`
> - `GET /api/reading-sources`
> - `GET /api/reading-sources/{source_id}/books`
> - `GET /api/reading-sources/{source_id}/books/{book_id}/units`
> - `GET /api/reading-sources/{source_id}/bundle?book_id=...`
> - `POST /api/reading-sources/{source_id}/refresh`
> - `DELETE /api/reading-sources/{source_id}`

### 9.2 来源实例管理

- `POST /api/sources`
- `GET /api/sources`
- `GET /api/sources/{source_id}`
- `POST /api/sources/{source_id}/test`
- `POST /api/sources/{source_id}/activate`
- `POST /api/sources/{source_id}/disable`
- `POST /api/sources/{source_id}/sync`

### 9.3 内容访问

- `GET /api/sources/{source_id}/collections`
- `GET /api/sources/{source_id}/items`
- `POST /api/sources/{source_id}/resolve`
- `GET /api/sources/{source_id}/asset/{asset_id}`

### 9.4 resolve 请求示例

```json
{
  "item_id": "item-123",
  "resource": {
    "media_type": "audio",
    "url": "https://cdn.example.com/a.mp3"
  },
  "options": {
    "prefer_cached": true,
    "generate_transcript_if_missing": true
  }
}
```

### 9.5 resolve 响应示例

```json
{
  "bundle": {
    "id": "podcast:ep-123",
    "source_type": "podcast",
    "title": "Episode 123",
    "audio_url": "/api/sources/uuid/asset/audio-1",
    "blocks": [],
    "metadata": {
      "resolved_from": "resource",
      "cached": true
    },
    "assets": []
  }
}
```

---

## 10. 错误码与状态机

### 10.1 标准错误码

- `PLUGIN_SIGNATURE_INVALID`
- `PLUGIN_NOT_WHITELISTED`
- `PLUGIN_CAPABILITY_MISSING`
- `PLUGIN_VERSION_INCOMPATIBLE`
- `SOURCE_CONFIG_INVALID`
- `SOURCE_AUTH_FAILED`
- `SOURCE_UNREACHABLE`
- `SOURCE_RATE_LIMITED`
- `RESOURCE_UNSUPPORTED`
- `RESOLVE_TIMEOUT`
- `ASSET_FORBIDDEN`
- `UPSTREAM_RATE_LIMITED`

### 10.2 SourceInstance 状态流

- `draft -> testing -> active`
- `active -> degraded`（连续失败达到阈值）
- `degraded -> active`（健康检查恢复）
- `* -> disabled`（用户停用）

---

## 11. 安全模型（强制）

### 11.1 供应链安全

- 仅允许官方仓与白名单源。
- 安装时必须校验 `signature + checksum`。
- 支持撤销列表（revoked releases）。

### 11.2 运行时隔离

- 插件运行于受控进程。
- 强制超时、内存上限、并发上限。
- 失败隔离，不影响主 API 进程稳定性。

### 11.3 网络安全

- 所有出站请求经统一网关。
- 默认 deny，按插件声明开放域名。
- SSRF 防护：禁止访问内网段与云 metadata 地址。

### 11.4 凭据安全

- 凭据仅后端持有与解密。
- 数据库存储密文，不回传前端明文。
- 按 `SourceInstance` scope 注入，防越权复用。

### 11.5 内容安全

- HTML 内容统一 sanitize。
- 资源下载执行 MIME 白名单与大小限制。
- `asset` 默认后端代理；大文件可后续加短期签名直链。

### 11.6 审计与可观测

- 记录安装、升级、测试、同步、resolve、asset 访问日志。
- 记录插件外联目标域、耗时、错误码、重试行为。
- 支持按 `plugin_key/source_id/user_id` 追踪。

---

## 12. 三端集成策略

### 12.1 Web

- Nav 空态加入 Discover 入口。
- 新增来源管理页（创建、测试、启停、同步、删除）。
- 学习页面仍消费统一 bundle，不感知插件细节。

### 12.2 Mobile

- 与 Web 同协议。
- 支持配置同一后端地址，复用同一 SourceInstance 数据。

### 12.3 Electron

- 默认与 Web 同路径。
- 可使用桌面文件能力辅助选本地目录/文件创建 SourceInstance。
- 不在 renderer 执行第三方插件代码。

---

## 13. 典型源映射

### 13.1 EPUB / PDF 直链

- 插件返回 `resource(media_type=epub/pdf)`。
- `resolve` 解析章节文本，生成 bundle。

### 13.2 MP3 / MP4 直链

- 插件返回 `resource(media_type=audio/video)` + 可选字幕引用。
- `resolve` 生成时间轴 bundle；无字幕可触发转写任务。

### 13.3 WebDAV / alist/openlist

- 统一归入 `filesystem_remote` 连接器族。
- `collections` = 根目录或逻辑库。
- `items` = 子目录 + 文件条目。
- 文件条目优先输出 `resource`，解析由平台兜底。

---

## 14. 数据库模型草案

### 14.1 plugin_definitions

- `id` (uuid)
- `plugin_key` (unique)
- `name`
- `api_version`
- `manifest_json`
- `is_official`
- `created_at`, `updated_at`

### 14.2 plugin_releases

- `id` (uuid)
- `plugin_key` (fk)
- `version`
- `package_url`
- `checksum_sha256`
- `signature`
- `published_at`
- `is_revoked`

索引建议：`(plugin_key, version)` unique。

### 14.3 source_instances

- `id` (uuid)
- `user_id`
- `plugin_key`
- `plugin_version_pinned`
- `display_name`
- `config_encrypted`
- `status`
- `health_json`
- `sync_policy_json`
- `created_at`, `updated_at`

索引建议：`(user_id, updated_at)`、`(user_id, status)`。

### 14.4 source_sync_states

- `id` (uuid)
- `source_instance_id` (fk)
- `last_sync_at`
- `last_success_at`
- `last_error_code`
- `last_error_message`
- `stats_json`

---

## 15. 缓存与性能策略

- `resolve` 结果缓存键：`checksum` 优先，其次 `url+etag+last_modified`。
- 缓存分层：
  - 元数据缓存（collections/items）
  - 解析缓存（resolved bundle）
  - 资源缓存（按策略）
- 大文件传输：默认代理；后续可在安全条件满足时启用短时签名直链。
- 同步任务：幂等、可中断、可重试、可分页。

---

## 16. 与现有 provider 的迁移计划

### 16.1 总策略

- 先做“内置连接器适配层”，复用现有 provider 逻辑。
- 新旧路由并行，避免一次性切换风险。

### 16.2 迁移阶段

1. 协议和模型落地，提供新 API（并行）。
2. 将 EPUB/Podcast/Audiobook provider 包装成内置插件。
3. 前端逐步从固定 source_type 路由迁移到 `SourceInstance` 驱动。
4. 接入 WebDAV，再接 alist/openlist。

### 16.3 兼容原则

- 旧接口保持可用直到三端完成迁移。
- 旧 `source_id` 字符串规则不再扩散，新增能力优先依赖 `source_instance_id`。

---

## 17. 测试与验收

### 17.1 合约测试

- OpenAPI 契约一致性。
- JSON Schema 校验（manifest/content item/resolve）。

### 17.2 功能测试

- 插件安装/升级/回滚。
- Source 创建/测试/启停/同步。
- resource -> resolve -> bundle 全链路。

### 17.3 安全测试

- 签名失效与白名单拦截。
- SSRF 防护（内网与 metadata 拦截）。
- asset 越权访问。
- 恶意 MIME/超大文件/超时任务。

### 17.4 三端回归

- 空态 Discover。
- 添加来源并可浏览。
- 打开条目并进入学习。
- 失败场景提示与恢复。

---

## 18. 版本策略与发布策略

- 插件版本默认 pin（手动升级）。
- 支持一键回滚到上一稳定版本。
- v1 不默认自动升级插件。
- 插件协议版本使用 `api_version` 显式声明。
- v1 允许 manifest-only 与 package 并存，后续可逐步提高签名与审核门槛。

---

## 19. 已确认决策（冻结）

- 执行模型：后端统一执行（已定）。
- 插件分发：manifest-only JSON 与 zip/tar package 双支持（已定）。
- 信任模型：官方仓 + 白名单 + 签名（已定）。
- 双轨协议：`resource` + `bundle` 同时支持（已定）。
- 资源访问：默认后端代理（已定）。
- Source 范围：先按用户隔离（已定）。
- 更新策略：手动升级 + 回滚（已定）。
- Electron 外网暴露方式：不作为插件 v1 设计前置条件（已定）。

---

## 20. 实施状态（2026-02-28）

已落地：

1. 字段级 API 文档：`docs/plugin-openapi-v1.md`。
2. JSON Schema：`docs/plugin-schemas/manifest.schema.json`、`docs/plugin-schemas/content-item.schema.json`、`docs/plugin-schemas/resolve.schema.json`。
3. Alembic 迁移：`alembic/versions/c3f8b9e1a2d4_add_plugin_system_core_tables.py`（四张核心表 + 索引）。
4. 后端骨架：
   - ORM：`app/models/content/plugin_orm.py`
   - Router：`app/api/routers/content_interfaces/source_plugins.py`
   - Runtime/Registry：`app/services/plugins/*`
5. 内置连接器：
   - `builtin-local-epub`
   - `builtin-github-epub-directory`
6. 三端接入（v1 MVP）：
   - Web 来源管理页：`/sources`（`apps/web/src/views/SourcePluginsView.tsx`）
   - Mobile 来源入口：`/sources`（`apps/mobile/app/sources.tsx`）

当前未完成（下一阶段）：

1. 增强签名校验（生产强制）与撤销列表联动。

已补充实现：

1. `builtin-webdav-filesystem`（`webdav` 连接器）。
2. `builtin-openlist-filesystem`（`openlist` 连接器，兼容 alist/openlist API）。

## 21. GitHub EPUB 示例源

为便于冷启动，内置 GitHub EPUB 连接器默认示例配置为：

- `https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist`

例如：

- `https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist/te_2026.02.28`

该文档作为插件系统 v1 的基线设计，后续变更应通过 ADR 或版本化附录补充，避免协议漂移。
