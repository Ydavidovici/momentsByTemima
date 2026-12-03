// The three fields that make up a delivery's details; "registering a client"
// is just filling these in (clientPortalDesign.md → Workflows).
export default function DeliveryFields({fields, onChange}) {
    const set = (key) => (event) => onChange({...fields, [key]: event.target.value});
    return (
        <>
            <label className="admin-field">
                Title
                <input required maxLength={200} value={fields.title} onChange={set("title")}
                       placeholder="Cohen Family — Oct 2026" autoFocus/>
            </label>
            <label className="admin-field">
                Client's name
                <input maxLength={200} value={fields.client_name} onChange={set("client_name")}
                       autoComplete="off"/>
            </label>
            <label className="admin-field">
                Client's email
                <input type="email" maxLength={254} value={fields.client_email} onChange={set("client_email")}
                       autoComplete="off"/>
            </label>
        </>
    );
}
