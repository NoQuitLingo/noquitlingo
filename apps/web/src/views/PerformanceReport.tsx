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
            <div className="mx-auto max-w-7xl p-4 pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:p-5 md:p-12">
              <div aria-hidden="true" className="mb-3 flex justify-end sm:mb-4">
                <div className="h-10 w-52 rounded-xl border border-border-default bg-surface-raised" />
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
