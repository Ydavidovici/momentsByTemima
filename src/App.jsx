import {lazy, Suspense, useEffect} from "react";
import {Routes, Route, Navigate} from "react-router-dom";
import Nav, {links} from "./components/Nav.jsx";
import Footer from "./components/Footer.jsx";
import Home from "./pages/Home.jsx";
import Portfolio from "./pages/Portfolio.jsx";

// The home page scrolls through its sections. The old per-page URLs redirect
// to their section's anchor; Portfolio is its own page. (/gallery used to
// redirect there; it's now the clients' photo page.)
const legacyPaths = links.slice(1).filter((link) => !link.path).map(({id}) => [id, `/#${id}`]);

function PortfolioPage() {
    // Opening the page from partway down the home page should start at its top.
    useEffect(() => {
        window.scrollTo(0, 0);
    }, []);
    return <Portfolio/>;
}

// Temima's admin panel: its own layout, loaded only when visited so the public
// site's bundle doesn't carry it.
const AdminApp = lazy(() => import("./admin/AdminApp.jsx"));
// A client's photos, from the link Temima sends: /gallery/#<secret>.
const GalleryApp = lazy(() => import("./gallery/GalleryApp.jsx"));

export default function App() {
    return (
        <Routes>
            <Route path="/admin/*" element={<Suspense fallback={null}><AdminApp/></Suspense>}/>
            <Route path="/gallery/*" element={<Suspense fallback={null}><GalleryApp/></Suspense>}/>
            <Route path="*" element={<PublicSite/>}/>
        </Routes>
    );
}

function PublicSite() {
    return (
        <>
            <Nav/>
            <main>
                <Routes>
                    <Route path="/" element={<Home/>}/>
                    <Route path="/portfolio" element={<PortfolioPage/>}/>
                    {legacyPaths.map(([path, to]) => (
                        <Route key={path} path={`/${path}`} element={<Navigate to={to} replace/>}/>
                    ))}
                    <Route path="*" element={<Navigate to="/" replace/>}/>
                </Routes>
            </main>
            <Footer/>
        </>
    );
}
