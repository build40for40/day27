interface MonocleProps {
  size?: number;
  className?: string;
}

/** Clara's mark: a hand-drawn monocle, lens washed in Slip, with a beaded chain. */
export function Monocle({ size = 32, className }: MonocleProps) {
  return (
    <svg
      className={className}
      width={size}
      height={(size * 52) / 44}
      viewBox="0 0 44 52"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="20" cy="20" r="13" fill="var(--slip)" />
      <path
        d="M20.6 6.6C28.6 6 34.4 12.2 34 20.4c-.4 8.2-7 13.9-14.7 13.4C11.4 33.3 5.7 27.1 6.1 19.2 6.5 11.6 12.4 6.3 21.4 7.1"
        fill="none"
        stroke="var(--ink)"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        d="M13.5 15.5c1.2-2.6 3.4-4.2 6.2-4.6"
        fill="none"
        stroke="var(--oat-paper)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M30.5 30.5c3.2 5 2.4 10.5 7.5 15.5"
        fill="none"
        stroke="var(--ink)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeDasharray="0.1 4"
      />
    </svg>
  );
}
