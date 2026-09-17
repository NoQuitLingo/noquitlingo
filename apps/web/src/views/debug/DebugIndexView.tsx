import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import { Bug, Database, Mic, PencilLine, Radio } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import { getVisibleDebugTools } from "./debugTools";

const iconMap = {
  "/debug/analytics-tracker": Database,
  "/debug/voxtral-realtime": Radio,
  "/debug/voice-lab": Mic,
  "/debug/practice": PencilLine,
} as const;

export default function DebugIndexView() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const tools = getVisibleDebugTools(import.meta.env.DEV);

  return (
    <div className="min-h-screen bg-surface-canvas text-text-primary">
      <div className="mx-auto flex max-w-5xl flex-col gap-8 px-6 py-10 md:px-10">
        <div className="flex items-center gap-4">
          <button
            aria-label={t("diagnostics:index.backHome")}
            onClick={() => navigate("/nav")}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-surface-card text-text-secondary transition hover:bg-surface-raisedHover hover:text-text-primary"
          >
            <BackChevronIcon className="h-5 w-5" />
          </button>
          <div>
            <p className="text-xs font-mono uppercase tracking-[0.3em] text-text-muted">
              {t("diagnostics:index.eyebrow")}
            </p>
            <h1 className="text-3xl font-serif font-bold">
              {t("diagnostics:index.title")}
            </h1>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {tools.map((tool) => {
            const Icon = iconMap[tool.path as keyof typeof iconMap] ?? Bug;
            return (
              <Link
                key={tool.path}
                to={tool.path}
                className="group rounded-2xl border border-border bg-surface-card p-5 transition hover:border-action-primary-bg/40 hover:bg-surface-raisedHover"
              >
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-action-primary-bg/10 text-action-primary-bg">
                  <Icon className="h-5 w-5" />
                </div>
                <h2 className="text-lg font-semibold group-hover:text-action-primary-bg">
                  {t(tool.titleKey)}
                </h2>
                <p className="mt-2 text-sm leading-6 text-text-secondary">
                  {t(tool.descriptionKey)}
                </p>
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}
