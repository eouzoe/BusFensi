import { XMLBuilder, XMLParser } from "fast-xml-parser";
import type { Member, Relation, Tag } from "../../type/osm/meta";
import type { FeatureMetaGroup, NumericString } from "../../type/osm/refobj";
import { BusNetwork } from "../../utils/osm/busRouting";
import { accessToken, developmentMode, developmentSite } from "./development";

type Draft = Pick<Relation, "@_id" | "@_version" | "member" | "tag">;
type Attempt = { changeset: string; draft: Draft; id?: string; version?: string };
type Journal = { pending?: Attempt; last?: Attempt };
const parser = new XMLParser({
    ignoreAttributes: false,
    isArray: (name, _path, _leaf, attribute) => !attribute && ["member", "tag", "node", "way", "relation", "create", "modify", "delete"].includes(name)
});
const builder = new XMLBuilder({ ignoreAttributes: false, suppressBooleanAttributes: false });
const positiveId = (value?: string) => !!value && /^[1-9]\d*$/.test(value);

function cleanMember(m: Member): Member {
    return { "@_type": m["@_type"], "@_ref": m["@_ref"], "@_role": m["@_role"] ?? "" };
}

function cleanTags(tags: Tag[] = []) {
    return tags.map(t => ({ "@_k": t["@_k"], "@_v": t["@_v"] }))
        .sort((a, b) => a["@_k"] < b["@_k"] ? -1 : a["@_k"] > b["@_k"] ? 1 : 0);
}

export function sameContents(a: Draft, b: Draft) {
    return JSON.stringify((a.member ?? []).map(cleanMember)) === JSON.stringify((b.member ?? []).map(cleanMember))
        && JSON.stringify(cleanTags(a.tag)) === JSON.stringify(cleanTags(b.tag));
}

export function routeDraft(meta: FeatureMetaGroup, relation: Relation, stops: Member[], path: Member[]): Draft {
    const tags = cleanTags(relation.tag);
    const values = Object.fromEntries(tags.map(t => [t["@_k"], t["@_v"]]));
    if (values.type !== "route" || values.route !== "bus") throw Error("Set type=route and route=bus before uploading.");
    if (tags.some(t => !t["@_k"] || !t["@_v"] || t["@_v"] === "*") || Object.keys(values).length !== tags.length) {
        throw Error("Complete or remove blank, duplicate or placeholder tags.");
    }
    const members = [...stops, ...path].map(cleanMember);
    for (const m of members) {
        const feature = meta[m["@_type"]][m["@_ref"]];
        if (!positiveId(m["@_ref"]) || !feature || feature["@_action"]) throw Error(`Member ${m["@_ref"]} is missing, new or locally modified.`);
    }
    for (const [index, m] of stops.entries()) {
        if (!/^(stop|platform)(_entry_only|_exit_only)?$/.test(m["@_role"] ?? "")) throw Error(`Check the role of stop ${m["@_ref"]}.`);
        const node = meta.node[m["@_ref"]];
        const tags = Object.fromEntries((node?.tag ?? []).map(t => [t["@_k"], t["@_v"]]));
        const platform = tags.public_transport === "platform" || tags.highway === "bus_stop";
        const role = m["@_role"]!;
        if (tags.bus === "no" || (role.startsWith("platform") ? !platform : tags.public_transport !== "stop_position")) {
            throw Error(`Stop ${m["@_ref"]} does not match its ${role} role.`);
        }
        const prev = stops[index - 1];
        if (prev && prev["@_ref"] === m["@_ref"] && prev["@_type"] === m["@_type"] && prev["@_role"] === role) {
            throw Error(`Stop ${m["@_ref"]} occurs twice in succession.`);
        }
    }
    for (const m of path) {
        if (m["@_role"] && m["@_role"] !== "hail_and_ride") throw Error(`Check the role of road ${m["@_ref"]}.`);
        if (meta.way[m["@_ref"]]?.nd.some(n => !positiveId(n["@_ref"]) || meta.node[n["@_ref"]]?.["@_action"])) {
            throw Error(`Road ${m["@_ref"]} depends on a locally edited node.`);
        }
    }
    new BusNetwork(meta).validate(stops, path);
    if (positiveId(relation["@_id"]) && !positiveId(relation["@_version"])) throw Error("The base version is missing.");
    return { "@_id": relation["@_id"], "@_version": relation["@_version"], member: members, tag: tags };
}

export function journal(key: string): Journal {
    return JSON.parse(localStorage.getItem(`busfensi.dev.upload.${key}`) ?? "{}");
}

function record(key: string, value: Journal) {
    localStorage.setItem(`busfensi.dev.upload.${key}`, JSON.stringify(value));
}

