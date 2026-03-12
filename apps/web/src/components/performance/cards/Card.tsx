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
  <div className="relative overflow-hidden rounded-2xl border border-border bg-bg-surface/95 shadow-xl backdrop-blur-xl transition-all duration-300 group hover:border-accent-primary/35">
    <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-accent-primary/0 via-accent-primary/30 to-accent-primary/0 opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
    <div className="absolute inset-0 overflow-hidden rounded-2xl pointer-events-none">
      <div className="absolute top-0 right-0 w-[300px] h-[300px] bg-accent-primary/5 blur-[100px] rounded-full opacity-50 group-hover:opacity-100 transition-opacity duration-500" />
    </div>

    <div className="relative z-10 p-6">
      <div className="flex items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-3">
          <div className="rounded-lg border border-accent-primary/20 bg-accent-primary/10 p-2 text-accent-primary">
            <CardIcon size={18} className="opacity-80" />
          </div>
          <h3 className="text-lg font-serif font-bold tracking-tight text-text-primary">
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
