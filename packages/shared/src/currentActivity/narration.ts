import type {
  ActivityHubSnapshotV1,
  RecentActivityItemV1,
  ActivityNarrationItemV1,
  ActivitySnapshotV1,
  PodcastPlaybackActivityState,
} from "./types";

export interface ActivityNarrationProjectorOptions {
  minimumIntervalMs?: number;
  narrationLifetimeMs?: number;
  rememberedKeyLimit?: number;
}

export interface ActivityNarrationProjector {
  project: (
    snapshot: ActivityHubSnapshotV1,
    nowMs?: number,
  ) => ActivityNarrationItemV1 | undefined;
  reset: () => void;
}

interface Candidate {
  key: string;
  kind: ActivityNarrationItemV1["kind"];
  text: string;
  priority: number;
  sourceRefs: string[];
}

function plainText(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/&/g, "＆")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 100 ? `${normalized.slice(0, 99)}…` : normalized;
}

function finiteInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null;
}

function timeLabel(seconds: unknown): string | undefined {
  const value = finiteInteger(seconds);
  if (value === null) return undefined;
  const minutes = Math.floor(value / 60);
  return `${String(minutes).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function genericData(snapshot: ActivitySnapshotV1): Record<string, unknown> {
  const state = snapshot.state;
  return state && "data" in state && state.data ? state.data : {};
}

function quotedText(value: unknown): string | undefined {
  const text = plainText(value);
  return text ? `“${text}”` : undefined;
}

function lookupSectionLabel(value: unknown): string | undefined {
  switch (value) {
    case "dictionary":
      return "词典解释";
    case "usages":
      return "其他语境";
    case "history":
      return "查询历史";
    case "conversation":
      return "追问记录";
    default: {
      const section = plainText(value);
      return section ? `${section} 内容` : undefined;
    }
  }
}

function lookupStyleLabel(value: unknown): string | undefined {
  switch (value) {
    case "default":
      return "默认解释";
    case "simple":
      return "简明解释";
    case "chinese_deep":
      return "中文深度解释";
    default: {
      const style = plainText(value);
      return style ? `${style} 解释` : undefined;
    }
  }
}

function lookupTarget(
  payload: Record<string, unknown>,
  item?: RecentActivityItemV1,
): string | undefined {
  const term = quotedText(payload.term);
  if (term) return term;
  const resource = item?.resource;
  return resource?.type === "word" ||
    resource?.type === "phrase" ||
    resource?.type === "lookup_term"
    ? quotedText(resource.title)
    : undefined;
}

function resourceTitle(item: RecentActivityItemV1): string | undefined {
  const title = plainText(item.resource?.title);
  return title || undefined;
}

function titledTarget(
  label: string,
  item: RecentActivityItemV1,
  fallback = label,
): string {
  const title = resourceTitle(item);
  return title ? `${label}《${title}》` : fallback;
}

function playlistTarget(payload: Record<string, unknown>): string {
  const title = plainText(payload.playlistName);
  return title ? `Playlist《${title}》` : "Playlist";
}

function visualResourceTarget(item: RecentActivityItemV1): string {
  const title = resourceTitle(item);
  if (title) return `《${title}》`;
  if (item.resource?.type === "comic") return "当前漫画";
  if (item.resource?.type === "pdf") return "当前 PDF";
  return "当前内容";
}

function payloadPageNumber(
  payload: Record<string, unknown>,
): number | undefined {
  const pageNumber = finiteInteger(payload.pageNumber);
  if (pageNumber !== null) return pageNumber;
  const pageIndex = finiteInteger(payload.pageIndex);
  return pageIndex === null ? undefined : pageIndex + 1;
}

export function formatOngoingActivityText(primary: ActivitySnapshotV1): string {
  const title = plainText(primary.resource?.title || primary.title);
  const data = genericData(primary);
  const view = plainText(data.view);
  if (primary.domain === "podcast") {
    if (primary.activity === "searching") return "正在搜索 Podcast";
    const target = view
      ? `Podcast ${view}`
      : plainText(data.sourceName) || title || "Podcasts";
    return `正在浏览 ${target}`;
  }
  if (primary.domain === "lookup") {
    const term = quotedText(data.term);
    const details = [
      lookupSectionLabel(data.activeSection),
      lookupStyleLabel(data.explanationStyle),
    ].filter(Boolean);
    return `正在查询${term || "当前词条"}${details.length > 0 ? `（${details.join(" · ")}）` : ""}`;
  }
  if (primary.domain === "reading") {
    return title ? `正在阅读《${title}》` : "正在阅读";
  }
  if (primary.domain === "review") {
    return primary.activity === "choosing_review"
      ? "正在选择复习模式"
      : "正在复习";
  }
  if (primary.domain === "sentence_study") return "正在逐句学习";
  if (primary.domain === "audiobook") {
    if (primary.activity === "browsing") return "正在浏览有声书";
    return title ? `正在收听《${title}》` : "正在收听有声书";
  }
  if (primary.domain === "comic") {
    if (primary.activity === "browsing") return "正在浏览漫画";
    return title ? `正在阅读《${title}》` : "正在阅读漫画";
  }
  if (primary.domain === "pdf") {
    return title ? `正在阅读《${title}》` : "正在阅读 PDF";
  }
  if (primary.domain === "media") {
    if (
      primary.state?.type === "media" &&
      (primary.state.sourceType === "podcast" ||
        primary.state.sourceType === "audiobook" ||
        primary.resource?.type === "podcast_episode" ||
        primary.resource?.type === "audiobook_chapter")
    ) {
      return title ? `正在收听《${title}》` : "正在收听";
    }
    if (
      primary.state?.type === "media" &&
      primary.state.sourceType === "video"
    ) {
      return title ? `正在观看《${title}》` : "正在观看";
    }
    return title ? `正在学习《${title}》` : "正在使用媒体播放器";
  }
  if (primary.domain === "library") {
    return title ? `正在浏览《${title}》` : "正在浏览内容库";
  }
  if (primary.domain === "settings") return "正在调整学习设置";
  if (primary.domain === "insights") return "正在查看学习表现";
  if (primary.domain === "voice") return "正在进行语音练习";
  if (title) return `正在${plainText(primary.activity, "学习")}《${title}》`;
  return `正在${plainText(primary.activity, primary.domain)}`;
}

function podcastCompanionText(
  snapshot: ActivitySnapshotV1,
): string | undefined {
  const state = snapshot.state;
  if (state?.type !== "podcast_playback" || !state.currentEpisode) {
    return undefined;
  }
  const title = plainText(state.currentEpisode.title, "当前 Episode");
  const position = timeLabel(state.playback.positionSec);
  const duration = timeLabel(state.playback.durationSec);
  const rate = state.playback.playbackRate;
  const caption = state.liveCaptions;
  const details = [
    position && duration ? `${position} / ${duration}` : position,
    typeof rate === "number" && Number.isFinite(rate) ? `${rate}×` : undefined,
    caption?.enabled
      ? `Live CC ${caption.status === "synced" ? "已同步" : caption.status}`
      : undefined,
  ].filter(Boolean);
  return `同时播放《${title}》${details.length > 0 ? `，${details.join(" · ")}` : ""}`;
}

export function formatCompanionActivityText(
  snapshot: ActivitySnapshotV1,
): string {
  const podcastText = podcastCompanionText(snapshot);
  if (podcastText) return podcastText;
  const ongoingText = formatOngoingActivityText(snapshot);
  return ongoingText.startsWith("正在")
    ? `同时${ongoingText.slice(2)}`
    : `同时进行：${ongoingText}`;
}

function ongoingCandidate(
  snapshot: ActivityHubSnapshotV1,
): Candidate | undefined {
  const primary = snapshot.context.ongoing.primary;
  if (!primary) return undefined;
  const podcastCompanion = snapshot.context.ongoing.companions.find(
    (entry) => entry.state?.type === "podcast_playback",
  );
  const companionText = podcastCompanion
    ? formatCompanionActivityText(podcastCompanion)
    : undefined;
  const text = [formatOngoingActivityText(primary), companionText]
    .filter(Boolean)
    .join("，");
  const signature = JSON.stringify({
    domain: primary.domain,
    activity: primary.activity,
    resource: primary.resource?.id,
    state: primary.state,
    companion: podcastCompanion?.state,
  }).slice(0, 1200);
  return {
    key: `ongoing:${primary.source.producerId}:${primary.source.sourceId}:${signature}`,
    kind: "ongoing_activity",
    text,
    priority: 40,
    sourceRefs: [primary.source.producerId, primary.source.sourceId],
  };
}

export function formatRecentActivityItemText(
  item: RecentActivityItemV1,
): string {
  const payload = item.payload || {};
  switch (item.type) {
    case "podcast.playback_rate_changed.v1":
      return `播放速度调整为 ${payload.rate ?? "新速度"}×`;
    case "podcast.live_captions_activated.v1":
      return "开启了 Live CC";
    case "podcast.playback_started.v1":
      return "Podcast 开始播放";
    case "podcast.playback_paused.v1":
      return "Podcast 已暂停";
    case "podcast.playback_completed.v1":
      return "Podcast 播放完成";
    case "podcast.live_captions_paused.v1":
      return "Live CC 已暂停";
    case "podcast.live_captions_deactivated.v1":
      return "关闭了 Live CC";
    case "podcast.favorite_added.v1":
      return `收藏了 ${titledTarget("Podcast", item, "当前 Podcast")}`;
    case "podcast.favorite_removed.v1":
      return `取消收藏 ${titledTarget("Podcast", item, "当前 Podcast")}`;
    case "podcast.episode_added_to_playlist.v1":
      return `将 ${titledTarget("Podcast", item, "当前 Podcast")}添加到了 ${playlistTarget(payload)}`;
    case "podcast.episode_removed_from_playlist.v1":
      return `将 ${titledTarget("Podcast", item, "当前 Podcast")}从 ${playlistTarget(payload)}中移除`;
    case "podcast.playlist_created.v1":
      return `创建了 ${titledTarget("Playlist", item)}`;
    case "podcast.playlist_renamed.v1": {
      const previousName = plainText(payload.previousName);
      const name = plainText(payload.name) || resourceTitle(item);
      if (previousName && name) {
        return `将 Playlist《${previousName}》重命名为《${name}》`;
      }
      return name ? `将 Playlist 重命名为《${name}》` : "重命名了 Playlist";
    }
    case "podcast.playlist_deleted.v1":
      return `删除了 ${titledTarget("Playlist", item)}`;
    case "podcast.playlist_reordered.v1": {
      const target = titledTarget("Playlist", item);
      const fromIndex = finiteInteger(payload.fromIndex);
      const toIndex = finiteInteger(payload.toIndex);
      return fromIndex !== null && toIndex !== null
        ? `将 ${target}中的 Episode 从第 ${fromIndex + 1} 位移到了第 ${toIndex + 1} 位`
        : `调整了 ${target}中的 Episode 顺序`;
    }
    case "podcast.feed_subscribed.v1":
      return `订阅了 ${titledTarget("Podcast 频道", item)}`;
    case "podcast.feed_unsubscribed.v1":
      return `取消订阅 ${titledTarget("Podcast 频道", item)}`;
    case "podcast.subscriptions_imported.v1": {
      const imported = finiteInteger(payload.imported);
      return imported === null
        ? "导入了 Podcast 订阅"
        : `导入了 ${imported} 个 Podcast 订阅`;
    }
    case "podcast.download_started.v1":
      return `开始下载 ${titledTarget("Podcast", item, "当前 Podcast")}`;
    case "podcast.download_completed.v1":
      return `完成下载 ${titledTarget("Podcast", item, "当前 Podcast")}`;
    case "podcast.download_cancelled.v1":
      return `取消下载 ${titledTarget("Podcast", item, "当前 Podcast")}`;
    case "podcast.download_failed.v1":
      return `${titledTarget("Podcast", item, "当前 Podcast")}下载失败`;
    case "podcast.download_removed.v1":
      return `删除了 ${titledTarget("Podcast", item, "当前 Podcast")}的离线文件`;
    case "podcast.downloads_cleared.v1": {
      const removedCount = finiteInteger(payload.removedCount);
      return removedCount === null
        ? "清除了 Podcast 离线下载"
        : `清除了 ${removedCount} 个 Podcast 离线下载`;
    }
    case "podcast.transcription_started.v1":
      return payload.operation === "retranscribe"
        ? `开始重新转写 ${titledTarget("Podcast", item, "当前 Podcast")}`
        : `开始转写 ${titledTarget("Podcast", item, "当前 Podcast")}`;
    case "podcast.transcription_completed.v1":
      return `完成了 ${titledTarget("Podcast", item, "当前 Podcast")}的转写`;
    case "podcast.transcription_failed.v1":
      return `${titledTarget("Podcast", item, "当前 Podcast")}转写失败`;
    case "pdf.highlight_created.v1": {
      const pageNumber = payloadPageNumber(payload);
      return `在${visualResourceTarget(item)}${pageNumber === undefined ? "" : `第 ${pageNumber} 页`}创建了高亮`;
    }
    case "pdf.highlight_removed.v1": {
      const pageNumber = payloadPageNumber(payload);
      return `移除了${visualResourceTarget(item)}${pageNumber === undefined ? "" : `第 ${pageNumber} 页`}的高亮`;
    }
    case "visual.ocr_started.v1":
      return `开始识别${visualResourceTarget(item)}中的文字`;
    case "visual.ocr_completed.v1": {
      const processedCount = finiteInteger(payload.processedCount);
      const totalCount = finiteInteger(payload.totalCount);
      const progress =
        processedCount !== null && totalCount !== null
          ? `（${processedCount}/${totalCount} 项）`
          : "";
      return `完成了${visualResourceTarget(item)}的文字识别${progress}`;
    }
    case "visual.ocr_failed.v1":
      return `${visualResourceTarget(item)}的文字识别失败`;
    case "library.index_refresh_started.v1": {
      const title = resourceTitle(item);
      return title ? `开始更新 ${title}` : "开始更新内容库索引";
    }
    case "library.index_refresh_completed.v1": {
      const title = resourceTitle(item);
      const indexedCount = finiteInteger(payload.indexedCount);
      const count = indexedCount === null ? "" : `（${indexedCount} 项）`;
      return `${title ? `完成了 ${title} 更新` : "完成了内容库索引更新"}${count}`;
    }
    case "library.index_refresh_failed.v1": {
      const title = resourceTitle(item);
      return title ? `${title} 更新失败` : "内容库索引更新失败";
    }
    case "media.segment_replayed.v1": {
      const segmentNumber = finiteInteger(payload.segmentNumber);
      return segmentNumber === null
        ? "回听了一个片段"
        : `回听了第 ${segmentNumber} 个片段`;
    }
    case "media.segment_repeated.v1":
      return `${payload.windowSeconds ?? 40} 秒内重复回听同一片段 ${payload.count ?? 3} 次`;
    case "media.range_repeated.v1":
      return `${payload.windowSeconds ?? 40} 秒内反复回听 ${payload.startSec ?? 0} 秒附近 ${payload.count ?? 3} 次`;
    case "media.playback_rewound.v1":
      return `从 ${finiteInteger(payload.fromSec) ?? 0} 秒回听到 ${finiteInteger(payload.toSec) ?? 0} 秒`;
    case "lookup.pronunciation_requested.v1": {
      const term = lookupTarget(payload, item);
      return term ? `播放了${term}的发音` : "播放了查词发音";
    }
    case "reading.lookup_opened.v1":
    case "sentence_study.lookup_opened.v1":
    case "review.lookup_opened.v1":
    case "media.lookup_opened.v1":
    case "pdf.lookup_opened.v1":
    case "comic.lookup_opened.v1": {
      const term = lookupTarget(payload, item);
      return term ? `查询了${term}` : "打开了上下文查词";
    }
    case "lookup.section_viewed.v1": {
      const term = lookupTarget(payload, item);
      const section = lookupSectionLabel(payload.section);
      if (term && section) return `查看了${term}的${section}`;
      if (section) return `查看了查词${section}`;
      return term ? `查看了${term}的查词内容` : "查看了查词内容";
    }
    case "lookup.explanation_style_selected.v1": {
      const term = lookupTarget(payload, item);
      const style = lookupStyleLabel(payload.style);
      if (term && style) return `将${term}的解释切换为${style}`;
      if (style) return `将查词解释切换为${style}`;
      return term ? `切换了${term}的解释方式` : "切换了查词解释方式";
    }
    case "lookup.related_term_selected.v1": {
      const term = lookupTarget(payload, item);
      const selectedTerm = quotedText(payload.selectedTerm);
      if (term && selectedTerm) return `从${term}切换到相关词${selectedTerm}`;
      if (selectedTerm) return `查看了相关词${selectedTerm}`;
      return "查看了相关词条";
    }
    case "lookup.visualization_requested.v1": {
      const term = lookupTarget(payload, item);
      return term ? `请求生成${term}的可视化` : "请求生成查词可视化";
    }
    case "lookup.visualization_completed.v1": {
      const term = lookupTarget(payload, item);
      return term ? `生成了${term}的可视化` : "生成了查词可视化";
    }
    case "contextual_lookup.follow_up_submitted.v1": {
      const term = lookupTarget(payload, item);
      return term ? `围绕${term}提交了追问` : "提交了上下文查词追问";
    }
    case "contextual_lookup.follow_up_completed.v1": {
      const term = lookupTarget(payload, item);
      return term ? `完成了围绕${term}的追问` : "完成了上下文查词追问";
    }
    case "review.help_requested.v1":
      return "请求了复习帮助";
    case "review.help_response.v1":
      return payload.response === "still_unclear"
        ? "使用帮助后仍不清楚"
        : "使用帮助后继续复习";
    case "review.help_skipped.v1":
      return "跳过了复习帮助";
    case "review.context_revealed.v1":
    case "sentence_study.context_revealed.v1":
      return "查看了更多上下文";
    case "review.audio_played.v1":
      return "播放了复习音频";
    case "review.response_recorded.v1":
      return "记录了复习回答";
    case "sentence_study.response_recorded.v1":
      return "记录了逐句学习回答";
    case "review.item_advanced.v1":
    case "sentence_study.item_advanced.v1":
      return "进入了下一项学习内容";
    case "sentence_study.item_revisited.v1":
      return "返回查看上一项学习内容";
    case "review.session_started.v1":
      return "开始了复习";
    case "sentence_study.session_started.v1":
      return "开始了逐句学习";
    case "review.session_completed.v1":
      return "完成了复习";
    case "sentence_study.session_completed.v1":
      return "完成了逐句学习";
    case "review.session_exited.v1":
      return "离开了复习";
    case "sentence_study.session_exited.v1":
      return "离开了逐句学习";
    case "sentence_study.assistance_requested.v1":
    case "reading.assistance_requested.v1":
      return "请求了进一步解释";
    case "media.sentence_bookmarked.v1":
      return "收藏了一个句子";
    case "media.unclear_marked.v1":
      return "标记了不清楚的内容";
    case "vocabulary.review_enrolled.v1":
      return "加入了词汇复习";
    case "vocabulary.mastery_changed.v1":
      return "更新了词汇掌握状态";
    case "voice.practice_response_recorded.v1":
      return "完成了一次语音练习回答";
    case "library.item_opened.v1": {
      const title = plainText(item.resource?.title);
      return title ? `打开了《${title}》` : "打开了学习内容";
    }
    default:
      return item.kind === "pattern"
        ? "检测到一项近期活动模式"
        : "完成了一项近期活动";
  }
}

function recentItemCandidate(item: RecentActivityItemV1): Candidate {
  return {
    key: `recent:${item.id}:${item.updatedAt}`,
    kind: "recent_activity",
    text: formatRecentActivityItemText(item),
    priority: item.kind === "pattern" ? 80 : 60,
    sourceRefs: [item.id],
  };
}

export function createActivityNarrationProjector(
  options: ActivityNarrationProjectorOptions = {},
): ActivityNarrationProjector {
  const minimumIntervalMs = options.minimumIntervalMs ?? 800;
  const narrationLifetimeMs = options.narrationLifetimeMs ?? 6_000;
  const rememberedKeyLimit = Math.max(1, options.rememberedKeyLimit ?? 240);
  const seenKeys = new Set<string>();
  const seenKeyOrder: string[] = [];
  let lastNarratedAtMs = Number.NEGATIVE_INFINITY;
  let counter = 0;

  return {
    project(snapshot, nowMs = Date.now()) {
      const candidates: Candidate[] = [];
      if (snapshot.coverageGap.active) {
        candidates.push({
          key: `diagnostic:coverage:${snapshot.coverageGap.detectedAt || "unknown"}`,
          kind: "diagnostic",
          text:
            snapshot.coverageGap.message ||
            "当前页面仅捕获到路由，尚无领域 Activity",
          priority: 100,
          sourceRefs: snapshot.coverageGap.routePathname
            ? [snapshot.coverageGap.routePathname]
            : [],
        });
      }
      const staleProducer = snapshot.producers.find(
        (producer) => producer.health !== "active",
      );
      if (staleProducer) {
        candidates.push({
          key: `diagnostic:producer:${staleProducer.id}:${staleProducer.instanceId}:${staleProducer.health}`,
          kind: "diagnostic",
          text:
            staleProducer.health === "stale"
              ? `Activity Producer ${plainText(staleProducer.id)} 已过期`
              : `Activity Producer ${plainText(staleProducer.id)} 已断开`,
          priority: 100,
          sourceRefs: [staleProducer.id, staleProducer.instanceId],
        });
      }
      if (snapshot.diagnostics.sequenceGapCount > 0) {
        candidates.push({
          key: `diagnostic:sequence-gap:${snapshot.diagnostics.sequenceGapCount}`,
          kind: "diagnostic",
          text: `Activity 序列缺失 ${snapshot.diagnostics.sequenceGapCount} 帧`,
          priority: 100,
          sourceRefs: [],
        });
      }
      for (const item of snapshot.context.recent) {
        candidates.push(recentItemCandidate(item));
      }
      const ongoing = ongoingCandidate(snapshot);
      if (ongoing) candidates.push(ongoing);

      const candidate = candidates
        .filter((entry) => !seenKeys.has(entry.key))
        .sort((left, right) => right.priority - left.priority)[0];
      if (!candidate) return undefined;
      if (
        candidate.priority < 100 &&
        nowMs - lastNarratedAtMs < minimumIntervalMs
      ) {
        return undefined;
      }

      seenKeys.add(candidate.key);
      seenKeyOrder.push(candidate.key);
      while (seenKeyOrder.length > rememberedKeyLimit) {
        const oldest = seenKeyOrder.shift();
        if (oldest) seenKeys.delete(oldest);
      }
      lastNarratedAtMs = nowMs;
      counter += 1;
      return {
        id: `activity-narration-${nowMs}-${counter}`,
        kind: candidate.kind,
        text: plainText(candidate.text, "Current Activity 已更新"),
        priority: candidate.priority,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + narrationLifetimeMs).toISOString(),
        sourceRefs: candidate.sourceRefs,
      };
    },
    reset() {
      seenKeys.clear();
      seenKeyOrder.splice(0);
      lastNarratedAtMs = Number.NEGATIVE_INFINITY;
      counter = 0;
    },
  };
}
