import { useEffect, useRef, type ReactNode } from 'react';

interface Props {
  open: boolean;
  title: string;
  action: string;
  busy: boolean;
  /** Lines from a failed attempt, shown in the dialog, which stays open. */
  failure: string[] | null;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}

/** A native modal dialog. Focus starts on Cancel; Escape and Cancel close it. */
export function ConfirmDialog({ open, title, action, busy, failure, onConfirm, onCancel, children }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      cancelRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={dialogRef} className="em-dialog" aria-labelledby="em-confirm-title" onClose={() => open && onCancel()}>
      {open && (
        <>
          <h2 id="em-confirm-title" className="em-dialog-title">{title}</h2>
          <div className="em-dialog-body">{children}</div>
          {failure && (
            <div className="em-dialog-error" role="alert">
              {failure.map((line) => <p key={line}>{line}</p>)}
            </div>
          )}
          <div className="em-dialog-actions">
            <button type="button" className="em-button em-button-primary" disabled={busy} aria-busy={busy || undefined} onClick={onConfirm}>
              {action}
            </button>
            <button ref={cancelRef} type="button" className="em-button em-button-quiet" onClick={onCancel}>Cancel</button>
          </div>
        </>
      )}
    </dialog>
  );
}
