import {useState} from "react";
import {Link, useNavigate} from "react-router-dom";
import {useAdmin} from "../lib/AdminContext.js";
import DeliveryFields from "../components/DeliveryFields.jsx";

export default function NewDelivery() {
    const {api, handleError, rememberLink} = useAdmin();
    const navigate = useNavigate();
    const [fields, setFields] = useState({title: "", client_name: "", client_email: ""});
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            const {delivery, link} = await api.createDelivery(fields);
            rememberLink(delivery.id, link);
            navigate(`/admin/deliveries/${delivery.id}`);
        } catch (err) {
            setError(handleError(err));
            setBusy(false);
        }
    };

    return (
        <section>
            <p><Link to="/admin" className="admin-back">← All deliveries</Link></p>
            <h1>New delivery</h1>
            <form className="admin-card admin-form" onSubmit={submit}>
                <DeliveryFields fields={fields} onChange={setFields}/>
                {error && <p className="admin-error" role="alert">{error}</p>}
                <div className="admin-actions">
                    <button className="btn" type="submit" disabled={busy}>{busy ? "Creating…" : "Create and add photos"}</button>
                </div>
            </form>
        </section>
    );
}
