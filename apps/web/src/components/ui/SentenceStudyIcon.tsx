export function SentenceStudyIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={24}
      height={24}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx={10} cy={10} r={7.25} />
      <path d="m15.2 15.2 6 6M6.9 8.4h6.2m-6.2 3.3h4.2" />
    </svg>
  );
}
