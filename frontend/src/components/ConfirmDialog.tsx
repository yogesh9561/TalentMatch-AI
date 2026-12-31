import type { ReactNode } from "react";
import { cn } from "../lib/format";
import Modal from "./Modal";

interface Props {
  open: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** Red confirm button for destructive actions. */
  danger?: boolean;
  /** Shows progress on the confirm button and blocks closing. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Small "are you sure?" dialog: Cancel returns to where the user was, Confirm runs the action. */
export default function ConfirmDialog({
  open, title, description, confirmLabel, cancelLabel = "Cancel", danger, busy, onConfirm, onCancel,
}: Props) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      locked={busy}
      size="sm"
      title={title}
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            data-autofocus
            onClick={onConfirm}
            disabled={busy}
            className={cn(
              danger
                ? "inline-flex items-center gap-2 rounded-full bg-rose-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-700 disabled:opacity-60"
                : "btn-primary",
            )}
          >
            {busy ? "Please wait…" : confirmLabel}
          </button>
        </>
      }
    >
      {description && <div className="text-sm text-slate-600">{description}</div>}
    </Modal>
  );
}
