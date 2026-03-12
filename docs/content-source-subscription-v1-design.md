# 内容源订阅系统 v1 设计文档

## 1. 目标重定义

v1 聚焦最小可实现闭环：

1. 内置一个搜索源（官方入口）返回可订阅来源摘要。
2. 用户订阅来源后，在 Library 切换来源并查看书架资源。
3. 点击资源先选学习模式，再进入现有学习能力。
4. 下载只处理原生资源；派生资源按需生成。

不在 v1 引入来源市场、签名分发、复杂控制面。

---

## 2. 冻结决策（已确认）

### 2.1 标识与唯一性

- 内容源唯一标识使用内置搜索源下发的 `source_id`（永久稳定，不变更）。
- 资源项标识使用内置搜索源下发的 `item_id`（在 `source_id` 范围内永久稳定）。
- 不使用 `name` 做唯一键。
- v1 暂不处理 alias 迁移。

### 2.2 发现与订阅

- 发现接口采用“两段式”：摘要 + 详情。
- 搜索源本身不落库（先内置一个固定入口）。
- 订阅后持久化“内容源详情”和“用户订阅映射”。

### 2.3 资源与模式

- `SourceType` 可扩展，不锁死枚举（初始内置 `reading/podcast/audiobook`）。
- `LearningMode` 完全复用现有命名：
  - `reading`
  - `sentence_study`
  - `podcast_normal`
  - `podcast_intensive`
  - `audiobook_casual`
  - `audiobook_timeline`
- `mode_capabilities` 固定三态：`native | derivable | unsupported`。
- `mode_capabilities` 写入数据库缓存，可重算回写。

### 2.8 冻结枚举（v1）

#### `source_type` 允许值

| 值          | 含义                        |
| ----------- | --------------------------- |
| `reading`   | 文本主导来源（EPUB/文章等） |
| `podcast`   | 音频节目来源                |
| `audiobook` | 有声书来源                  |

约束：

- v1 接口入参只接受以上 3 个值。
- v1 存量数据只写入以上 3 个值。

#### `supports[]` 允许值（复用现有 LearningMode）

| 值                   | 含义                 |
| -------------------- | -------------------- |
| `reading`            | 阅读模式             |
| `sentence_study`     | 逐句学习模式         |
| `podcast_normal`     | 播客普通播放模式     |
| `podcast_intensive`  | 播客精听模式         |
| `audiobook_casual`   | 有声书普通听读模式   |
| `audiobook_timeline` | 有声书时间轴精听模式 |

约束：

- `supports[]` 必须是去重后的字符串数组。
- 数组元素必须属于上表，不允许自由扩展字符串。
- 建议按稳定顺序输出（便于前端 diff 与缓存）：
  - `reading`
  - `sentence_study`
  - `podcast_normal`
  - `podcast_intensive`
  - `audiobook_casual`
  - `audiobook_timeline`

### 2.4 刷新与同步

- `source_items` 采用“进入来源页面时懒刷新 + 手动刷新”。
- 刷新策略：upsert，本次缺失项标记 `inactive`（不硬删）。

### 2.5 下载与派生

- 下载按钮只下载原生支持资源（`native`）。
- 派生模式（`derivable`）在点击使用时触发 `prepare-mode`。
- `prepare-mode` 失败不自动重试，仅手动重试。
- `prepare-mode` 产物纳入统一下载记录体系。

### 2.6 文件一致性

- 文件校验采用分层策略：
  - 打开前：`exists + size` 快速校验。
  - 后台巡检：补充 checksum 严格校验。
- 文件被手动删除后，状态回写为 `missing`。

### 2.7 取消订阅

- 取消订阅仅删除/停用用户映射，不删除源详情、资源项、下载记录。

---

## 3. 领域模型

### 3.1 非持久化接口模型

#### SourceSummary（发现摘要）

- `source_id`
- `source_type`
- `title`
- `cover_url`
- `summary`
- `supports[]`（固定枚举，复用现有 LearningMode）

#### SourceDetail（发现详情）

- `source_id`
- `source_type`
- `title`
- `cover_url`
- `summary`
- `supports[]`
- `detail_json`

### 3.2 持久化模型

#### content_sources

全局内容源详情，一条源只存一份。

