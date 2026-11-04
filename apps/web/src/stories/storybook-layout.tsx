import type { ReactNode } from "react";

export function StorySection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-2xl border border-border bg-surface-card p-5 shadow-soft">
      <div>
        <h2 className="font-serif text-xl font-bold text-text-primary">
          {title}
        </h2>
        {description ? (
          <p className="mt-1 max-w-2xl text-sm text-text-secondary">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}

export function StoryGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{children}</div>
  );
}
