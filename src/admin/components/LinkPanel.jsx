import {useState} from "react";
import {useAdmin} from "../lib/AdminContext.js";
import ConfirmButton from "./ConfirmButton.jsx";
import {gmailDraftUrl} from "../lib/gmail.js";

// The client's link. Only its hash is stored, so the link itself is known
// only in the tab where it was created or reissued; anywhere else the way to
// send it again is to issue a new one, which stops the old one working.
export default function LinkPanel({delivery, photoCount}) {
    const {api, handleError, links, rememberLink} = useAdmin();
    const link = links[delivery.id];
    const [copied, setCopied] = useState(false);
    const [error, setError] = useState("");

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setError("Couldn't copy. Select the link and copy it by hand.");
        }
    };

    const reissue = async () => {
        setError("");
        try {
            rememberLink(delivery.id, await api.newLink(delivery.id));
        } catch (err) {
            setError(handleError(err));
        }
    };

    const reissueButton = (
        <ConfirmButton
            label={link ? "Issue a new link" : "Get a link to send"}
            question={delivery.first_opened_at || link
                ? "The current link will stop working. Continue?"
                : "Any earlier link will stop working. Continue?"}
            confirmLabel="Issue new link"
            onConfirm={reissue}
            className="admin-link-button"
        />
    );

    return (
        <div className="admin-card admin-linkpanel">
            <h2>Client link</h2>
            {delivery.disabled_at && (
                <p className="admin-warning">The link is disabled: the client can't open it until you enable it again.</p>
            )}
            {link ? (
                <>
                    <div className="admin-linkpanel__row">
                        <input className="admin-linkpanel__url" readOnly value={link} aria-label="Client link"
                               onFocus={(e) => e.target.select()}/>
                        <button type="button" className="btn btn--quiet" onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
                        <a className="btn" target="_blank" rel="noopener noreferrer"
                           href={gmailDraftUrl({
                               to: delivery.client_email, clientName: delivery.client_name,
                               title: delivery.title, link,
                           })}>
                            Email to client
                        </a>
                    </div>
                    {photoCount === 0 && <p className="admin-muted">Add the photos before sending the link.</p>}
                    <p className="admin-muted">
                        For privacy the link is only shown now. Save it or send it before you leave this page.
                    </p>
                    {reissueButton}
                </>
            ) : (
                <>
                    <p className="admin-muted">
                        For privacy the link is only shown when it's made, so it isn't shown here.
                        To send it again, get a new link. The old one will stop working.
                    </p>
                    {reissueButton}
                </>
            )}
            {error && <p className="admin-error" role="alert">{error}</p>}
        </div>
    );
}
