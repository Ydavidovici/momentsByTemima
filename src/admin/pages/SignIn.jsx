import {useState} from "react";
import {api} from "../lib/portal.js";

export default function SignIn({onSignedIn, expired = false}) {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            await api.login(email.trim(), password);
            setPassword("");
            onSignedIn();
        } catch (err) {
            setError(err.status === 429 ? "Too many attempts. Please wait a few minutes and try again."
                : err.status === 401 ? "That email and password don't match."
                    : err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <form className="admin-card admin-signin" onSubmit={submit}>
            <h2 id="signin-title">{expired ? "Please sign in again" : "Sign in"}</h2>
            {expired && <p className="admin-muted">Your session ended. Nothing on the page is lost.</p>}
            <label className="admin-field">
                Email
                <input type="email" autoComplete="username" required value={email}
                       onChange={(e) => setEmail(e.target.value)} autoFocus/>
            </label>
            <label className="admin-field">
                Password
                <input type="password" autoComplete="current-password" required value={password}
                       onChange={(e) => setPassword(e.target.value)}/>
            </label>
            {error && <p className="admin-error" role="alert">{error}</p>}
            <button className="btn" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
    );
}
