import { useEffect, useRef } from 'react';

/**
 * In-app replacement for `window.confirm`.
 *
 * Native dialogs cannot be relied on: browsers suppress them inside embedded
 * contexts, and Chrome disables them for the rest of the page's life once the
 * user ticks "prevent this page from creating additional dialogs". A suppressed
 * `confirm()` returns `false` silently, so the action it guards just never
 * happens and the button looks broken.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm(): void;
  onCancel(): void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Focus the safe option: this dialog guards actions that cannot be undone.
    cancelRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    // Capture phase, so an editor behind this does not also close on Escape.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return (
    <div
      className="modal-backdrop modal-backdrop--top"
      onClick={(e) => e.target === e.currentTarget && onCancel()}
    >
      <div className="modal modal--confirm" role="alertdialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
        </div>

        <div className="modal-body">
          <p style={{ margin: 0 }}>{message}</p>
        </div>

        <div className="modal-foot">
          <button ref={cancelRef} className="btn" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            className={danger ? 'btn btn--danger-solid' : 'btn btn--primary'}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
