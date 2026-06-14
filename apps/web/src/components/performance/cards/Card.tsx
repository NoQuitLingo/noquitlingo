import type { ReactNode, ComponentType } from "react";

/**
 * Card - Section wrapper with title and icon
 */
interface CardProps {
  title: string;
  icon: ComponentType<{ size?: number; className?: string }>;
  children: ReactNode;
  action?: ReactNode;
}

const Card = ({ title, icon: CardIcon, children, action }: CardProps) => (
  <div className="group relative overflow-hidden rounded-xl border border-border bg-surface-card/95 shadow-soft backdrop-blur-xl transition-all duration-300 hover:border-action-primary-bg/35 hover:shadow-card sm:rounded-2xl">
    <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-action-primary-bg/0 via-action-primary-bg/30 to-action-primary-bg/0 opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl sm:rounded-2xl">
      <div className="absolute top-0 right-0 w-[300px] h-[300px] bg-action-primary-bg/5 blur-[100px] rounded-full opacity-50 group-hover:opacity-100 transition-opacity duration-500" />
    </div>

    <div className="relative z-10 p-4 sm:p-5 md:p-6">
      <div className="mb-4 flex items-center justify-between gap-2 sm:mb-5 sm:gap-3 md:mb-6">
        <div className="flex items-center gap-3">
          <div className="rounded-md border border-action-primary-bg/20 bg-action-primary-bg/10 p-1.5 text-action-primary-bg sm:rounded-lg sm:p-2">
            <CardIcon size={16} className="opacity-80 sm:hidden" />
            <CardIcon size={18} className="hidden opacity-80 sm:block" />
          </div>
          <h3 className="text-base font-serif font-bold tracking-tight text-text-primary sm:text-lg">
            {title}
          </h3>
        </div>
        {action}
      </div>
      <div>{children}</div>
    </div>
  </div>
);

export default Card;