async function request(path: string, method = "GET", body?: string) {
    if (!developmentMode) throw Error("Open the isolated OSM test workspace first.");
    const headers: Record<string, string> = { Accept: "text/xml" };
    if (method !== "GET") {
        const token = accessToken();
        if (!token) throw Error("Sign in to the development server first.");
        headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) headers["Content-Type"] = "text/xml";
    }
    const res = await fetch(`${developmentSite}/api/0.6/${path}`, {
        method, body, headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.text();
}

export async function remoteRelation(id: string, version?: string): Promise<Relation> {
    if (!positiveId(id) || (version !== undefined && !positiveId(version))) throw Error("Invalid relation or version.");
    const result = parser.parse(await request(`relation/${id}${version ? `/${version}` : ""}`)).osm?.relation?.[0] as Relation;
    if (result?.["@_id"] !== id || !positiveId(result["@_version"])) throw Error("The server returned an unexpected relation.");
    return result;
}

function locked<T>(key: string, action: () => Promise<T>) {
    if (!navigator.locks) throw Error("Use HTTPS or a local secure context to submit a route.");
    return navigator.locks.request(`busfensi.dev.upload.${key}`, { ifAvailable: true }, lock => {
        if (!lock) throw Error("This route is already being submitted or checked in another tab.");
        return action();
    });
}

export function submitRoute(key: string, draft: Draft, comment: string) {
    return locked(key, async () => {
        const state = journal(key);
        if (state.pending) throw Error("Check the previous changeset before submitting again.");
        if (!comment.trim()) throw Error("Describe the change first.");
        const update = positiveId(draft["@_id"]);
        if (!update && state.last) throw Error("This draft has already been uploaded. Read back the existing relation.");
        if (update) {
            const current = await remoteRelation(draft["@_id"]);
            if (current["@_version"] !== draft["@_version"]) throw Error(`Conflict: server v${current["@_version"]}, draft v${draft["@_version"]}. Your draft is preserved.`);
            if (sameContents(current, draft)) throw Error("The server already contains these changes.");
        }
        const changeset = (await request("changeset/create", "PUT", builder.build({ osm: { changeset: { tag: [
            { "@_k": "created_by", "@_v": "BusFensi" }, { "@_k": "comment", "@_v": comment.trim() }
        ] } } }))).trim();
        if (!positiveId(changeset)) throw Error("The server returned an invalid changeset ID.");
        const pending: Attempt = { changeset, draft };
        record(key, { ...state, pending });
        const change = builder.build({ osmChange: { "@_version": "0.6", "@_generator": "BusFensi",
            [update ? "modify" : "create"]: { relation: { ...draft, "@_version": update ? draft["@_version"] : undefined, "@_changeset": changeset } }
        } });
        const reply = parser.parse(await request(`changeset/${changeset}/upload`, "POST", change)).diffResult?.relation;
        if (reply?.length !== 1 || reply[0]["@_old_id"] !== draft["@_id"] || !positiveId(reply[0]["@_new_id"])
            || !positiveId(reply[0]["@_new_version"])) throw Error("Unexpected upload response. Check the changeset before retrying.");
        pending.id = reply[0]["@_new_id"];
        pending.version = reply[0]["@_new_version"];
        record(key, { ...state, pending });
        await request(`changeset/${changeset}/close`, "PUT");
        return pending;
    });
}

export function verifyRoute(key: string) {
    return locked(key, async () => {
        const state = journal(key);
        const attempt = state.pending ?? state.last;
        if (!attempt) throw Error("No upload has been recorded for this draft.");
        const { changeset, draft } = attempt;
        const info = parser.parse(await request(`changeset/${changeset}`)).osm?.changeset;
        if (info?.["@_id"] !== changeset) throw Error("Unexpected changeset metadata.");
        if (info["@_open"] === "true") await request(`changeset/${changeset}/close`, "PUT");
        const change = parser.parse(await request(`changeset/${changeset}/download`)).osmChange;
        if (change === undefined) throw Error("Missing changeset data.");
        const operations = (["create", "modify", "delete"] as const).flatMap(op =>
            (change[op] ?? []).flatMap((group: Record<string, Relation[]>) =>
                ["node", "way", "relation"].flatMap(type => (group[type] ?? []).map(object => ({ op, type, object })))));
        if (operations.length === 0 && !attempt.id && state.pending) {
            record(key, { last: state.last });
            throw Error("The closed changeset is empty. Nothing was uploaded; review the draft before retrying.");
        }
        const update = positiveId(draft["@_id"]);
        const [entry] = operations;
        if (operations.length !== 1 || entry.type !== "relation" || entry.op !== (update ? "modify" : "create")) throw Error("Unexpected objects or operation in the changeset.");
        const id = entry.object["@_id"], version = entry.object["@_version"];
        if (!positiveId(id) || version !== String(update ? Number(draft["@_version"]) + 1 : 1)
            || (update && id !== draft["@_id"]) || (attempt.id && (id !== attempt.id || version !== attempt.version))
            || entry.object["@_changeset"] !== changeset || !sameContents(entry.object, draft)) throw Error("The changeset does not match the approved draft.");
        const relation = await remoteRelation(id as NumericString, version);
        if (relation["@_version"] !== version || relation["@_changeset"] !== changeset || !sameContents(relation, draft)) throw Error("Independent relation read-back differs from the approved changes.");
        record(key, { last: { ...attempt, id, version } });
        return { relation, draft, changeset };
    });
}