- `id` (uuid)
- `source_id` (text, unique)
- `source_type` (text)
- `title` (text)
- `cover_url` (text, nullable)
- `summary` (text, nullable)
- `detail_json` (jsonb)
- `status` (`active|disabled`)
- `created_at`, `updated_at`

约束：`UNIQUE(source_id)`。

#### user_source_subscriptions

用户与内容源的订阅关系。

- `id` (uuid)
- `user_id`
- `source_db_id` (fk -> content_sources.id)
- `status` (`active|disabled`)
- `pinned` (bool)
- `last_opened_at` (nullable)
- `created_at`, `updated_at`

约束：`UNIQUE(user_id, source_db_id)`。

#### source_items

来源下的资源项（书架项基础数据）。

- `id` (uuid)
- `source_db_id` (fk -> content_sources.id)
- `item_id` (text)
- `title` (text)
- `cover_url` (text, nullable)
- `summary` (text, nullable)
- `item_type` (text)
- `size_bytes` (bigint, nullable)
- `checksum` (text, nullable)
- `status` (`active|inactive`)
- `capabilities_json` (jsonb)
- `detail_json` (jsonb)
- `resources_json` (jsonb，原生可下载资源描述)
- `created_at`, `updated_at`

约束：`UNIQUE(source_db_id, item_id)`。

#### download_records

统一下载与派生产物记录（状态真相来源）。

- `id` (uuid)
- `user_id`
- `source_db_id` (fk -> content_sources.id)
- `item_db_id` (fk -> source_items.id)
- `mode` (text, nullable；原生下载可空，派生产物记录具体 mode)
- `storage_backend` (`desktop_local|server_fs|browser_cache`)
- `local_path` (text, nullable)
- `status` (`queued|downloading|completed|failed|missing|deleted`)
- `progress_bytes` (bigint)
- `total_bytes` (bigint, nullable)
- `etag` (text, nullable)
- `checksum` (text, nullable)
- `last_verified_at` (nullable)
- `last_error` (text, nullable)
- `created_at`, `updated_at`

约束：`UNIQUE(user_id, item_db_id, storage_backend, mode)`。

---

## 4. API 草案（v1）

### 4.1 发现与订阅

- `GET /api/discover/sources`
  - 返回可订阅来源摘要列表（内置搜索源）。
- `GET /api/discover/sources/{source_id}`
  - 返回来源详情。
- `POST /api/subscriptions`
  - 按 `source_id` 订阅（后端拉详情并 upsert）。
- `GET /api/subscriptions`
  - 返回当前用户订阅来源列表。
- `DELETE /api/subscriptions/{subscription_id}`
  - 取消订阅（仅变更映射）。

#### 发现响应格式（v1）

```json
{
  "schema_version": "1.0",
  "items": [
    {
      "source_id": "src_01JZ8Y8M4P2Y2J0Q3T6H9K7W1A",
      "source_type": "podcast",
      "title": "The Daily",
      "cover_url": null,
      "summary": "Daily news podcast.",
      "supports": ["podcast_normal", "podcast_intensive"]
    }
  ]
}
```

```json
{
  "schema_version": "1.0",
  "source": {
    "source_id": "src_01JZ8Y8M4P2Y2J0Q3T6H9K7W1A",
    "source_type": "podcast",
    "title": "The Daily",
    "cover_url": null,
    "summary": "Daily news podcast.",
    "supports": ["podcast_normal", "podcast_intensive"],
    "detail_json": {
      "provider": "builtin",
      "language": "en",
      "region": "US"
    }
  }
}
```

#### 订阅响应格式（v1）

```json
{
  "schema_version": "1.0",
  "subscription": {
    "subscription_id": "sub_01JZ8YB9ATK0A9N3K2M8KQ4F7R",
    "source_id": "src_01JZ8Y8M4P2Y2J0Q3T6H9K7W1A",
    "status": "active",
    "pinned": false,
    "last_opened_at": null,
    "created_at": "2026-03-04T10:00:00Z",
    "updated_at": "2026-03-04T10:00:00Z"
  }
}
```

说明：

- `POST /api/subscriptions` 需幂等，同一用户重复订阅同一 `source_id` 返回已有订阅。
- `GET /api/subscriptions` 默认排序：`last_opened_at DESC`，空值回落 `created_at DESC`。
- `cover_url` 缺失时统一返回 `null`。

