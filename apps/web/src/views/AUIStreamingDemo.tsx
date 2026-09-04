/**
 * AUI Streaming Demo - Test Page
 * Demonstrates SSE and WebSocket streaming with extended AUI events
 * Layout inspired by Playground page
 */

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BackChevronIcon } from "../components/ui/DirectionalIcons";
import { useI18n } from "@lumoralingo/i18n/react";
import AUIStreamHydrator from "../components/aui/AUIStreamHydrator";
import { apiGet } from "../api/auth";
import { navigateBackOr } from "../utils/navigation";
import { reportWebActionFailure } from "../utils/actionFailureReporting";

interface WordBook {
  code: string;
  name: string;
}

interface DemoConfig {
  id: string;
  label: string;
  icon: string;
  description: string;
  getUrl: () => string;
}

const AUIStreamingDemo = () => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [streamUrl, setStreamUrl] = useState("");
  const [selectedDemo, setSelectedDemo] = useState("");
  const [books, setBooks] = useState<WordBook[]>([]);
  const [selectedBook, setSelectedBook] = useState("");

  // Fetch books on mount
  useEffect(() => {
    const fetchBooks = async () => {
      try {
        const data = await apiGet("/api/books/");
        setBooks(data);
        if (data.length > 0) setSelectedBook(data[0].code);
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "aui.demo.books.load",
          severity: "warning",
        });
      }
    };
    fetchBooks();
  }, []);

  // Demo configurations
  const demos: DemoConfig[] = [
    {
      id: "book-practice",
      label: t("aui:demo.items.bookPractice.label"),
      icon: "📖",
      description: t("aui:demo.items.bookPractice.description"),
      getUrl: () =>
        `/api/aui/stream/contexts?book=${selectedBook}&user_level=1`,
    },
    {
      id: "story",
      label: t("aui:demo.items.story.label"),
      icon: "📖",
      description: t("aui:demo.items.story.description"),
      getUrl: () =>
        "/api/aui/stream/story?content=" +
        encodeURIComponent(
          "Once upon a time, in a small village, there lived a curious young girl named Emma. She loved exploring the nearby forest.",
        ) +
        "&title=Test Story&user_level=1&chunk_size=3",
    },
    {
      id: "vocab",
      label: t("aui:demo.items.vocabulary.label"),
      icon: "📚",
      description: t("aui:demo.items.vocabulary.description"),
      getUrl: () =>
        "/api/aui/stream/vocabulary?words=explore,discover,mysterious,treasure,curious&user_level=1",
    },
    {
      id: "state-sync",
      label: t("aui:demo.items.stateSync.label"),
      icon: "🔄",
      description: t("aui:demo.items.stateSync.description"),
      getUrl: () => "/api/aui/stream/state-demo",
    },
    {
      id: "vocab-patch",
      label: t("aui:demo.items.vocabPatch.label"),
      icon: "🃏",
      description: t("aui:demo.items.vocabPatch.description"),
      getUrl: () => "/api/aui/stream/vocab-patch?level=1",
    },
    {
      id: "state-snapshot",
      label: t("aui:demo.items.stateSnapshot.label"),
      icon: "📸",
      description: t("aui:demo.items.stateSnapshot.description"),
      getUrl: () =>
        "/api/aui/demo/stream/state-snapshot?title=Demo%20Story&level=1",
    },
    {
      id: "activity",
      label: t("aui:demo.items.activity.label"),
      icon: "🎯",
      description: t("aui:demo.items.activity.description"),
      getUrl: () =>
        "/api/aui/demo/stream/activity?task=Test%20Data%20Processing&steps=5",
    },
    {
      id: "tool-call",
      label: t("aui:demo.items.toolCall.label"),
      icon: "🔧",
      description: t("aui:demo.items.toolCall.description"),
      getUrl: () =>
        "/api/aui/demo/stream/tool-call?tool=search_vocabulary&query=example",
    },
    {
      id: "agent-success",
      label: t("aui:demo.items.agentSuccess.label"),
      icon: "✅",
      description: t("aui:demo.items.agentSuccess.description"),
      getUrl: () =>
        "/api/aui/demo/stream/agent-run?task=Generate%20Test%20Story&fail=false",
    },
    {
      id: "agent-error",
      label: t("aui:demo.items.agentError.label"),
      icon: "❌",
      description: t("aui:demo.items.agentError.description"),
      getUrl: () =>
        "/api/aui/demo/stream/agent-run?task=Generate%20Test%20Story&fail=true",
    },
    {
      id: "multi-messages",
      label: t("aui:demo.items.multiMessages.label"),
      icon: "💬",
      description: t("aui:demo.items.multiMessages.description"),
      getUrl: () => "/api/aui/demo/stream/multi-messages",
    },
    {
      id: "interactive",
      label: t("aui:demo.items.interactive.label"),
      icon: "🖱️",
      description: t("aui:demo.items.interactive.description"),
      getUrl: () => "/api/aui/demo/stream/interactive",
    },
    {
      id: "interrupt",
      label: t("aui:demo.items.interrupt.label"),
      icon: "📋",
      description: t("aui:demo.items.interrupt.description"),
      getUrl: () =>
        "/api/aui/demo/stream/interrupt?reason=confirmation_required&difficulty=intermediate",
    },
    {
      id: "contexts",
      label: t("aui:demo.items.contexts.label"),
      icon: "📝",
      description: t("aui:demo.items.contexts.description"),
      getUrl: () => "/api/aui/stream/contexts?word=simmer&user_level=1",
    },
    {
      id: "ldoce-dict",
      label: t("aui:demo.items.ldoce.label"),
      icon: "📖",
      description: t("aui:demo.items.ldoce.description"),
      getUrl: () => "/api/aui/stream/ldoce-demo?word=simmer",
    },
  ];

  const handleSelectDemo = (demo: DemoConfig) => {
    setSelectedDemo(demo.id);
    setStreamUrl(demo.getUrl());
  };

  const handleReset = () => {
    setSelectedDemo("");
    setStreamUrl("");
  };

  return (
    <div className="min-h-screen bg-surface-canvas text-text-primary p-4 md:p-8 font-mono flex flex-col md:flex-row gap-8">
      {/* Control Panel */}
      <div className="w-full md:w-1/3 space-y-6">
        <header className="mb-4 md:mb-8 border-b border-border pb-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label={t("aui:demo.back")}
              onClick={() => navigateBackOr(navigate)}
              className="text-text-secondary hover:text-action-primary-bg transition-colors"
            >
              <BackChevronIcon className="w-5 h-5" />
            </button>
            <h1 className="text-xl md:text-2xl font-serif font-bold text-text-primary">
              {t("aui:demo.title")}
            </h1>
          </div>
          <p className="text-xs text-text-muted mt-2">
            {t("aui:demo.subtitle")}
          </p>
        </header>

        {/* Transport Layer Indicator */}
        <div>
          <p className="text-[10px] text-text-muted mt-2">
            {t("aui:demo.transport")}
          </p>
        </div>

        {/* Book Selector */}
        {books.length > 0 && (
          <div className="bg-surface-raised p-3 rounded border border-border">
            <label className="block text-xs uppercase text-text-muted mb-2">
              {t("aui:demo.selectWordBook")}
            </label>
            <select
              value={selectedBook}
              onChange={(e) => setSelectedBook(e.target.value)}
              className="w-full bg-surface-raised border border-border text-text-primary p-2 rounded text-sm"
            >
              {books.map((book) => (
                <option key={book.code} value={book.code}>
                  {book.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Demo Selection Grid */}
        <div>
          <label className="block text-xs uppercase text-text-muted mb-3">
            {t("aui:demo.selectDemo")}
          </label>
          <div className="grid grid-cols-2 gap-2">
            {demos.map((demo) => (
              <button
                key={demo.id}
                onClick={() => handleSelectDemo(demo)}
                className={`p-4 md:p-3 text-start rounded border transition-all active:scale-95 ${
                  selectedDemo === demo.id
                    ? "bg-action-primary-bg text-text-inverse border-action-primary-bg font-bold"
                    : "bg-surface-raised text-text-secondary border-border hover:border-text-muted hover:text-text-primary"
                }`}
              >
                <div className="text-xl md:text-lg mb-1">{demo.icon}</div>
                <div className="text-sm md:text-xs font-bold">{demo.label}</div>
                <div className="text-[10px] opacity-60 mt-1 hidden md:block">
                  {demo.description}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Controls */}
        <div className="space-y-3">
          {streamUrl && (
            <button
              onClick={handleReset}
              className="w-full bg-surface-raised text-text-primary border border-border py-2 rounded hover:bg-border transition text-sm"
            >
              {t("aui:demo.reset")}
            </button>
          )}
        </div>

        {/* Current Stream Info */}
        {streamUrl && (
          <div className="mt-8">
            <label className="block text-xs uppercase text-text-muted mb-2">
              {t("aui:demo.activeStream")}
            </label>
            <div className="bg-surface-card border border-border p-3 rounded-xl space-y-2 shadow-soft">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded text-[10px] uppercase font-bold bg-action-secondary-bg/15 text-action-secondary-bg border border-action-secondary-bg/30">
                  {t("aui:demo.websocketShort")}
                </span>
                <span className="text-[10px] text-text-muted">
                  {selectedDemo}
                </span>
              </div>
              <div className="text-[10px] text-action-primary-bg break-all font-mono">
                {streamUrl}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Viewport */}
      <div className="w-full md:flex-1 bg-surface-raised border border-border rounded-lg relative overflow-hidden flex flex-col h-[60vh] md:h-auto">
        <div className="p-4 border-b border-border flex justify-between items-center bg-surface-card">
          <span className="text-xs uppercase tracking-widest text-text-muted">
            {t("aui:demo.streamOutput")}
          </span>
          <div className="flex items-center gap-3">
            <span className="px-2 py-0.5 rounded text-[10px] uppercase bg-action-secondary-bg/15 text-action-secondary-bg border border-action-secondary-bg/20">
              {t("aui:demo.websocket")}
            </span>
            <div className="flex gap-2">
              <span className="w-2 h-2 rounded-full bg-status-error-fg"></span>
              <span className="w-2 h-2 rounded-full bg-status-warning-fg"></span>
              <span className="w-2 h-2 rounded-full bg-action-primary-bg"></span>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-surface-raised to-surface-card">
          <div className="min-h-full w-full p-4 md:p-8 flex items-center justify-center">
            {streamUrl ? (
              <div className="w-full max-w-2xl">
                <AUIStreamHydrator streamUrl={streamUrl} key={streamUrl} />
              </div>
            ) : (
              <div className="text-border text-center">
                <p className="text-4xl opacity-20 font-serif">
                  {t("aui:demo.awaitingSignal")}
                </p>
                <p className="text-xs opacity-10 mt-4">
                  {t("aui:demo.selectToStart")}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AUIStreamingDemo;
