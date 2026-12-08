import { useEffect, useMemo, useRef } from 'react';
import { Pencil } from './Pencil';

interface ReferenceEditorProps {
  text: string;
  applicantName: string;
  isEditing: boolean;
  onChange: (text: string) => void;
  onStartEditing: () => void;
  onDoneEditing: () => void;
  onDiscard: () => void;
}

/** Name parts long enough to be worth warning about ("Al" and "de" aren't). */
function nameParts(applicantName: string): string[] {
  return applicantName
    .split(/[\s-]+/)
    .map((part) => part.replace(/[^\p{L}'’]/gu, ''))
    .filter((part) => part.length >= 3);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The admin's own version of the whole reference. Starts as Clara's
 * blacked-out text, and whatever is here is exactly what goes to Apply.
 */
export function ReferenceEditor({
  text,
  applicantName,
  isEditing,
  onChange,
  onStartEditing,
  onDoneEditing,
  onDiscard,
}: ReferenceEditorProps) {
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

  // Grow with the text so the reference reads like a page, not a box
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + 2}px`;
  }, [text, isEditing]);

  const stillVisible = useMemo(
    () =>
      nameParts(applicantName).filter((part) =>
        new RegExp(`(^|[^\\p{L}])${escapeRegExp(part)}([^\\p{L}]|$)`, 'iu').test(text),
      ),
    [applicantName, text],
  );

  return (
    <div className={`text-card text-card-edited ${isEditing ? 'is-editing' : ''}`}>
      <div className="edited-banner">
        <span>
          <strong>{isEditing ? 'Editing the reference.' : 'Your version.'}</strong>{' '}
          {isEditing
            ? 'Change anything you need. Reviewers see exactly this, and the original stays in the private note.'
            : 'This is exactly what reviewers will see. The original stays in the private note.'}
        </span>
        <span className="edited-actions">
          {isEditing ? (
            <button type="button" className="btn btn-xs btn-primary" onClick={onDoneEditing}>
              Done editing
            </button>
          ) : (
            <button type="button" className="btn btn-xs btn-secondary" onClick={onStartEditing}>
              <Pencil /> Keep editing
            </button>
          )}
          <button type="button" className="btn btn-xs btn-ghost" onClick={onDiscard}>
            Throw away my version
          </button>
        </span>
      </div>

      {stillVisible.length > 0 && (
        <div className="edited-warning" role="status">
          I can still see {stillVisible.map((part) => `“${part}”`).join(' and ')} in your
          version. Fine if it's not about the applicant.
        </div>
      )}

      {isEditing ? (
        <textarea
          ref={areaRef}
          className="reference-body reference-editor"
          value={text}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Your version of the reference"
          spellCheck
          autoFocus
        />
      ) : (
        <div className="reference-body reference-body-edited">{text}</div>
      )}
    </div>
  );
}