### 4.2 书架与模式

- `GET /api/subscriptions/{subscription_id}/shelf`
  - 返回该来源书架卡片（`ShelfItem`）。
- `POST /api/subscriptions/{subscription_id}/refresh`
  - 手动刷新来源资源项。
- `GET /api/shelf/items/{item_db_id}/modes`
  - 返回 `mode_capabilities`。
- `POST /api/shelf/items/{item_db_id}/prepare-mode`
  - 触发派生模式准备任务。
- `POST /api/shelf/items/{item_db_id}/open`
  - 返回最终学习入口（path + query）。

#### 书架 item 下载资源格式（v1 极简）

```json
{
  "item_id": "ep_20260304_001",
  "title": "Episode 12",
  "resources": {
    "native": [
      {
        "resource_id": "res_audio_main",
        "kind": "audio",
        "mime": "audio/mpeg",
        "size_bytes": 12345678,
        "checksum": "sha256:...",
        "download_url": "/api/shelf/items/{item_id}/resources/{resource_id}/download"
      }
    ]
  }
}
```

说明：

- v1 仅支持平台代理下载（`download_url`），不返回上游原始地址。
- 下载按钮只针对 `native` 资源。
- `derivable` 模式不提供 `download_url`，通过 `prepare-mode` 生成后复用下载体系。

### 4.3 下载与校验

- `POST /api/shelf/items/{item_db_id}/download`
  - 仅原生资源下载。
- `GET /api/downloads`
- `GET /api/downloads/{download_id}`
- `POST /api/downloads/{download_id}/verify`
  - 执行快速或严格校验。
- `DELETE /api/downloads/{download_id}`

---

## 5. Library 交互规范

- Library 顶部支持来源切换（订阅来源列表）。
- 主区统一书架卡片展示资源。
- 点击卡片必须先展示模式选择器。
- `native` 直接进入学习。
- `derivable` 触发 `prepare-mode`，成功后进入学习。
- `unsupported` 置灰并展示原因。

---

## 6. 下载状态与文件删除同步

### 6.1 状态机

- `queued -> downloading -> completed`
- `downloading -> failed`
- `completed -> missing`（文件缺失/校验失败）
- `missing -> downloading`（手动重下）
- `* -> deleted`（用户主动删除记录）

### 6.2 校验策略

1. 打开前快速校验：`exists + size`。
2. 后台巡检严格校验：checksum。
3. 下载目录变更时执行重扫。
4. 桌面端可选文件监听实时回写 `missing`。

---

## 7. 与现有系统对齐

v1 复用现有后端能力：

- `GET /api/content/catalog/*`
- `GET /api/content/units/*`
- `GET /api/content/bundle`
- `GET /api/content/player/{source_type}/{content_id}`
- `GET /api/content/continue`
- `GET /api/podcast/search`
- `POST /api/podcast/subscribe`
- `GET /api/podcast/feeds`

新增接口仅作为统一编排层，不重复实现底层解析与播放器。

---

## 8. 迁移计划

1. 新增 4 张表：`content_sources`、`user_source_subscriptions`、`source_items`、`download_records`。
2. 接入 `discover` 摘要 + 详情两段式接口。
3. 打通订阅来源与 Library 切换。
4. 打通书架卡片与模式选择。
5. 接入原生下载与下载记录。
6. 接入 `prepare-mode`（按需生成，手动重试）。
7. 加入打开前校验与后台巡检。

---

## 9. 验收标准

- 可通过内置 discover 获取来源摘要与详情。
- 可按 `source_id` 订阅并在 Library 切换来源。
- 来源书架可展示资源卡片并支持手动刷新。
- 点击卡片可展示并执行模式三态行为。
- 下载仅处理原生资源，派生模式按需生成。
- 手动删除文件后状态能自动回写为 `missing`。
- 现有 podcast/reading/audiobook 学习链路可无缝复用。

---

## 10. v1 不做

- 来源市场、签名校验、供应链治理。
- 搜索源多实例配置与存储。
- 自动预生成派生产物。
- 自动重试 `prepare-mode`。
- alias 迁移机制。

---

该文档为内容源订阅系统 v1 实施基线。新增复杂能力应通过后续 ADR 进入 v2，不在 v1 扩容。
