import { Bug, ChevronLeft, Database, LineChart, Radio } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import { getVisibleDebugTools } from "./debugTools";

const iconMap = {
  "/debug/review-schedule": Bug,
  "/debug/memory-curve": LineChart,
  "/debug/analytics-tracker": Database,
  "/debug/voxtral-realtime": Radio,
} as const;

export default function DebugIndexView() {
  const navigate = useNavigate();
  const tools = getVisibleDebugTools(import.meta.env.DEV);

  return (
    <div className="min-h-screen bg-bg-base text-text-primary">
      <div className="mx-auto flex max-w-5xl flex-col gap-8 px-6 py-10 md:px-10">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate("/nav")}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-bg-surface text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div>
            <p className="text-xs font-mono uppercase tracking-[0.3em] text-text-muted">
              Development Tools
            </p>
            <h1 className="text-3xl font-serif font-bold">Debug Workspace</h1>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {tools.map((tool) => {
            const Icon = iconMap[tool.path as keyof typeof iconMap] ?? Bug;
            return (
              <Link
                key={tool.path}
                to={tool.path}
                className="group rounded-2xl border border-border bg-bg-surface p-5 transition hover:border-accent-primary/40 hover:bg-bg-elevated"
              >
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-accent-primary/10 text-accent-primary">
                  <Icon className="h-5 w-5" />
                </div>
                <h2 className="text-lg font-semibold group-hover:text-accent-primary">
                  {tool.title}
                </h2>
                <p className="mt-2 text-sm leading-6 text-text-secondary">
                  {tool.description}
                </p>
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}
