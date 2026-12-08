import { Member } from "../../../../type/osm/meta"
import { NumericString } from "../../../../type/osm/refobj"

export type BusEditSlice = {
    routeUploadKeys: Record<NumericString, string>,
    routeEdit: {
        editing?: NumericString,
        step: number,
        stops: Member[],
        path: Member[],
        selectedMaster?: NumericString
    }
}

export const busEditInitialState: BusEditSlice = {
    routeUploadKeys: {},
    routeEdit: {
        step: 0,
        stops: [],
        path: [],
    }
}
