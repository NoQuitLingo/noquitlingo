import type { ComponentProps, ReactNode } from "react";

export function AuthPageFrame({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col bg-surface-canvas px-4 py-6 font-sans text-text-primary sm:px-6 sm:py-10">
      <div className="mx-auto my-auto w-full min-w-0 max-w-md space-y-4">
        {children}
      </div>
    </main>
  );
}

export function AuthPanel({
  className = "",
  ...props
}: ComponentProps<"section">) {
  return (
    <section
      {...props}
      className={`min-w-0 rounded-2xl border border-border-default bg-surface-card px-5 py-6 shadow-soft sm:p-8 ${className}`}
    />
  );
}
