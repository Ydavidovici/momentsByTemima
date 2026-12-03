import {useCallback, useEffect, useState} from "react";
import {Link, useNavigate, useParams} from "react-router-dom";
import {useAdmin} from "../lib/AdminContext.js";
import ConfirmButton from "../components/ConfirmButton.jsx";
import DeliveryFields from "../components/DeliveryFields.jsx";
import LinkPanel from "../components/LinkPanel.jsx";
import Uploader from "../components/Uploader.jsx";
import {deliveryStatus, formatBytes, formatDate, plural} from "../lib/format.js";

export default function DeliveryPage() {
    const {id} = useParams();
    const {api, handleError} = useAdmin();
    const navigate = useNavigate();
    const [delivery, setDelivery] = useState(null);
    const [files, setFiles] = useState([]);
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [editing, setEditing] = useState(null); // the form's fields while editing

    const load = useCallback(async () => {
        try {
            const result = await api.getDelivery(id);
            setDelivery(result.delivery);
            setFiles(result.files);
            setLoadError("");
        } catch (err) {
            setLoadError(err.status === 404 ? "This delivery doesn't exist (it may have been deleted)." : handleError(err));
        }
    }, [api, handleError, id]);

    useEffect(() => {
        void load();
    }, [load]);

    const run = async (action) => {
        setError("");
        try {
            await action();
        } catch (err) {
            setError(handleError(err));
        }
    };

    const save = (event) => {
        event.preventDefault();
        return run(async () => {
            setDelivery(await api.updateDelivery(id, editing));
            setEditing(null);
        });
    };

    const setDisabled = (disabled) => run(async () => setDelivery(await api.updateDelivery(id, {disabled})));

    const remove = () => run(async () => {
        await api.deleteDelivery(id);
        navigate("/admin", {replace: true});
    });

    const removeFile = (fileId) => run(async () => {
        await api.deleteFile(fileId);
        setFiles((all) => all.filter((file) => file.id !== fileId));
    });

    if (loadError) {
        return (
            <section>
                <p><Link to="/admin" className="admin-back">← All deliveries</Link></p>
                <p className="admin-error" role="alert">{loadError}</p>
            </section>
        );
    }
    if (!delivery) return <p className="admin-muted">Loading…</p>;

    const status = deliveryStatus(delivery);
    const totalBytes = files.reduce((sum, file) => sum + file.size_bytes, 0);

    return (
        <section className="admin-delivery">
            <p><Link to="/admin" className="admin-back">← All deliveries</Link></p>

            {editing ? (
                <form className="admin-card admin-form" onSubmit={save}>
                    <h2>Edit details</h2>
                    <DeliveryFields fields={editing} onChange={setEditing}/>
                    <div className="admin-actions">
                        <button className="btn" type="submit">Save</button>
                        <button type="button" className="admin-link-button" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                </form>
            ) : (
                <div className="admin-toolbar">
                    <div>
                        <h1>{delivery.title}</h1>
                        <p className="admin-muted admin-delivery__meta">
                            {delivery.client_name || "No client name"}
                            {delivery.client_email && <> · {delivery.client_email}</>}
                            {" "}· created {formatDate(delivery.created_at)}
                            {" "}<span className={`admin-badge admin-badge--${status.tone}`}>{status.label}</span>
                        </p>
                    </div>
                    <button type="button" className="admin-link-button" onClick={() => setEditing({
                        title: delivery.title, client_name: delivery.client_name ?? "", client_email: delivery.client_email ?? "",
                    })}>
                        Edit details
                    </button>
                </div>
            )}

            {error && <p className="admin-error" role="alert">{error}</p>}

            <LinkPanel delivery={delivery} photoCount={files.length}/>

            <Uploader deliveryId={id} onUploaded={load}/>

            <div className="admin-card">
                <h2>Photos <span className="admin-muted">· {plural(files.length, "photo")}, {formatBytes(totalBytes)}</span></h2>
                {files.length === 0 ? (
                    <p className="admin-muted">No photos yet.</p>
                ) : (
                    <ul className="admin-photos">
                        {files.map((file) => (
                            <li key={file.id} className="admin-photo">
                                {file.thumb_url
                                    ? <img src={file.thumb_url} alt={file.filename} loading="lazy"/>
                                    : <div className="admin-photo__blank" aria-hidden="true"/>}
                                <span className="admin-photo__name" title={file.filename}>{file.filename}</span>
                                <ConfirmButton label="Remove" question="Remove?" confirmLabel="Remove"
                                               className="admin-link-button" onConfirm={() => removeFile(file.id)}/>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="admin-card admin-danger-zone">
                <h2>Link and delivery</h2>
                <div className="admin-actions">
                    {delivery.disabled_at ? (
                        <button type="button" className="btn btn--quiet" onClick={() => setDisabled(false)}>
                            Enable link
                        </button>
                    ) : (
                        <ConfirmButton label="Disable link" className="btn btn--quiet"
                                       question="The client won't be able to open it until you enable it again."
                                       confirmLabel="Disable" onConfirm={() => setDisabled(true)}/>
                    )}
                    <ConfirmButton label="Delete delivery" className="admin-danger"
                                   question={`Delete this delivery and its ${plural(files.length, "photo")}? This can't be undone.`}
                                   confirmLabel="Delete" onConfirm={remove}/>
                </div>
            </div>
        </section>
    );
}
