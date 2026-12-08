import penLarge from '../../../../../brand/logo/clara-pen-128.png';
import penSmall from '../../../../../brand/logo/clara-pen-64.png';

/**
 * Clara's mark: a hand-drawn fountain pen mid-stroke, leaving a clay
 * underline. Decorative, so screen readers skip it; the wordmark says "Clara".
 */
export function ClaraMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <img
      src={size > 40 ? penLarge : penSmall}
      srcSet={`${penSmall} 64w, ${penLarge} 128w`}
      sizes={`${size}px`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      className={className ? `clara-mark ${className}` : 'clara-mark'}
      draggable={false}
    />
  );
}
