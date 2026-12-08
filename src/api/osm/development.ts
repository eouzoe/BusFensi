export const developmentSite = "https://master.apis.dev.openstreetmap.org";
export const developmentMode = typeof location !== "undefined" && new URLSearchParams(location.search).get("osm") === "dev";
const tokenKey = "busfensi.dev.oauth.token";
const requestKey = "busfensi.dev.oauth.request";

export function developmentUrl() {
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set("osm", "dev");
    return url.href;
}

function base64url(bytes: Uint8Array) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function accessToken() {
    return developmentMode ? sessionStorage.getItem(tokenKey) : null;
}

export function signOut() {
    sessionStorage.removeItem(tokenKey);
}

export async function signIn(clientId: string) {
    if (!developmentMode || !clientId.trim()) throw Error("A development OAuth client ID is required.");
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = crypto.randomUUID();
    const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const params = new URLSearchParams({
        client_id: clientId.trim(), redirect_uri: developmentUrl(), response_type: "code", scope: "write_api",
        state, code_challenge_method: "S256", code_challenge: base64url(new Uint8Array(challenge))
    });
    sessionStorage.setItem(requestKey, JSON.stringify({ state, verifier, clientId: clientId.trim(), time: Date.now(), returnUrl: location.href }));
    location.assign(`${developmentSite}/oauth2/authorize?${params}`);
}

export async function finishSignIn() {
    if (!developmentMode) return;
    const url = new URL(location.href);
    const code = url.searchParams.get("code"), state = url.searchParams.get("state");
    if (!code && !url.searchParams.has("error")) return;
    const request = JSON.parse(sessionStorage.getItem(requestKey) ?? "null");
    sessionStorage.removeItem(requestKey);
    for (const key of ["code", "state", "error", "error_description"]) url.searchParams.delete(key);
    history.replaceState(null, "", url.href);
    if (!request || state !== request.state || Date.now() - request.time > 600000) throw Error("Sign-in expired. Please sign in again.");
    if (!code) throw Error("Authorisation cancelled. Your draft is still on this device.");
    const response = await fetch(`${developmentSite}/oauth2/token`, {
        method: "POST", redirect: "error",
        body: new URLSearchParams({ grant_type: "authorization_code", client_id: request.clientId,
            redirect_uri: developmentUrl(), code, code_verifier: request.verifier })
    });
    if (!response.ok) throw Error("The development server could not complete sign-in.");
    const result = await response.json();
    if (typeof result.access_token !== "string" || !result.access_token) throw Error("Missing access token.");
    sessionStorage.setItem(tokenKey, result.access_token);
    if (request.returnUrl) {
        const back = new URL(request.returnUrl);
        if (back.origin === location.origin && back.pathname === location.pathname && back.searchParams.get("osm") === "dev"
            && !back.searchParams.has("code") && back.href !== location.href) location.replace(back.href);
    }
}
