import { useEffect, useState } from "react";
import { accessToken, developmentSite } from "../../../../api/osm/development";
import { indexArea, routeArea } from "../../../../api/osm/routeArea";
import { journal, remoteRelation, routeDraft, sameContents, submitRoute, verifyRoute } from "../../../../api/osm/routeUpload";
import { useOSMMapStore } from "../../../../store/osmmeta";
import type { Relation } from "../../../../type/osm/meta";
import type { NumericString } from "../../../../type/osm/refobj";

type Draft = ReturnType<typeof routeDraft>;

function lines(relation?: Draft) {
    if (!relation) return [];
    return [
        ...(relation.tag ?? []).map(t => `${t["@_k"]}=${t["@_v"]}`).sort(),
        ...(relation.member ?? []).map(m => `${m["@_type"]} ${m["@_ref"]} ${m["@_role"] ?? ""}`.trim())
    ];
}

function Changes({ before, after }: { before?: Relation; after: Draft }) {
    const old = lines(before), updated = lines(after);
    let start = 0, end = 0;
    while (start < old.length && start < updated.length && old[start] === updated[start]) start++;
    while (end < old.length - start && end < updated.length - start && old[old.length - end - 1] === updated[updated.length - end - 1]) end++;
    return <div>
        <p>{before ? `Update relation ${before["@_id"]}` : "Create one bus relation"} · {start + end} unchanged entries omitted</p>
        <div className="grid grid-cols-2 gap-2 overflow-auto text-xs">
            <div>Before<pre>{old.slice(start, old.length - end).join("\n") || "—"}</pre></div>
            <div>After<pre>{updated.slice(start, updated.length - end).join("\n") || "—"}</pre></div>
        </div>
        <small>Only this relation is submitted. Its roads and stops are referenced, not uploaded.</small>
    </div>;
}

export function RouteSubmission({ id, uploadKey }: { id: NumericString; uploadKey: string }) {
    const [comment, setComment] = useState("");
    const [preview, setPreview] = useState<{ before?: Relation; after: Draft }>();
    const [remoteVersion, setRemoteVersion] = useState("");
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const relation = useOSMMapStore(s => s.meta.relation[id]);
    const baseVersion = relation?.["@_version"];
    const routeEdit = useOSMMapStore(s => s.routeEdit);
    const receipt = journal(uploadKey);
    const attempt = receipt.pending ?? receipt.last;
    useEffect(() => {
        let active = true;
        setRemoteVersion("");
        if (Number(id) > 0) remoteRelation(id).then(r => {
            if (active) setRemoteVersion(r["@_version"]!);
        }).catch(() => { if (active) setRemoteVersion("unavailable"); });
        return () => { active = false; };
    }, [id, baseVersion]);
    useEffect(() => { setPreview(undefined); }, [id, relation, routeEdit.stops, routeEdit.path]);

    const run = async (action: () => Promise<void>) => {
        setBusy(true); setStatus("");
        try { await action(); } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
        finally { setBusy(false); }
    };
    const draftNow = () => {
        const { meta, routeEdit: edit } = useOSMMapStore.getState();
        if (edit.editing !== id) throw Error("The selected route has changed.");
        return routeDraft(meta, meta.relation[id], edit.stops, edit.path);
    };
    const review = async () => {
        setPreview(undefined);
        const after = draftNow();
        const before = Number(id) > 0 ? await remoteRelation(id) : undefined;
        if (before) {
            setRemoteVersion(before["@_version"]!);
            if (before["@_version"] !== after["@_version"]) throw Error(`Conflict: server v${before["@_version"]}, local base v${after["@_version"]}. Draft preserved.`);
            if (sameContents(before, after)) throw Error("No changes to upload.");
        }
        const { meta, routeEdit: edit } = useOSMMapStore.getState();
        const fresh = indexArea(await routeArea(developmentSite, meta, edit.stops, edit.path));
        for (const item of after.member) {
            if (fresh[item["@_type"]][item["@_ref"]]?.["@_version"] !== meta[item["@_type"]][item["@_ref"]]?.["@_version"]) {
                throw Error(`Member ${item["@_ref"]} changed or is outside the test area. Review fresh data.`);
            }
        }
        routeDraft(fresh, meta.relation[id], edit.stops, edit.path);
        if (!sameContents(after, draftNow())) throw Error("The draft changed during review.");
        setPreview({ before, after });
    };
    return <section className="grid gap-2 border-t mt-4 pt-3">
        <h3>Upload this bus relation to the OSM test server</h3>
        <p>Local draft base: {relation?.["@_version"] ?? "new"} · Last verified upload: {receipt.last?.version ?? "none"} ·
            Current server version: {Number(id) > 0 ? remoteVersion || "checking…" : "new"}</p>
        <button className="btn btn-sm" disabled={busy || !!receipt.pending} onClick={() => run(review)}>Review changes</button>
        {preview && <div className="grid gap-2">
            <Changes {...preview} />
            <label>Changeset comment<input className="input input-bordered w-full" value={comment} onChange={e => setComment(e.target.value)} /></label>
            <button className="btn btn-primary" disabled={busy || !comment.trim() || !!receipt.pending} onClick={() => run(async () => {
                if (!accessToken()) throw Error("Sign in to the OSM test server using the header.");
                const current = draftNow();
                if (!sameContents(current, preview.after) || current["@_version"] !== preview.after["@_version"]) throw Error("Review the changed draft again.");
                const sent = await submitRoute(uploadKey, current, comment);
                setPreview(undefined); setStatus(`Submitted changeset ${sent.changeset}. Independent read-back is pending.`);
            })}>Upload reviewed relation</button>
            <button className="btn btn-sm" disabled={busy} onClick={() => setPreview(undefined)}>Cancel upload</button>
        </div>}
        {attempt && <>
            <a href={`${developmentSite}/changeset/${attempt.changeset}`} target="_blank" rel="noreferrer">Changeset {attempt.changeset}</a>
            {attempt.id && <a href={`${developmentSite}/relation/${attempt.id}`} target="_blank" rel="noreferrer">Relation {attempt.id}</a>}
            <button className="btn btn-sm" disabled={busy} onClick={() => run(async () => {
                const verified = await verifyRoute(uploadKey);
                useOSMMapStore.getState().acceptVerifiedRoute(id, verified.relation, uploadKey);
                setStatus(`Verified relation ${verified.relation["@_id"]}, version ${verified.relation["@_version"]}, against changeset ${verified.changeset}.`);
            })}>Read back and compare</button>
        </>}
        <p role="status">{status || (receipt.pending ? "Upload recorded; check the server before retrying." : "")}</p>
    </section>;
}
