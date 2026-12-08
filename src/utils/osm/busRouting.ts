import type { Member, Node, Relation, Tag, Way } from "../../type/osm/meta";
import type { FeatureMetaGroup, NumericString } from "../../type/osm/refobj";

type Id = NumericString;
type Edge = { from: Id; to: Id; way: Way; index: number; step: number; metres: number };
type Visit = { edge: Edge; previous?: Visit; distance: number };
const permitted = new Set(["yes", "designated", "permissive", "official"]);
const roads = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$|^(residential|unclassified|service|living_street|busway|bus_guideway|road)$/;

function tagMap(tags: Tag[] = []): Record<string, string> {
    return Object.fromEntries(tags.map(tag => [tag["@_k"], tag["@_v"]]));
}

function access(tags: Record<string, string>, direction: string) {
    for (const key of ["bus", "psv", "motor_vehicle", "vehicle", "access"]) {
        if (tags[`${key}:conditional`] || tags[`${key}:${direction}:conditional`]) return false;
        const value = tags[`${key}:${direction}`] ?? tags[key];
        if (value) return permitted.has(value);
    }
    return true;
}

function distance(a: Node, b: Node) {
    const scale = Math.cos((a["@_lat"] + b["@_lat"]) * Math.PI / 360);
    return 111195 * Math.hypot(a["@_lat"] - b["@_lat"], (a["@_lon"] - b["@_lon"]) * scale);
}

function directions(way: Way) {
    const tags = tagMap(way.tag);
    if (tags.area === "yes" || (!roads.test(tags.highway) && !permitted.has(tags.bus ?? tags.psv))) return [];
    if (!tags.highway || ["construction", "proposed", "platform"].includes(tags.highway)) return [];
    if (Object.keys(tags).some(key => key.startsWith("oneway") && key.endsWith(":conditional"))) return [];
    const implicit = tags.junction === "roundabout" || tags.highway === "motorway" ? "yes" : "no";
    const oneway = tags["oneway:bus"] ?? tags["oneway:psv"] ?? tags.oneway ?? implicit;
    const result: number[] = [];
    if (["yes", "1", "true", "no", "0", "false"].includes(oneway) && access(tags, "forward")) result.push(1);
    if (["-1", "no", "0", "false"].includes(oneway) && access(tags, "backward")) result.push(-1);
    return result;
}

function restrictionValue(relation: Relation) {
    const tags = tagMap(relation.tag);
    if (tags.type !== "restriction" || tags.except?.split(";").some(v => ["bus", "psv"].includes(v.trim()))) return;
    return tags["restriction:bus"] ?? tags["restriction:psv"] ?? tags.restriction
        ?? tags["restriction:bus:conditional"] ?? tags["restriction:psv:conditional"] ?? tags["restriction:conditional"];
}

function member(way: Way): Member {
    return { "@_type": "way", "@_ref": way["@_id"], "@_role": "" };
}

export class BusNetwork {
    private outgoing = new Map<Id, Edge[]>();
    private restrictions = new Map<Id, { via?: Id; targets: Set<Id>; rule: string }[]>();

    constructor(private meta: FeatureMetaGroup) {
        for (const way of Object.values(meta.way)) {
            if (!way.nd?.length || way.nd.some(n => !meta.node[n["@_ref"]])) continue;
            for (const step of directions(way)) {
                for (let i = 0; i < way.nd.length - 1; i++) {
                    const index = step === 1 ? i : i + 1;
                    const from = way.nd[index]["@_ref"], to = way.nd[index + step]["@_ref"];
                    const nodeTags = tagMap(meta.node[to].tag);
                    if (!access(nodeTags, step === 1 ? "forward" : "backward")) continue;
                    if (nodeTags.barrier && !["no", "entrance", "cattle_grid"].includes(nodeTags.barrier)
                        && !permitted.has(nodeTags.bus ?? nodeTags.psv ?? nodeTags.motor_vehicle ?? nodeTags.access)) continue;
                    const edges = this.outgoing.get(from) ?? [];
                    edges.push({ from, to, way, index, step, metres: distance(meta.node[from], meta.node[to]) });
                    this.outgoing.set(from, edges);
                }
            }
        }
        for (const relation of Object.values(meta.relation)) {
            const rule = restrictionValue(relation);
            if (!rule) continue;
            const members = relation.member ?? [];
            const via = members.find(m => m["@_role"] === "via" && m["@_type"] === "node");
            const targets = new Set(members.filter(m => m["@_role"] === "to").map(m => m["@_ref"]));
            for (const from of members.filter(m => m["@_role"] === "from")) {
                const rules = this.restrictions.get(from["@_ref"]) ?? [];
                rules.push({ via: via?.["@_ref"], targets, rule });
                this.restrictions.set(from["@_ref"], rules);
            }
        }
    }

    private mayTurn(previous: Edge | undefined, next: Edge) {
        if (!previous) return true;
        const rules = this.restrictions.get(previous.way["@_id"]) ?? [];
        return rules.every(({ via, targets, rule }) => {
            if (!via) return previous.way === next.way && previous.step === next.step;
            if (via !== next.from) return true;
            if (rule.startsWith("no_u_turn") && previous.way === next.way) return next.to !== previous.from;
            return targets.has(next.way["@_id"]) === rule.startsWith("only_");
        });
    }

