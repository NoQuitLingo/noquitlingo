import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  type LucideProps,
} from "lucide-react";

function directionalClassName(className?: string): string {
  return `rtl:-scale-x-100 ${className ?? ""}`.trim();
}

export function BackArrowIcon({ className, ...props }: LucideProps) {
  return <ArrowLeft {...props} className={directionalClassName(className)} />;
}

export function BackChevronIcon({ className, ...props }: LucideProps) {
  return <ChevronLeft {...props} className={directionalClassName(className)} />;
}

export function ForwardArrowIcon({ className, ...props }: LucideProps) {
  return <ArrowRight {...props} className={directionalClassName(className)} />;
}

export function ForwardChevronIcon({ className, ...props }: LucideProps) {
  return (
    <ChevronRight {...props} className={directionalClassName(className)} />
  );
}
