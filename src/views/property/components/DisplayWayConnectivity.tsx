import { faArrowsUpDown } from "@fortawesome/free-solid-svg-icons/faArrowsUpDown";
import { useOSMMapStore } from "../../../store/osmmeta";
import { Member, Way } from "../../../type/osm/meta";
import { faArrowUp } from "@fortawesome/free-solid-svg-icons/faArrowUp";
import { faArrowDown } from "@fortawesome/free-solid-svg-icons/faArrowDown";
import { faMinus } from "@fortawesome/free-solid-svg-icons/faMinus";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";

function shareEndpoint(first?: Way, second?: Way) {
    if (!first?.nd?.length || !second?.nd?.length) return false;
    const a = first.nd[0]["@_ref"], b = first.nd[first.nd.length - 1]["@_ref"];
    return [second.nd[0], second.nd[second.nd.length - 1]].some(n => n["@_ref"] === a || n["@_ref"] === b);
}

export default function DisplayWayConnectivity({ member, index }: { member: Member[], index: number }) {
    const way = useOSMMapStore(state => state.meta.way)
    const roadAt = (i: number) => member[i]?.["@_type"] === "way" ? way[member[i]["@_ref"]] : undefined;
    const cur = roadAt(index);
    const preCon = shareEndpoint(roadAt(index - 1), cur);
    const nxtCon = shareEndpoint(cur, roadAt(index + 1));
    if (preCon && nxtCon) {
        return (
            <div className="tooltip tooltip-bottom" data-tip="Shares endpoints with both neighbouring roads">
                <FontAwesomeIcon icon={faArrowsUpDown} />
            </div>
        );
    } else if (preCon) {
        return (
            <div className="tooltip tooltip-bottom" data-tip="Connected to previous way">
                <FontAwesomeIcon icon={faArrowUp} />
            </div>
        );
    } else if (nxtCon) {
        return (
            <div className="tooltip tooltip-bottom" data-tip="Connected to next way">
                <FontAwesomeIcon icon={faArrowDown} />
            </div>
        );
    } else {
        return (
            <div className="tooltip tooltip-bottom" data-tip="Not connected to any way, or not downloaded">
                <FontAwesomeIcon icon={faMinus} />
            </div>
        );
    }
}
