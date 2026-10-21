import { lazy, Suspense } from "react";

import AppTopNav from "../components/layout/AppTopNav";
import PerformanceReportSkeleton from "../components/performance/PerformanceReportSkeleton";

const PerformanceReport = lazy(() => import("../components/performance"));

/** Keep route chrome visible while the cold chart/calendar modules load. */
export default function PerformanceReportView() {
  return (
    <Suspense
      fallback={
        <div className="relative flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas font-sans text-text-primary">
          <AppTopNav activeTab="stats" />
          <section className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
            <div className="mx-auto max-w-7xl p-4 pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:p-5 md:px-12 md:pt-4 md:pb-12">
              <div
                aria-hidden="true"
                className="mb-3 flex items-center justify-between gap-4 sm:mb-4"
              >
                <div className="flex gap-0.5 sm:gap-1">
                  {[0, 1, 2].map((tab) => (
                    <div
                      key={tab}
                      className={`border-b-2 px-3 py-2.5 sm:px-4 sm:py-3 ${tab === 0 ? "border-border-default" : "border-transparent"}`}
                    >
                      <div className="h-5 w-8 rounded bg-surface-raised" />
                    </div>
                  ))}
                </div>
              </div>
              <PerformanceReportSkeleton />
            </div>
          </section>
        </div>
      }
    >
      <PerformanceReport />
    </Suspense>
  );
}