    private anchor(stop: Member): Id {
        const id = stop["@_ref"];
        const node = this.meta.node[id];
        if (stop["@_type"] !== "node" || !node) throw Error(`Load stop ${id} as a map node first.`);
        if (this.outgoing.has(id) || Object.values(this.meta.way).some(w => directions(w).length && w.nd?.some(n => n["@_ref"] === id))) return id;
        const candidates = new Map<Id, number>();
        for (const edges of this.outgoing.values()) {
            for (const edge of edges) {
                for (const ref of [edge.from, edge.to]) {
                    if (!candidates.has(ref)) candidates.set(ref, distance(node, this.meta.node[ref]));
                }
            }
        }
        const nearest = [...candidates].sort((a, b) => a[1] - b[1]);
        if (!nearest.length || nearest[0][1] > 35 || (nearest[1] && nearest[1][1] < nearest[0][1] + 3)) {
            throw Error(`Stop ${id} has no unambiguous nearby road node. Select its stop position.`);
        }
        return nearest[0][0];
    }

    private leg(from: Id, to: Id, previous?: Edge): Edge[] | undefined {
        if (from === to) return [];
        const queue: Visit[] = [];
        const best = new Map<Edge, Visit>();
        const extend = (at: Id, before?: Visit) => {
            for (const edge of this.outgoing.get(at) ?? []) {
                if (before && before.edge.from === edge.to && before.edge.way === edge.way) continue;
                if (!this.mayTurn(before?.edge ?? previous, edge)) continue;
                const cost = (before?.distance ?? 0) + edge.metres;
                if (cost >= (best.get(edge)?.distance ?? Infinity)) continue;
                const visit = { edge, previous: before, distance: cost };
                best.set(edge, visit);
                queue.push(visit);
            }
        };
        extend(from);
        let finish: Visit | undefined;
        for (let i = 0; i < queue.length; i++) {
            const current = queue[i];
            if (current !== best.get(current.edge) || current.distance >= (finish?.distance ?? Infinity)) continue;
            if (current.edge.to === to) finish = current;
            else extend(current.edge.to, current);
        }
        if (!finish) return;
        const result: Edge[] = [];
        for (let visit: Visit | undefined = finish; visit; visit = visit.previous) result.push(visit.edge);
        return result.reverse();
    }

    generate(stops: Member[]): Member[] {
        if (stops.length < 2) throw Error("Select at least two stops.");
        const anchors = stops.map(stop => this.anchor(stop));
        const path: Edge[] = [];
        for (let i = 1; i < anchors.length; i++) {
            const edges = this.leg(anchors[i - 1], anchors[i], path[path.length - 1]);
            if (!edges) throw Error(`No bus path from stop ${stops[i - 1]["@_ref"]} to ${stops[i]["@_ref"]} on the loaded roads.`);
            for (const edge of edges) path.push(edge);
        }
        const result: Member[] = [];
        for (let start = 0; start < path.length;) {
            let end = start + 1;
            const first = path[start];
            while (end < path.length && path[end].way === first.way && path[end].step === first.step
                && path[end].index === path[end - 1].index + first.step) end++;
            if (end - start !== first.way.nd.length - 1) throw Error(`Way ${first.way["@_id"]} must be split before this path can be used.`);
            result.push(member(first.way));
            start = end;
        }
        if (!result.length) throw Error("The stops do not span a road.");
        return result;
    }

    validate(stops: Member[], path: Member[]) {
        if (stops.length < 2 || !path.length) throw Error("The route needs stops and a connected road path.");
        const anchors = stops.map(stop => this.anchor(stop));
        let node = anchors[0], served = 0, atStop = false;
        let previous: Edge | undefined;
        const arrive = () => {
            atStop = anchors[served] === node;
            while (served < anchors.length && anchors[served] === node) served++;
        };
        arrive();
        for (const item of path) {
            const way = this.meta.way[item["@_ref"]];
            if (item["@_type"] !== "way" || !way || way.nd.length < 2) throw Error(`Load road ${item["@_ref"]} first.`);
            const starts = (this.outgoing.get(node) ?? []).filter(e => e.way === way && this.mayTurn(previous, e)
                && (e.index === (e.step === 1 ? 0 : way.nd.length - 1)));
            if (starts.length !== 1) throw Error(`Disconnected, ambiguous or prohibited traversal at road ${item["@_ref"]}.`);
            const first = starts[0];
            for (let i = first.index; i + first.step >= 0 && i + first.step < way.nd.length; i += first.step) {
                const edge = this.outgoing.get(node)?.find(e => e.way === way && e.index === i && e.step === first.step);
                if (!edge || !this.mayTurn(previous, edge)) throw Error(`Bus access is restricted on road ${item["@_ref"]}.`);
                if (previous?.way === way && previous.from === edge.to && !atStop) throw Error(`Unexpected reversal on road ${item["@_ref"]}.`);
                previous = edge;
                node = edge.to;
                arrive();
            }
        }
        if (served !== anchors.length || node !== anchors[anchors.length - 1]) throw Error("The roads do not serve the selected stops in order.");
    }
}
