import { useEffect, useState } from "react";
import { accessToken, developmentMode, developmentUrl, finishSignIn, signIn, signOut } from "../../../../api/osm/development";

let callback: Promise<void> | undefined;

export function DevelopmentSession() {
    const [loggedIn, setLoggedIn] = useState(Boolean(accessToken()));
    const [message, setMessage] = useState("");
    const [open, setOpen] = useState(false);
    const [clientId, setClientId] = useState(() => new URLSearchParams(location.search).get("client_id")
        || localStorage.getItem("busfensi.dev.clientId") || "");
    useEffect(() => {
        callback ??= finishSignIn();
        callback.then(() => setLoggedIn(Boolean(accessToken()))).catch(error => setMessage(error.message));
    }, []);
    if (!developmentMode) return <a className="btn btn-sm" href={developmentUrl()}>OSM test workspace</a>;
    return <>
        <button className="btn btn-sm" onClick={() => setOpen(!open)}>OSM test server · {loggedIn ? "Signed in" : "Sign in"}</button>
        {(open || message) && <div className="absolute right-1 top-12 z-50 bg-base-100 border p-3 grid gap-2 max-w-md">
            {message && <p role="status">{message}</p>}
            {loggedIn ? <button className="btn btn-sm" onClick={() => { signOut(); setLoggedIn(false); }}>Sign out</button> : <>
                <label>Development OAuth client ID<input className="input input-bordered w-full" value={clientId}
                    onChange={e => setClientId(e.target.value)} /></label>
                <small>Registered return URL: {developmentUrl()}</small>
                <button className="btn btn-primary btn-sm" disabled={!clientId.trim()} onClick={() => {
                    localStorage.setItem("busfensi.dev.clientId", clientId.trim());
                    signIn(clientId).catch(error => setMessage(error.message));
                }}>Authorise on the test server</button>
            </>}
            <button className="btn btn-sm" onClick={() => { setOpen(false); setMessage(""); }}>Close</button>
        </div>}
    </>;
}
