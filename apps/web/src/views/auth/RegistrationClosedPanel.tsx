import { BackIconButton } from "../../components/ui";

export interface RegistrationClosedPanelProps {
  onBackToLogin: () => void;
}

export function RegistrationClosedPanel({
  onBackToLogin,
}: RegistrationClosedPanelProps) {
  return (
    <section className="relative w-full overflow-hidden rounded-3xl border border-border bg-surface-card/90 p-6 shadow-2xl backdrop-blur-2xl sm:p-8">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-surface-card/40 to-transparent" />
      <header className="relative z-10 text-left">
        <div className="flex flex-col items-start gap-2 sm:grid sm:grid-cols-[2.5rem_minmax(0,1fr)] sm:items-start sm:gap-4">
          <BackIconButton label="Back to Login" onClick={onBackToLogin} />
          <h1 className="min-w-0 whitespace-nowrap text-xl font-bold tracking-tight text-text-primary sm:text-2xl">
            Registration Closed
          </h1>
        </div>
        <p className="mt-4 text-sm font-light leading-relaxed text-text-muted">
          Public registration is currently disabled. Please contact the
          administrator if you need an account.
        </p>
      </header>
    </section>
  );
}
