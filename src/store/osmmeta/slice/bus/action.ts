import { StateCreator } from "zustand"
import { OSMMapStore } from "../../store"
import { commitHelper, createLocalNodeOnWayWithModifierHelper, createLocalNodeWithModifierHelper, createLocalRelationHelper, modifyFeatureHelper, selectFeatureHelper } from "../../helper"
import { PointWGS84 } from "../../../../utils/geo/types"
import { Member, Relation, Tag } from "../../../../type/osm/meta"
import { NumericString } from "../../../../type/osm/refobj"
export interface BusEditAction {
    createBusStopSel: (location: PointWGS84, tags: Tag[]) => void;
    createStopPositionSel: (location: PointWGS84, tags: Tag[], targetway: NumericString) => void,
    createNodeOnWay: (location: PointWGS84, tags: Tag[], targetway: NumericString) => NumericString,
    createStopAreaSel: (tag: Tag[], member?: Member[]) => void,
    createEditRoute: (tag: Tag[], member?: Member[]) => void
    setEditRoute: (id: NumericString) => void,
    setRouteStop: (stops: Member[]) => void,
    setRoutePath: (path: Member[]) => void,
    cancelEditRoute: () => void,
    setEditStepNC: (step: number) => void,
    saveEditRoute: () => void,
    acceptVerifiedRoute: (id: NumericString, relation: Relation, key: string) => void,
    setSelectedMaster: (ref: NumericString) => void,
    clearSelectedMaster: () => void
}

const inBusStop = (m: Member) => m["@_type"] === "node" || m["@_role"]?.startsWith("stop") || m["@_role"]?.startsWith("platform");
const endOfStops = (members: Member[]) => members.reduce((end, m, index) => inBusStop(m) ? index + 1 : end, 0);

export const createBusEditActionSlice: StateCreator<
    OSMMapStore, [
        ["zustand/devtools", never],
        ["zustand/persist", unknown],
        ["chrisvander/zustand-computed", unknown],
        ["temporal", unknown],
        ["zustand/immer", never],
    ],
    [],
    BusEditAction
> = (set) => ({
    createBusStopSel: (location, tags) => set(state => {
        commitHelper(state)
        const id = createLocalNodeWithModifierHelper(state, location, f => { f.tag = tags })
        selectFeatureHelper(state, "node", id)
    }),
    createStopPositionSel: (location, tags, target) => set(state => {
        commitHelper(state)
        const id = createLocalNodeOnWayWithModifierHelper(state, location, f => { f.tag = tags }, target)
        selectFeatureHelper(state, "node", id)
    }),
    createNodeOnWay: (location, tags, target) => {
        let id:NumericString = "0";
        set(state => {
            commitHelper(state)
            id = createLocalNodeOnWayWithModifierHelper(state, location, f => { f.tag = tags }, target)
        })
        return id;
    },
    createStopAreaSel: (tag, member) => set(state => {
        commitHelper(state)
        const id = createLocalRelationHelper(state, member || [])
        modifyFeatureHelper(state, "relation", id, r => {
            r.tag = tag
        })
        selectFeatureHelper(state, "relation", id)
    }),
    createEditRoute: (tag, member) => set(state => {
        commitHelper(state)
        const id = createLocalRelationHelper(state, member || [])
        modifyFeatureHelper(state, "relation", id, r => {
            r.tag = tag
        })
        selectFeatureHelper(state, "relation", id)
        const members = member || [];
        const boundary = endOfStops(members);
        state.routeUploadKeys ??= {};
        state.routeUploadKeys[id] = crypto.randomUUID();

        state.routeEdit.editing = id
        state.routeEdit.step = 0
        state.routeEdit.stops = members.slice(0, boundary)
        state.routeEdit.path = members.slice(boundary)
    }),
    setEditRoute: (id) => set(state => {
        commitHelper(state)
        const members = state.meta.relation?.[id].member || [];
        const boundary = endOfStops(members);
        state.routeUploadKeys ??= {};
        state.routeUploadKeys[id] ??= Number(id) > 0 ? `relation-${id}` : crypto.randomUUID();

        state.routeEdit.editing = id
        state.routeEdit.step = 0
        state.routeEdit.stops = members.slice(0, boundary)
        state.routeEdit.path = members.slice(boundary)
    }),
    cancelEditRoute: () => set(state => {
        commitHelper(state)

        state.routeEdit.editing = undefined
        state.routeEdit.step = 0
        state.routeEdit.stops = []
        state.routeEdit.path = []
    }),
    setRouteStop: (stops) => set(state => {
        commitHelper(state)
        state.routeEdit.stops = stops
    }),
    setRoutePath: (path) => set(state => {
        commitHelper(state)
        state.routeEdit.path = path
    }),
    setEditStepNC: (step) => set(state => {
        state.routeEdit.step = step
    }),
    saveEditRoute: () => set(state => {
        const { editing: routeId, stops, path } = state.routeEdit;
        if (!routeId) return;

        commitHelper(state);

        modifyFeatureHelper(state, "relation", routeId, relation => {
            relation.tag = [...relation.tag || []];
            relation.member = [...stops, ...path];
        });

        state.routeEdit.editing = undefined;
        state.routeEdit.stops = [];
        state.routeEdit.path = [];
        state.routeEdit.selectedMaster = undefined;
    }),
    acceptVerifiedRoute: (id, relation, key) => set(state => {
        const local = state.meta.relation[id];
        if (!local || state.routeUploadKeys?.[id] !== key) return;
        const remoteId = relation["@_id"];
        if (remoteId === id && Number(local["@_version"] ?? 0) >= Number(relation["@_version"])) return;
        if (remoteId !== id) {
            delete state.meta.relation[id];
            for (const parent of Object.values(state.meta.relation)) {
                for (const m of parent.member ?? []) {
                    if (m["@_type"] === "relation" && m["@_ref"] === id) m["@_ref"] = remoteId;
                }
            }
            for (const ref of [...state.selectedRef, state.activeRef]) {
                if (ref?.type === "relation" && ref.id === id) ref.id = remoteId;
            }
            if (state.routeEdit.editing === id) state.routeEdit.editing = remoteId;
        }
        const localTags = local.tag ?? [];
        const tagsChanged = localTags.length !== (relation.tag ?? []).length || localTags.some(tag =>
            !relation.tag?.some(remote => tag["@_k"] === remote["@_k"] && tag["@_v"] === remote["@_v"]));
        state.meta.relation[remoteId] = { ...relation, "@_localStates": local["@_localStates"] };
        if (tagsChanged) {
            state.meta.relation[remoteId].tag = localTags;
            state.meta.relation[remoteId]["@_action"] = "modify";
        }
        state.routeUploadKeys[remoteId] = key;
    }),
    setSelectedMaster: (ref) => set(state => {
        state.routeEdit.selectedMaster = ref
    }),
    clearSelectedMaster: () => set(state => {
        state.routeEdit.selectedMaster = undefined
    }),
})
