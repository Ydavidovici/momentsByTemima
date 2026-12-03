import {useEffect, useState} from "react";
import {Link} from "react-router-dom";
import {useAdmin} from "../lib/AdminContext.js";
import {deliveryStatus, formatBytes, formatDate, plural} from "../lib/format.js";

export default function DeliveriesList() {
    const {api, handleError} = useAdmin();
    const [deliveries, setDeliveries] = useState(null);
    const [error, setError] = useState("");

    useEffect(() => {
        let live = true;
        api.listDeliveries().then(
            (rows) => live && setDeliveries(rows),
            (err) => live && setError(handleError(err)),
        );
        return () => {
            live = false;
        };
    }, [api, handleError]);

    return (
        <section>
            <div className="admin-toolbar">
                <h1>Deliveries</h1>
                <Link to="/admin/new" className="btn">New delivery</Link>
            </div>

            {error && <p className="admin-error" role="alert">{error}</p>}
            {!deliveries && !error && <p className="admin-muted">Loading…</p>}
            {deliveries?.length === 0 && (
                <div className="admin-card admin-empty">
                    <p>No deliveries yet.</p>
                    <p className="admin-muted">Create one for a shoot, add the photos, then email the client their link.</p>
                </div>
            )}

            {deliveries?.length > 0 && (
                <ul className="admin-list">
                    {deliveries.map((delivery) => {
                        const status = deliveryStatus(delivery);
                        return (
                            <li key={delivery.id}>
                                <Link to={`/admin/deliveries/${delivery.id}`} className="admin-list__row">
                                    <span className="admin-list__main">
                                        <span className="admin-list__title">{delivery.title}</span>
                                        <span className="admin-muted">
                                            {delivery.client_name || "No client name"} · created {formatDate(delivery.created_at)}
                                        </span>
                                    </span>
                                    <span className="admin-muted admin-list__size">
                                        {plural(delivery.file_count ?? 0, "photo")} · {formatBytes(delivery.total_bytes)}
                                    </span>
                                    <span className={`admin-badge admin-badge--${status.tone}`}>{status.label}</span>
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
