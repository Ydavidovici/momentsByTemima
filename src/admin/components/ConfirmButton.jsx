import {useState} from "react";

// A destructive action that asks inline before it runs (no browser dialogs).
export default function ConfirmButton({label, question, confirmLabel = "Yes", onConfirm, className = "", disabled}) {
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);

    if (!asking) {
        return (
            <button type="button" className={className} disabled={disabled} onClick={() => setAsking(true)}>
                {label}
            </button>
        );
    }

    const confirm = async () => {
        setBusy(true);
        try {
            await onConfirm();
        } finally {
            setBusy(false);
            setAsking(false);
        }
    };

    return (
        <span className="admin-confirm" role="group" aria-label={question}>
            <span>{question}</span>
            <button type="button" className="admin-danger" onClick={confirm} disabled={busy}>
                {busy ? "Working…" : confirmLabel}
            </button>
            <button type="button" className="admin-link-button" onClick={() => setAsking(false)} disabled={busy}>
                Cancel
            </button>
        </span>
    );
}
