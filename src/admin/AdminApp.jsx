import {useCallback, useEffect, useMemo, useState} from "react";
import {Link, Route, Routes} from "react-router-dom";
import {api, put, usingMock} from "./lib/portal.js";
import {AdminContext} from "./lib/AdminContext.js";
import SignIn from "./pages/SignIn.jsx";
import DeliveriesList from "./pages/DeliveriesList.jsx";
import NewDelivery from "./pages/NewDelivery.jsx";
import DeliveryPage from "./pages/DeliveryPage.jsx";
import Brand from "../components/Brand.jsx";
import "./admin.css";

// Temima's admin panel at /admin. The page itself is public (nginx gates only
// the API), so it checks the session by calling the API: 401 → sign in,
// 403 → signed in with an account that lacks the momentsbytemima admin access.
// If the session runs out mid-task, sign-in opens over the page instead of
// replacing it, so an upload list or a half-edited form survives.
export default function AdminApp() {
    const [status, setStatus] = useState("checking"); // checking | ready | forbidden
    const [needsSignIn, setNeedsSignIn] = useState(false);
    const [links, setLinks] = useState({});

    useEffect(() => {
        document.title = "Deliveries · Moments by Temima";
        const robots = Object.assign(document.createElement("meta"), {name: "robots", content: "noindex, nofollow"});
        document.head.append(robots);
        return () => robots.remove();
    }, []);

    useEffect(() => {
        let live = true;
        api.listDeliveries().then(
            () => live && setStatus("ready"),
            (error) => {
                if (!live) return;
                if (error.status === 401) setNeedsSignIn(true);
                else if (error.status === 403) setStatus("forbidden");
                else setStatus("ready"); // the page shows its own error
            },
        );
        return () => {
            live = false;
        };
    }, []);

    const handleError = useCallback((error) => {
        if (error?.status === 401) setNeedsSignIn(true);
        if (error?.status === 403) setStatus("forbidden");
        return error?.message || "Something went wrong.";
    }, []);

    const rememberLink = useCallback((id, link) => setLinks((all) => ({...all, [id]: link})), []);

    const signOut = async () => {
        await api.logout();
        setLinks({});
        setStatus("checking");
        setNeedsSignIn(true);
    };

    const onSignedIn = () => {
        setNeedsSignIn(false);
        setStatus("ready");
    };

    const context = useMemo(
        () => ({api, put, handleError, links, rememberLink}),
        [handleError, links, rememberLink],
    );

    let body;
    if (status === "forbidden") {
        body = (
            <div className="admin-card admin-notice">
                <h2>No access</h2>
                <p>This account can't manage deliveries. Sign out and sign in with the studio account.</p>
                <button className="btn" onClick={signOut}>Sign out</button>
            </div>
        );
    } else if (status === "checking") {
        body = needsSignIn ? <SignIn onSignedIn={onSignedIn}/> : <p className="admin-muted">Loading…</p>;
    } else {
        body = (
            <Routes>
                <Route index element={<DeliveriesList/>}/>
                <Route path="new" element={<NewDelivery/>}/>
                <Route path="deliveries/:id" element={<DeliveryPage/>}/>
                <Route path="*" element={<p>Page not found. <Link to="/admin">Back to deliveries</Link></p>}/>
            </Routes>
        );
    }

    return (
        <AdminContext.Provider value={context}>
            <div className="admin">
                <header className="admin-header">
                    <Link to="/admin" className="admin-header__brand" aria-label="All deliveries">
                        <Brand/>
                    </Link>
                    <span className="admin-header__title">Client deliveries</span>
                    {usingMock && <span className="admin-badge admin-badge--idle">Mock data</span>}
                    {status !== "checking" && (
                        <button className="admin-link-button" onClick={signOut}>Sign out</button>
                    )}
                </header>
                <main className="admin-main">{body}</main>
            </div>
            {needsSignIn && status === "ready" && (
                <div className="admin-overlay" role="dialog" aria-modal="true" aria-labelledby="signin-title">
                    <SignIn onSignedIn={onSignedIn} expired/>
                </div>
            )}
        </AdminContext.Provider>
    );
}
