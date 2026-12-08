import type { Member, Node, OSMV06BBoxObj } from "../../type/osm/meta";
import type { FeatureMetaGroup } from "../../type/osm/refobj";
import { bbox } from "./apiv0.6";

export async function routeArea(base: string, meta: FeatureMetaGroup, stops: Member[], path: Member[] = []) {
    const nodes: Node[] = [];
    for (const stop of stops) {
        const node = meta.node[stop["@_ref"]];
        if (stop["@_type"] !== "node" || !node) throw Error(`Load stop ${stop["@_ref"]} before finding the route.`);
        nodes.push(node);
    }
    if (nodes.length < 2) throw Error("Select at least two stops.");
    for (const road of path) {
        for (const ref of meta.way[road["@_ref"]]?.nd ?? []) {
            if (meta.node[ref["@_ref"]]) nodes.push(meta.node[ref["@_ref"]]);
        }
    }
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const node of nodes) {
        west = Math.min(west, node["@_lon"]); east = Math.max(east, node["@_lon"]);
        south = Math.min(south, node["@_lat"]); north = Math.max(north, node["@_lat"]);
    }
    const margin = 0.003;
    if ((east - west + 2 * margin) * (north - south + 2 * margin) > 0.25) throw Error("This route exceeds the supported test area.");
    return (await bbox(base, Math.max(-180, west - margin), Math.max(-90, south - margin),
        Math.min(180, east + margin), Math.min(90, north + margin))).osm;
}

export function indexArea(area: Pick<OSMV06BBoxObj["osm"], "node" | "way" | "relation">): FeatureMetaGroup {
    return {
        node: Object.fromEntries((area.node ?? []).map(n => [n["@_id"], n])),
        way: Object.fromEntries((area.way ?? []).map(w => [w["@_id"], w])),
        relation: Object.fromEntries((area.relation ?? []).map(r => [r["@_id"], r]))
    };
}
