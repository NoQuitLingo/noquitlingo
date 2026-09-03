import { Activity, Cpu, Server } from "lucide-react";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

type DashboardStatus = "running" | "completed" | "pending" | "idle";
type TaskStatus = "running" | "completed" | "pending" | "idle";

const STATUS_LABELS: Record<TaskStatus, MessageKey> = {
  running: "aui:components.task.statuses.running",
  completed: "aui:components.task.statuses.completed",
  pending: "aui:components.task.statuses.pending",
  idle: "aui:components.task.statuses.idle",
};

interface DashboardMetrics {
  cpu?: number;
  memory?: number;
}

interface DashboardTask {
  id: string | number;
  name: string;
  status: TaskStatus;
}

interface TaskDashboardProps {
  title: string;
  status: DashboardStatus;
  progress: number;
  logs?: string[];
  metrics?: DashboardMetrics;
  tasks?: DashboardTask[];
}

const TaskDashboard = ({
  title,
  status,
  progress,
  logs = [],
  metrics = {},
  tasks = [],
}: TaskDashboardProps) => {
  const { formatter, t } = useI18n();

  return (
    <div className="bg-surface-raised border border-border rounded-xl overflow-hidden font-mono text-xs md:text-sm">
      {/* Header */}
      <div className="bg-surface-raised p-4 border-b border-border flex justify-between items-center">
        <div className="flex items-center gap-3">
          <Server
            className={`w-5 h-5 ${
              status === "running"
                ? "text-status-info-fg animate-pulse"
                : status === "completed"
                  ? "text-action-primary-bg"
                  : "text-text-muted"
            }`}
          />
          <h3 className="font-bold text-text-primary tracking-wider">
            {title}
          </h3>
        </div>
        <div
          className={`px-2 py-1 rounded text-[10px] uppercase tracking-widest border ${
            status === "running"
              ? "bg-status-info-fg/10 border-status-info-fg text-status-info-fg"
              : status === "completed"
                ? "bg-action-primary-bg/10 border-action-primary-bg text-action-primary-bg"
                : "bg-surface-card border-border text-text-secondary"
          }`}
        >
          {t(STATUS_LABELS[status])}
        </div>
      </div>

      <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Left Column: Progress & Metrics */}
        <div className="space-y-6">
          {/* Progress Bar */}
          <div>
            <div className="flex justify-between mb-2 text-text-secondary">
              <span>{t("aui:components.task.systemProgress")}</span>
              <span>
                {formatter.formatNumber(progress / 100, {
                  style: "percent",
                  maximumFractionDigits: 0,
                })}
              </span>
            </div>
            <div className="h-2 bg-surface-card rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-status-info-fg to-category-review-bg transition-all duration-300 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>

          {/* Metrics Cards */}
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-surface-card p-3 rounded border border-border">
              <div className="flex items-center gap-2 text-text-secondary mb-2">
                <Cpu className="w-4 h-4" />
                <span>{t("aui:components.task.cpuLoad")}</span>
              </div>
              <div className="text-xl text-text-primary font-bold">
                {formatter.formatNumber((metrics.cpu ?? 0) / 100, {
                  style: "percent",
                  maximumFractionDigits: 0,
                })}
              </div>
            </div>
            <div className="bg-surface-card p-3 rounded border border-border">
              <div className="flex items-center gap-2 text-text-secondary mb-2">
                <Activity className="w-4 h-4" />
                <span className="text-text-secondary">
                  {t("aui:components.task.memory")}
                </span>
              </div>
              <div className="text-xl text-text-primary font-bold">
                {t("aui:components.task.memoryMegabytes", {
                  amount: formatter.formatNumber(metrics.memory ?? 0),
                })}
              </div>
            </div>
          </div>

          {/* Task List */}
          <div className="bg-surface-card rounded border border-border overflow-hidden">
            <div className="px-3 py-2 border-b border-border text-text-muted text-[10px] uppercase">
              {t("aui:components.task.subTasks")}
            </div>
            {tasks.map((task) => (
              <div
                key={task.id}
                className="flex items-center justify-between px-3 py-2 border-b border-border last:border-0"
              >
                <span
                  className={`flex items-center gap-2 ${
                    task.status === "completed"
                      ? "text-text-muted line-through"
                      : task.status === "running"
                        ? "text-text-primary"
                        : "text-text-muted"
                  }`}
                >
                  {task.status === "completed"
                    ? "✓"
                    : task.status === "running"
                      ? "▸"
                      : "•"}
                  {task.name}
                </span>
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded ${
                    task.status === "completed"
                      ? "bg-action-primary-bg/10 text-action-primary-bg"
                      : task.status === "running"
                        ? "bg-status-warning-fg/10 text-status-warning-fg"
                        : "text-border"
                  }`}
                >
                  {t(STATUS_LABELS[task.status])}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Right Column: Terminal Logs */}
        <div className="bg-surface-canvas rounded border border-border p-3 flex flex-col h-64">
          <div className="flex items-center gap-2 text-text-muted text-[10px] mb-2 font-mono border-b border-border pb-2">
            <div className="w-2 h-2 rounded-full bg-border" />
            <div className="w-2 h-2 rounded-full bg-border" />
            <span>{t("aui:components.task.terminalOutput")}</span>
          </div>
          <div className="flex-1 overflow-y-auto font-mono text-[10px] space-y-1 scrollbar-thin scrollbar-thumb-border">
            {logs.map((log, i) => (
              <div key={i} className="text-status-info-fg/80">
                <span className="text-text-muted mr-2">$</span>
                {log}
              </div>
            ))}
            {status === "running" && (
              <div className="animate-pulse text-status-info-fg">_</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default TaskDashboard;
