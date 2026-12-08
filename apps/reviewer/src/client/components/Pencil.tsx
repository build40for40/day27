/** A hand-drawn pencil for the rewrite action, in the monocle's line weight. */
export function Pencil({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="pencil-icon"
    >
      <path d="M13.6 3.2c.9-.9 2.3-.8 3.1.1.8.8.8 2.1 0 2.9L7.4 15.6l-4.1 1.1 1-4.1z" />
      <path d="M12 4.9l3.1 3.1" />
      <path d="M4.4 12.7c1 .2 2.3 1.4 2.9 2.8" />
    </svg>
  );
}
