/**
 * EpisodeSwipeCard - 可复用的滑动卡片组件
 * 支持左滑显示操作按钮，适配移动端
 */

import {
  useState,
  useRef,
  useCallback,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { SWIPE_HINT_KEY, type SwipeAction } from "./episodeSwipeShared";

interface EpisodeSwipeCardProps {
  /** 卡片唯一ID */
  episodeId: number | string;
  /** 滑出按钮配置列表 */
  actions: SwipeAction[];
  /** 滑出区域宽度，默认 208px (5个按钮 + gap + 关闭按钮) */
  swipeRailWidth?: number;
  /** 卡片内容 */
  children: ReactNode;
  /** 卡片容器额外样式 */
  className?: string;
  /** 是否显示滑动提示 */
  showSwipeHint?: boolean;
  /** 滑动提示文本 */
  swipeHintText?: string;
  /** 滑动阈值（向左滑动的最小距离），默认 36 */
  swipeThreshold?: number;
  /** 自定义触摸开始处理（可选，用于外部状态同步） */
  onTouchStart?: (clientX: number) => void;
  /** 自定义触摸结束处理（可选，用于外部状态同步） */
  onTouchEnd?: (episodeId: number | string, clientX: number) => void;
  /** 当前展开的卡片ID（受控模式） */
  expandedId?: number | string | null;
  /** 设置展开卡片ID（受控模式） */
  onExpandedChange?: (id: number | string | null) => void;
}

export default function EpisodeSwipeCard({
  episodeId,
  actions,
  swipeRailWidth = 208,
  children,
  className = "",
  showSwipeHint = false,
  swipeHintText: _swipeHintText,
  swipeThreshold = 36,
  onTouchStart: externalTouchStart,
  onTouchEnd: externalTouchEnd,
  expandedId,
  onExpandedChange,
}: EpisodeSwipeCardProps) {
  const { direction, t } = useI18n();
  const [internalExpanded, setInternalExpanded] = useState<
    number | string | null
  >(null);
  const gestureStartXRef = useRef<number | null>(null);

  // 支持受控和非受控模式
  const isExpanded =
    expandedId !== undefined
      ? expandedId === episodeId
      : internalExpanded === episodeId;

  const setExpanded = useCallback(
    (id: number | string | null) => {
      if (onExpandedChange) {
        onExpandedChange(id);
      } else {
        setInternalExpanded(id);
      }
    },
    [onExpandedChange],
  );

  const handleCardGestureStart = (clientX: number) => {
    gestureStartXRef.current = clientX;
    externalTouchStart?.(clientX);
  };

  const handleCardGestureEnd = (clientX: number) => {
    if (gestureStartXRef.current === null) return;
    const deltaX = clientX - gestureStartXRef.current;
    const logicalDeltaX = direction === "rtl" ? -deltaX : deltaX;
    gestureStartXRef.current = null;

    // Swipe toward inline-start to reveal actions at inline-end.
    if (logicalDeltaX < -swipeThreshold) {
      setExpanded(episodeId);
      // 首次滑动时设置 localStorage 提示
      if (showSwipeHint) {
        localStorage.setItem(SWIPE_HINT_KEY, "1");
      }
      return;
    }

    // Swipe toward inline-end to close an expanded rail.
    if (logicalDeltaX > 28 && isExpanded) {
      setExpanded(null);
    }

    externalTouchEnd?.(episodeId, clientX);
  };

  // 过滤出显示的 actions
  const visibleActions = actions.filter((action) => action.show !== false);
  const swipeContentStyle = isExpanded
    ? ({ "--episode-swipe-rail-width": `${swipeRailWidth}px` } as CSSProperties)
    : undefined;
  const shouldIgnoreTouchFallback = () =>
    typeof window !== "undefined" && "PointerEvent" in window;

  return (
    <div
      className={`group relative overflow-hidden touch-pan-y ${className}`}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse") {
          gestureStartXRef.current = null;
          return;
        }
        if (isExpanded) {
          // 如果已展开，点击内容区域应该收起
          setExpanded(null);
        }
        handleCardGestureStart(e.clientX);
      }}
      onPointerUp={(e) => {
        if (e.pointerType === "mouse") {
          gestureStartXRef.current = null;
          return;
        }
        handleCardGestureEnd(e.clientX);
      }}
      onPointerCancel={() => {
        gestureStartXRef.current = null;
      }}
      onTouchStart={(e) => {
        if (shouldIgnoreTouchFallback()) return;
        if (isExpanded) {
          // 如果已展开，点击内容区域应该收起
          setExpanded(null);
        }
        handleCardGestureStart(e.changedTouches[0].clientX);
      }}
      onTouchEnd={(e) => {
        if (shouldIgnoreTouchFallback()) return;
        handleCardGestureEnd(e.changedTouches[0].clientX);
      }}
    >
      {/* Mobile swipe action rail - 滑出按钮区域 */}
      <div
        className={`absolute inset-y-0 end-0 z-0 flex items-center gap-1.5 pe-2 transition-transform duration-200 sm:hidden ${
          isExpanded
            ? "translate-x-0"
            : "ltr:translate-x-full rtl:-translate-x-full"
        }`}
        style={{ width: swipeRailWidth + 36 }}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onPointerCancel={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onTouchEnd={(e) => e.stopPropagation()}
      >
        {/* Close button */}
        <button
          type="button"
          onClick={() => setExpanded(null)}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-border-default bg-surface-raised text-text-muted hover:bg-surface-cardHover hover:text-text-primary active:scale-95"
          title={t("common:actions.close")}
        >
          <svg
            className="w-4 h-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
        {visibleActions.map((action, index) => (
          <button
            type="button"
            key={index}
            onClick={action.onClick}
            onContextMenu={action.onContextMenu}
            onPointerDown={action.onPointerDown}
            onPointerUp={action.onPointerUp}
            onPointerLeave={action.onPointerLeave}
            onPointerCancel={action.onPointerCancel}
            disabled={action.disabled}
            aria-busy={action.busy || undefined}
            className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors active:scale-95 ${
              action.className || ""
            } ${action.disabled ? "opacity-50 cursor-not-allowed" : ""}`}
            title={action.title}
          >
            {action.icon}
          </button>
        ))}
      </div>

      {/* Card content - 主内容区域 */}
      <div
        className={`relative z-10 transition-transform duration-200 ${
          isExpanded
            ? "ltr:-translate-x-[var(--episode-swipe-rail-width)] rtl:translate-x-[var(--episode-swipe-rail-width)] sm:ltr:translate-x-0 sm:rtl:translate-x-0"
            : "translate-x-0"
        }`}
        style={swipeContentStyle}
      >
        {children}
      </div>
    </div>
  );
}
