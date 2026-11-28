import 'leaflet/dist/leaflet.css';

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import L from 'leaflet';
import {
  AlertTriangle,
  Crosshair,
  Flag,
  Home,
  LocateFixed,
  Map as MapIcon,
  MapPinned,
  MapPinPlus,
  MousePointer2,
  RefreshCw,
  Shield,
  Upload,
} from 'lucide-react';

import { displayAltitudeM } from '../../lib/displayAltitude';
import { lengthUnit, useLengthUnit } from '../../lib/inputUnits';
import { effectiveSubdomains, IMPORT_HOST } from '../../lib/offlineTiles';
import { escapeHtml } from '../../mavlink/adsb';
import { mavlinkConnection } from '../../mavlink/connection';
import { MissionItemIntData } from '../../mavlink/encoder';
import {
  checkFenceReadBack,
  fenceDraftFromItems,
  fenceDraftFromPoints,
  fenceDraftsEqual,
  fenceDraftToItems,
  polygonCenter,
  type FenceDraft,
  type FenceShape,
} from '../../mavlink/fenceDraft';
import { cmdUsesPosition, getGuidedModeNum, getVehicleCategory, MAVLINK_MSG_ID } from '../../mavlink/messages';
import {
  checkReadBack,
  draftFromItems,
  draftFromWaypoints,
  draftsEqual,
  draftToItems,
  type MissionDraft,
} from '../../mavlink/missionDraft';
import { ParsedMissionFile, parseDroppedMissionFile } from '../../mavlink/missionFileParser';
import { groupFencePolygons, missionManager, MissionManagerStatus } from '../../mavlink/missionManager';
import { fliesSplines, joinLegs, missionPathLegs, routeIndices, type PathItem } from '../../mavlink/missionPath';
import { profileMode } from '../../mavlink/missionProfile';
import {
  checkRallyReadBack,
  rallyDraftFromItems,
  rallyDraftFromPoints,
  rallyDraftsEqual,
  rallyDraftToItems,
  type RallyDraft,
} from '../../mavlink/rallyDraft';
import { messageRateManager } from '../../mavlink/rateManager';
import { TERRAIN_ATTRIBUTION } from '../../mavlink/terrain';
import { onActiveVehicleChange } from '../../mavlink/vehicleRoster';
import { askConfirm } from '../../store/confirmStore';
import { planningVehicle, RADIUS_PARAMS, useLastVehicleStore } from '../../store/lastVehicleStore';
import {
  isAnyDirty,
  isDraftDirty,
  isFenceDirty,
  isRallyDirty,
  useMissionPlanStore,
  vehicleMissionUpdate,
} from '../../store/missionPlanStore';
import { useMissionTerrainStore } from '../../store/missionTerrainStore';
import { useOfflineMapStore } from '../../store/offlineMapStore';
import { useReplaying, useReplayStore } from '../../store/replayStore';
import { computeDistanceAndBearing, sendTrackedCommand, useTelemetryStore } from '../../store/telemetryStore';
import { useTerrainStore } from '../../store/terrainStore';
import { useUnitsStore } from '../../store/unitsStore';
import { useInPane } from '../dashboard/paneContext';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Modal } from '../ui/modal';
import { DraftUploadModal, FenceUploadModal, RallyUploadModal } from './DraftUploadModal';
import { finishFencePolygon } from './fenceCommit';
import { FenceChip } from './FenceControl';
import { FencePlaceHint } from './FencePlaceHint';
import { FlyToPopover } from './FlyToPopover';
import { GimbalChip, PointCameraButton } from './GimbalControl';
import { AltitudeAction, PointGuidedActions } from './GuidedActions';
import { computeMapBadgeVisibility } from './mapBadgeVisibility';
import { MapMissionFooter } from './MapMissionFooter';
import { MapViewMenu, type MapLayerType } from './MapViewMenu';
import { MissionMenu } from './MissionMenu';
import { MissionPlanPanel } from './MissionPlanPanel';
import { MissionProfileStrip, ProfileToggle } from './MissionProfileStrip';
import { OfflineMapsPanel } from './OfflineMapsPanel';
import { offlineAwareTileLayer } from './offlineTileLayer';
import { PlanContextMenu, type PlanMenuTarget } from './PlanContextMenu';
import { PLAN_LAYER_SWITCH_WIDTH, PlanLayerSwitch } from './PlanLayerSwitch';
import { radiusCircle } from './radiusCircle';
import { TerrainChip } from './TerrainChip';
import { TrafficBanner } from './TrafficBanner';
import { drawablePosition, useDraftLayer } from './useDraftLayer';
import { useFenceDraftLayer } from './useFenceDraftLayer';
import { useGimbalLayer } from './useGimbalLayer';
import { useMissionTerrain } from './useMissionTerrain';
import { useOtherVehiclesLayer } from './useOtherVehiclesLayer';
import { useProfileLink } from './useProfileLink';
import { useTrafficLayer } from './useTrafficLayer';
import { wpPinHtml } from './wpPin';

function renderVehicleSvg(type: number): string {
  const cat = getVehicleCategory(type);
  if (cat === 'rover') {
    if (type === 11) {
      // Boat - Mission Planner vibrant magenta
      return `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 2 C16 6 18 12 18 20 L6 20 C6 12 8 6 12 2 Z" fill="#d946ef" stroke="#ffffff" stroke-width="1.5" />
        <circle cx="12" cy="11" r="2.5" fill="#ffffff" />
      </svg>`;
    }
    // Ground Rover - Mission Planner vibrant magenta with white accents
    return `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="2" y="4" width="4" height="6" rx="1.5" fill="#a21caf" stroke="#ffffff" stroke-width="1" />
      <rect x="18" y="4" width="4" height="6" rx="1.5" fill="#a21caf" stroke="#ffffff" stroke-width="1" />
      <rect x="2" y="14" width="4" height="6" rx="1.5" fill="#a21caf" stroke="#ffffff" stroke-width="1" />
      <rect x="18" y="14" width="4" height="6" rx="1.5" fill="#a21caf" stroke="#ffffff" stroke-width="1" />
      <rect x="5.5" y="3" width="13" height="18" rx="3" fill="#d946ef" stroke="#ffffff" stroke-width="1.5" />
      <polygon points="12,5 16,11 8,11" fill="#ffffff" />
    </svg>`;
  } else if (cat === 'plane') {
    // Plane - Mission Planner vibrant magenta
    return `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M12 2L14 9L22 13L22 15L14 13L14 19L17 21L17 22L12 21L7 22L7 21L10 19L10 13L2 15L2 13L10 9L12 2Z" fill="#d946ef" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round" />
    </svg>`;
  } else if (cat === 'sub') {
    // Sub - Mission Planner vibrant magenta
    return `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="7" y="3" width="10" height="18" rx="5" fill="#d946ef" stroke="#ffffff" stroke-width="1.5" />
      <circle cx="12" cy="10" r="2.5" fill="#ffffff" />
      <rect x="5" y="15" width="14" height="2" fill="#ffffff" />
    </svg>`;
  } else {
    // Copter (default) - Mission Planner vibrant magenta
    return `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <line x1="5" y1="5" x2="19" y2="19" stroke="#ffffff" stroke-width="2" />
      <line x1="19" y1="5" x2="5" y2="19" stroke="#ffffff" stroke-width="2" />
      <circle cx="5" cy="5" r="3" fill="#d946ef" stroke="#ffffff" stroke-width="1" />
      <circle cx="19" cy="5" r="3" fill="#d946ef" stroke="#ffffff" stroke-width="1" />
      <circle cx="5" cy="19" r="3" fill="#d946ef" stroke="#ffffff" stroke-width="1" />
      <circle cx="19" cy="19" r="3" fill="#d946ef" stroke="#ffffff" stroke-width="1" />
      <circle cx="12" cy="12" r="4" fill="#c026d3" stroke="#ffffff" stroke-width="1.5" />
      <polygon points="12,4 14,8 10,8" fill="#fde047" stroke="#ffffff" stroke-width="0.5" />
    </svg>`;
  }
}

/** Within this horizontal distance of a fly-to target, the vehicle has arrived and the target is cleared. */
const FLY_TO_ARRIVAL_M = 3;

/** The fly-to target crosshair; a picked but unsent point is drawn fainter. */
function flyToTargetSvg(opacity: number): string {
  return `
        <div style="opacity:${opacity}; filter: drop-shadow(0 2px 5px rgba(0,0,0,0.9)); width: 28px; height: 28px; display: flex; align-items: center; justify-content: center;">
          <svg width="28" height="28" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="14" cy="14" r="10" stroke="#38bdf8" stroke-width="2" fill="rgba(14,165,233,0.25)"/>
            <circle cx="14" cy="14" r="3" fill="#38bdf8"/>
            <line x1="14" y1="1" x2="14" y2="7" stroke="#38bdf8" stroke-width="2"/>
            <line x1="14" y1="21" x2="14" y2="27" stroke="#38bdf8" stroke-width="2"/>
            <line x1="1" y1="14" x2="7" y2="14" stroke="#38bdf8" stroke-width="2"/>
            <line x1="21" y1="14" x2="27" y2="14" stroke="#38bdf8" stroke-width="2"/>
          </svg>
        </div>
      `;
}

interface GpsFix {
  t: number;
  timeBootMs: number;
  lat: number;
  lon: number;
  yaw: number;
}

interface MapWidgetProps {
  colSpan?: number;
}

/** The Home marker's popup: source, altitude, position, and the vector from the vehicle when known. */
/** An altitude or length for a map popup, in the display units. */
const popAlt = (m: number) => useUnitsStore.getState().formatAltitude(m).full;

function homePopupHtml(home: {
  source: string;
  alt: number;
  lat: number;
  lon: number;
  distanceM: number | null;
  bearingDeg: number | null;
}): string {
  return `<b>Home Position (${home.source})</b><br/>Alt: ${popAlt(home.alt)} MSL<br/>Lat: ${home.lat.toFixed(6)}<br/>Lon: ${home.lon.toFixed(6)}${
    home.distanceM !== null ? `<br/>${useUnitsStore.getState().formatHomeVector(home.bearingDeg, home.distanceM)}` : ''
  }`;
}

// The map's view, kept across unmounts (switching dashboard tabs) so it comes back as it was left. Zoom is also
// kept across reloads.
const ZOOM_KEY = 'mavlink_glareshield_map_zoom';
/**
 * How far the map zooms in. Imagery only goes to zoom 19 (maxNativeZoom) and is enlarged beyond it, so it softens,
 * but pins and routes stay sharp: the extra levels are for placing and checking waypoints to within a meter.
 */
const MAP_MAX_ZOOM = 24;
/**
 * The closest a fit to the mission goes: imagery enlarged twice over is still clear, and a mission whose points nearly
 * coincide doesn't land at the map's limit.
 */
const FIT_MAX_ZOOM = 21;
/**
 * Points per trail chunk: a new point redraws only its chunk, not the whole flight, and after a map move Leaflet
 * skips the chunks out of view.
 */
const TRAIL_CHUNK = 500;
/** Dark magenta, so the trail reads against satellite imagery and stays distinct from the bright mission lines. */
const TRAIL_STYLE: L.PolylineOptions = { color: '#8c0073', weight: 3.5, opacity: 0.95 };
/** Planning opens maximized unless the user last chose to plan in place ('0'). */
const PLAN_MAXIMIZE_PREF_KEY = 'mavlink_glareshield_plan_maximize';
/** Whether the map is maximized right now while planning, so a reload restores it as it was. */
const PLAN_MAXIMIZED_NOW_KEY = 'mavlink_glareshield_plan_maximized_now';
/** That maximize was forced by the map's size (so restoring it isn't a preference), kept across a reload. */
const PLAN_MAXIMIZE_FORCED_KEY = 'mavlink_glareshield_plan_maximize_forced';
/** A position worth putting on the map or fitting the view to: finite, in range, not 0,0. */
function validMapPosition(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180 &&
    (lat !== 0 || lon !== 0)
  );
}

/** Too small to edit in place: narrow, or a bottom sheet with no room for the list. */
/** The corners that frame a fence shape on the map: a polygon's vertices, a circle's bounding box. */
function fenceShapeExtent(sh: FenceShape): [number, number][] {
  if (sh.kind === 'polygon')
    return sh.vertices.filter((p) => validMapPosition(p.lat, p.lon)).map((p) => [p.lat, p.lon]);
  if (!validMapPosition(sh.center.lat, sh.center.lon)) return [];
  const b = L.latLng(sh.center.lat, sh.center.lon).toBounds(sh.radius * 2);
  return [
    [b.getSouth(), b.getWest()],
    [b.getNorth(), b.getEast()],
  ];
}

function mapTooSmall(w: number, h: number): boolean {
  return w < 360 || (w < 560 && h < 520);
}

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === '1' ? true : v === '0' ? false : fallback;
  } catch {
    return fallback;
  }
}
function hasFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}
function writeFlag(key: string, value: boolean | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Storage blocked: the choice lasts for this session only.
  }
}
interface SavedMapView {
  zoom: number;
  center: [number, number];
  follow: boolean;
  layer: MapLayerType;
}
let savedMapView: SavedMapView | null = null;
function initialZoom(): number {
  if (savedMapView) return savedMapView.zoom;
  try {
    const z = Number(localStorage.getItem(ZOOM_KEY));
    if (Number.isFinite(z) && z >= 1 && z <= MAP_MAX_ZOOM) return z;
  } catch {}
  return 17;
}

/** While an area is being kept: what's been kept so far, and a stop. */
const KeepingChip: React.FC = () => {
  const keeping = useOfflineMapStore((s) => s.keeping);
  const stop = useOfflineMapStore((s) => s.stopKeeping);
  if (!keeping) return null;
  return (
    <button
      type="button"
      onClick={() => void stop()}
      title="Tiles the map loads are being kept for offline use. Click to stop and save."
      className="pointer-events-auto flex items-center gap-1.5 rounded-md border border-emerald-600/70 bg-zinc-950/90 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300 shadow-md"
    >
      <span className="gs-blink h-1.5 w-1.5 rounded-full bg-emerald-400" />
      KEEPING {keeping.name.toUpperCase()}: {keeping.tiles} · STOP
    </button>
  );
};

/** The live position readout over the map: its own subscription, so a fix re-renders this, not the map. */
const PositionReadout: React.FC<{ show: boolean }> = ({ show }) => {
  const position = useTelemetryStore((s) => s.position);
  const home = useTelemetryStore((s) => s.homePosition);
  const { formatAltitude, altitudeMode, formatHomeVector } = useUnitsStore();
  // Subscribed like the rest (VFR_HUD's altitude stands in for MSL until a position arrives).
  const altM = useTelemetryStore((s) => displayAltitudeM(altitudeMode, s.position, s.vfr.alt));
  return (
    <>
      <span>
        Lat: <b className="text-sky-400">{show ? position.lat.toFixed(6) : '--'}</b>
      </span>
      <span>
        Lon: <b className="text-sky-400">{show ? position.lon.toFixed(6) : '--'}</b>
      </span>
      <span>
        Alt:{' '}
        <b className="text-emerald-400">{show ? `${formatAltitude(altM).full} ${altitudeMode.toUpperCase()}` : '--'}</b>
      </span>
      {show && home.distanceM !== null && (
        <span className="flex items-center gap-1 border-l border-zinc-800 pl-2 text-emerald-300">
          <Home className="inline h-3 w-3 text-emerald-400" />
          <b>{formatHomeVector(home.bearingDeg, home.distanceM)}</b>
        </span>
      )}
    </>
  );
};

export const MapWidget: React.FC<MapWidgetProps> = ({ colSpan = 6 }) => {
  const heartbeat = useTelemetryStore((s) => s.heartbeat);
  const connected = heartbeat.lastHeartbeatTime > 0 && heartbeat.modeName !== 'DISCONNECTED';
  // Replaying a log: the vehicle shows, but nothing can be sent to it (fly-to, guided actions, mission transfers).
  const replaying = useReplaying();
  const canCommand = connected && !replaying;
  const hasConnectedInSession = useTelemetryStore((s) => s.hasConnectedInSession);
  // Not the position itself: it changes with every fix (5-10 Hz) and would re-render this whole component. What
  // follows it (the marker, the readout, Fly-to, the home popup) subscribes on its own; renders need only these.
  const hasFix = useTelemetryStore((s) => s.position.lat !== 0 || s.position.lon !== 0);
  const homeLat = useTelemetryStore((s) => s.homePosition.lat);
  const homeLon = useTelemetryStore((s) => s.homePosition.lon);
  const homeSource = useTelemetryStore((s) => s.homePosition.source);
  const homeAlt = useTelemetryStore((s) => s.homePosition.alt);
  const missionWaypoints = useTelemetryStore((s) => s.missionWaypoints);
  const fencePoints = useTelemetryStore((s) => s.fencePoints);
  const rallyPoints = useTelemetryStore((s) => s.rallyPoints);
  const clearTrace = useTelemetryStore((s) => s.clearTrace);
  const baseStationPosition = useTelemetryStore((s) => s.baseStationPosition);

  const hasValidPosition = hasFix && (connected || hasConnectedInSession);

  // In a Cockpit pane the map fills the pane: no shape of its own (the Shape menu goes) and no window-fit cap.
  const inPane = useInPane();
  const isFullWidth = colSpan === 12 && !inPane;
  const [aspectRatio, setAspectRatio] = useState<'4:3' | '16:9' | '1:1'>(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = localStorage.getItem('mavlink_glareshield_map_aspect');
        if (saved === '16:9' || saved === '4:3' || saved === '1:1') return saved;
      }
    } catch {}
    return '4:3';
  });

  const handleAspectChange = (aspect: '4:3' | '16:9' | '1:1') => {
    setAspectRatio(aspect);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('mavlink_glareshield_map_aspect', aspect);
      }
    } catch {}
  };

  const { formatAltitude, formatHomeVector } = useUnitsStore();
  const unitSystem = useUnitsStore((s) => s.system);
  const flyLen = useLengthUnit();
  // The units changed with the Fly-to card open: convert what it shows, so the same height is sent.
  const flyUnitsRef = useRef(unitSystem);
  useEffect(() => {
    const prev = flyUnitsRef.current;
    flyUnitsRef.current = unitSystem;
    // km/h and m/s (or mph and kts) share a length unit: nothing to convert, and a half-typed value stays as it is.
    if (lengthUnit(prev).unit === lengthUnit(unitSystem).unit) return;
    setFlyToAltInput((text) => {
      const v = Number(text);
      if (text.trim() === '' || !Number.isFinite(v)) return text;
      return String(Math.round(lengthUnit(unitSystem).fromSi(lengthUnit(prev).toSi(v))));
    });
  }, [unitSystem]);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const activeTileLayerRef = useRef<L.TileLayer | null>(null);
  const vehicleMarkerRef = useRef<L.Marker | null>(null);
  /** The trail, drawn in chunks (see TRAIL_CHUNK): only the last one changes as points arrive. */
  const trailChunksRef = useRef<L.Polyline[]>([]);
  const missionPolylineRef = useRef<L.Polyline | null>(null);
  const missionHomeLegRef = useRef<L.Polyline | null>(null);
  const missionMarkersRef = useRef<L.Marker[]>([]);
  const missionRadiiRef = useRef<L.Circle[]>([]);
  const fenceLayersRef = useRef<L.Layer[]>([]);
  const rallyMarkersRef = useRef<L.Marker[]>([]);
  const baseMarkerRef = useRef<L.Marker | null>(null);
  const homeMarkerRef = useRef<L.Marker | null>(null);
  const flyToMarkerRef = useRef<L.Marker | null>(null);
  const flyToLineRef = useRef<L.Polyline | null>(null);
  const flyToModeRef = useRef<boolean>(false);

  // GPS fixes buffer for linear interpolation (played back 1 fix-interval late)
  const fixesRef = useRef<GpsFix[]>([]);
  const displayPosRef = useRef<{ lat: number; lon: number; yaw: number } | null>(null);
  // Heading, read by the marker animation. Kept in a ref fed by a store subscription: subscribing to attitude in
  // render re-rendered the whole map at the attitude rate just to update this number.
  const yawRef = useRef<number>(useTelemetryStore.getState().attitude.yawDeg);
  useEffect(
    () =>
      useTelemetryStore.subscribe((s) => {
        yawRef.current = s.attitude.yawDeg;
      }),
    []
  );
  const followVehicleRef = useRef<boolean>(savedMapView?.follow ?? true);
  const isInteractingRef = useRef<boolean>(false);
  const isFlyingToRef = useRef<boolean>(false);

  const [followVehicle, setFollowVehicle] = useState(() => savedMapView?.follow ?? true);
  const [mapLayer, setMapLayer] = useState<MapLayerType>(() => savedMapView?.layer ?? 'satellite');
  const [offlineOpen, setOfflineOpen] = useState(false);
  // What the layer is made from, for a custom source or an imported set: a change rebuilds the layer.
  const offlineLayerKey = useOfflineMapStore((s) =>
    mapLayer === 'custom'
      ? JSON.stringify(s.customSource)
      : mapLayer.startsWith('import:')
        ? (s.areas.find((a) => `import:${a.id}` === mapLayer)?.id ?? 'missing')
        : ''
  );
  useEffect(() => {
    void useOfflineMapStore.getState().refresh();
    // Keeping starts: the tiles already on screen are kept too (only new loads would be otherwise).
    return useOfflineMapStore.subscribe((st, prev) => {
      if (
        !st.keeper ||
        st.keeper === prev.keeper ||
        st.keepingLayer !== mapLayerRef.current ||
        st.keepingLayer?.startsWith('import:')
      )
        return;
      const layer = activeTileLayerRef.current as
        (L.TileLayer & { _tiles?: Record<string, { coords: L.Coords; loaded?: number }> }) | null;
      for (const t of Object.values(layer?._tiles ?? {}))
        if (t.loaded) void st.keeper.keepTile(layer!.getTileUrl(t.coords));
    });
  }, []);
  // The layer shown is gone (its imported set deleted, your tile source removed): back to Satellite. Only once the
  // stored areas are read, so a saved imported layer isn't dropped while they load.
  const areasLoaded = useOfflineMapStore((s) => s.areasLoaded);
  const hasCustomSource = useOfflineMapStore((s) => s.customSource !== null);
  useEffect(() => {
    if ((mapLayer === 'custom' && !hasCustomSource) || (areasLoaded && offlineLayerKey === 'missing'))
      setMapLayer('satellite');
  }, [mapLayer, hasCustomSource, areasLoaded, offlineLayerKey]);
  const mapLayerRef = useRef(mapLayer);
  mapLayerRef.current = mapLayer;
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pendingUpload, setPendingUpload] = useState<{
    filename: string;
    buffer: Uint8Array;
    parsed: ParsedMissionFile;
  } | null>(null);
  const previewLayersRef = useRef<L.Layer[]>([]);

  // Fly-To-Here (DO_REPOSITION) state
  const [flyToMode, setFlyToMode] = useState(false);
  /** The point picked to fly to; `accuracyM` is set when it is the browser's own location ("fly to me"). */
  const [pendingFlyTo, setPendingFlyTo] = useState<{ lat: number; lon: number; accuracyM?: number } | null>(null);
  // While the Fly-to card is open, following the vehicle doesn't pan the map: the card is pinned to its point and
  // would slide out from under the pointer as a moving vehicle is re-centered.
  const flyToOpenRef = useRef(false);
  flyToOpenRef.current = pendingFlyTo !== null;
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  const [flyToAltInput, setFlyToAltInput] = useState<string>('20');
  const [activeFlyToTarget, setActiveFlyToTarget] = useState<{ lat: number; lon: number; alt: number } | null>(null);
  // Where the picked point sits in the map container, so the fly-to card stays beside it as the map moves.
  const [flyToAnchor, setFlyToAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);

  // Planning mode: a mission draft edited over the map (see MissionPlanPanel). Fly-to and the vehicle mission's
  // popups are off while it is on, so a map click can only ever mean one thing.
  const planning = useMissionPlanStore((s) => s.active);
  // Either draft (mission or rally) with unsaved changes.
  const planDirty = useMissionPlanStore((s) => s.active && isAnyDirty(s));
  const planLayer = useMissionPlanStore((s) => s.layer);
  /** The connected vehicle flies spline waypoints as curves (Copter); others skip them. */
  const vehicleSplines = fliesSplines(getVehicleCategory(heartbeat.type));
  // What the waypoint radii are drawn from: the vehicle's type and radius parameters (or the last vehicle's).
  const radiusKey = useTelemetryStore(
    (s) =>
      `${s.heartbeat.type}:${s.heartbeat.modeName === 'DISCONNECTED'}:${RADIUS_PARAMS.map((n) => s.parameters[n]?.value ?? '').join(',')}`
  );
  const lastVehicle = useLastVehicleStore();
  const planTool = useMissionPlanStore((s) => s.tool);
  const planSelected = useMissionPlanStore((s) => s.selected);
  const planRallySelected = useMissionPlanStore((s) => s.rally.selected);
  const planningRef = useRef(planning);
  planningRef.current = planning;
  const [mapReady, setMapReady] = useState(false);
  /** The map card fills the window (planning on a small map). */
  // Planning resumed after a reload comes back maximized or not, as it was left.
  const [maximized, setMaximized] = useState(
    () => useMissionPlanStore.getState().active && readFlag(PLAN_MAXIMIZED_NOW_KEY, false)
  );
  // The maximized map starts below the navbar, which stays in view with its telemetry. The navbar is sticky at the
  // top, so its height is the offset: unlike its on-screen position, that doesn't move with scrolling, pinch-zoom or
  // a mobile address bar. Measured before paint (no frame drawn under the navbar), and again when the navbar
  // changes height (it wraps to more rows on a narrow screen).
  const navHeight = () => document.getElementById('app-navbar')?.offsetHeight ?? 0;
  const [navBottom, setNavBottom] = useState(navHeight);
  useLayoutEffect(() => {
    if (!maximized) return;
    const nav = document.getElementById('app-navbar');
    if (!nav) return;
    const update = () => setNavBottom(nav.offsetHeight);
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(nav);
    return () => ro?.disconnect();
  }, [maximized]);

  /** The map is maximized only because it is too small to edit in place, not by preference. */
  const forcedMaxRef = useRef(maximized && readFlag(PLAN_MAXIMIZE_FORCED_KEY, false));
  /**
   * Maximize or restore by the user's own hand: remembered as how they like to plan, except restoring a maximize
   * that size forced (that says nothing about how they plan on a bigger map).
   */
  const setMaximizedByUser = (v: boolean) => {
    // The user decided: no later size check may override (or mislabel) it.
    resumeCheckRef.current = false;
    setMaximized(v);
    const forced = forcedMaxRef.current;
    forcedMaxRef.current = false;
    if (!v && forced) return;
    writeFlag(PLAN_MAXIMIZE_PREF_KEY, v);
  };
  const mapAreaRef = useRef<HTMLDivElement | null>(null);
  const [mapAreaWidth, setMapAreaWidth] = useState(0);
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  /** The planning right-click menu, when open. */
  const [planMenu, setPlanMenu] = useState<PlanMenuTarget | null>(null);
  const closePlanMenu = useCallback(() => setPlanMenu(null), []);
  /** The vehicle's mission at the moment the upload confirmation opened, for its change list. */
  const [draftUploadVehicle, setDraftUploadVehicle] = useState<MissionDraft | null>(null);
  /** The vehicle's rally points when the rally upload confirmation opened. */
  const [rallyUploadVehicle, setRallyUploadVehicle] = useState<RallyDraft | null>(null);
  /** The vehicle's fence when the fence upload confirmation opened. */
  const [fenceUploadVehicle, setFenceUploadVehicle] = useState<FenceDraft | null>(null);

  useEffect(() => {
    flyToModeRef.current = flyToMode;
    if (!flyToMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFlyToMode(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [flyToMode]);

  const [missionStatus, setMissionStatus] = useState<MissionManagerStatus>({
    isFetching: false,
    method: 'idle',
    waypointCount: 0,
    fenceCount: 0,
    rallyCount: 0,
    message: '',
  });

  // Responsive header badge visibility to keep top bar on a single row without feedback oscillation
  const [hideBadges, setHideBadges] = useState(false);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const rightControlsRef = useRef<HTMLDivElement | null>(null);

  const userWpCount = Math.max(0, missionWaypoints.length - 1);

  useEffect(() => {
    const updateBadgeVisibility = () => {
      const header = headerRef.current;
      const controls = rightControlsRef.current;
      if (!header || !controls) return;

      const headerWidth = header.clientWidth;
      const controlsWidth = controls.offsetWidth;

      setHideBadges((prev) =>
        computeMapBadgeVisibility({
          headerWidth,
          controlsWidth,
          userWpCount,
          fenceCount: fencePoints.length,
          rallyCount: rallyPoints.length,
          isFetching: missionStatus.isFetching,
          previouslyHidden: prev,
        })
      );
    };

    updateBadgeVisibility();

    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      updateBadgeVisibility();
    });

    if (headerRef.current) {
      observer.observe(headerRef.current);
    }
    if (rightControlsRef.current) {
      observer.observe(rightControlsRef.current);
    }

    return () => {
      observer.disconnect();
    };
  }, [userWpCount, fencePoints.length, rallyPoints.length, missionStatus.isFetching, colSpan]);

  const handleFileDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);

    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;
    if (planningRef.current) await loadFileIntoDraft(files[0]);
    else await loadMissionFile(files[0]);
  };

  /** Parses a dropped or picked flight plan file and shows its preview, ready to upload. */
  const loadMissionFile = async (file: File) => {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const buffer = new Uint8Array(arrayBuffer);
      const parsed = parseDroppedMissionFile(file.name, buffer);
      if (!parsed || parsed.items.length === 0) {
        setUploadError('Unable to parse file. Format not recognized or file is empty.');
        setTimeout(() => setUploadError(null), 6000);
        return;
      }
      setPendingUpload({ filename: file.name, buffer, parsed });
    } catch (err: any) {
      console.error('Failed to parse dropped flight plan file:', err);
      setUploadError(err?.message || 'Failed to parse dropped flight plan file');
      setTimeout(() => setUploadError(null), 7000);
    }
  };

  const handleCancelUpload = () => {
    previewLayersRef.current.forEach((l) => l.remove());
    previewLayersRef.current = [];
    setPendingUpload(null);
  };

  const handleConfirmUpload = async () => {
    if (!pendingUpload) return;
    const { filename, buffer } = pendingUpload;
    handleCancelUpload();

    try {
      const result = await missionManager.uploadFile(filename, buffer);
      if (!result.success && result.error) {
        setUploadError(result.error);
        setTimeout(() => setUploadError(null), 7000);
      }
    } catch (err: any) {
      console.error('Failed to upload flight plan file:', err);
      setUploadError(err?.message || 'Failed to upload flight plan file');
      setTimeout(() => setUploadError(null), 7000);
    }
  };

  // Render dashed preview overlay on map whenever a pending upload is staged
  useEffect(() => {
    previewLayersRef.current.forEach((l) => l.remove());
    previewLayersRef.current = [];

    if (!pendingUpload || !mapInstanceRef.current) return;

    const map = mapInstanceRef.current;
    const previewPoints: [number, number][] = [];

    const renderItemsPreview = (items: MissionItemIntData[], type: string) => {
      if (type === 'mission') {
        // Only items with a position (for the others x/y are plain params), drawn along the path the vehicle
        // flies (missionPath: spline legs curved for a copter), each labeled with its item number.
        const sorted = [...items].sort((a, b) => a.seq - b.seq);
        const pathItems: PathItem[] = sorted.map((w) => ({
          command: w.command,
          lat: w.x ?? 0,
          lon: w.y ?? 0,
          alt: w.z ?? 0,
          frame: w.frame ?? 3,
          param1: w.param1 ?? 0,
        }));
        const splines = fliesSplines(getVehicleCategory(useTelemetryStore.getState().heartbeat.type));
        const pinned = sorted
          .map((w, i) => ({ seq: w.seq, i }))
          .filter(({ i }) => drawablePosition(pathItems[i].command, pathItems[i].lat, pathItems[i].lon));
        const validCoords = pinned.map(({ i }) => [pathItems[i].lat, pathItems[i].lon] as [number, number]);

        if (validCoords.length > 0) {
          validCoords.forEach((pt) => previewPoints.push(pt));
          const legs = missionPathLegs(pathItems, routeIndices(pathItems, splines), splines);
          const line = L.polyline(joinLegs(legs), {
            color: '#f59e0b',
            weight: 3,
            dashArray: '6, 6',
            opacity: 0.9,
          }).addTo(map);
          previewLayersRef.current.push(line);

          validCoords.forEach(([lat, lon], k) => {
            const label = pinned[k].seq;
            const icon = L.divIcon({
              className: 'preview-wp-icon',
              html: `<div style="background:#f59e0b;color:#000;font-size:10px;font-weight:bold;width:18px;height:18px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:1.5px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.6);">${label}</div>`,
              iconSize: [18, 18],
              iconAnchor: [9, 9],
            });
            const marker = L.marker([lat, lon], { icon }).addTo(map);
            previewLayersRef.current.push(marker);
          });
        }
      } else if (type === 'fence') {
        const fps = items.map((it) => ({
          seq: it.seq,
          command: it.command,
          lat: it.x ?? 0,
          lon: it.y ?? 0,
          alt: it.z ?? 0,
          param1: it.param1,
          inclusion: it.command === 5001 || it.command === 5003 || it.command === 5005,
        }));
        const polys = groupFencePolygons(fps);
        polys.forEach((p) => {
          if (p.points && p.points.length > 0) {
            p.points.forEach((pt: [number, number]) => previewPoints.push(pt));
            const poly = L.polygon(p.points, {
              color: '#f97316',
              weight: 2,
              dashArray: '6, 6',
              fillColor: '#ea580c',
              fillOpacity: 0.15,
            }).addTo(map);
            previewLayersRef.current.push(poly);
          }
        });
      } else if (type === 'rally') {
        items.forEach((rp) => {
          if (rp.x && rp.y) {
            previewPoints.push([rp.x, rp.y]);
            const icon = L.divIcon({
              className: 'preview-rally-icon',
              html: `<div style="background:#a855f7;color:#fff;font-size:10px;font-weight:bold;width:16px;height:16px;border-radius:3px;display:flex;align-items:center;justify-content:center;border:1px solid #fff;">R</div>`,
              iconSize: [16, 16],
              iconAnchor: [8, 8],
            });
            const marker = L.marker([rp.x, rp.y], { icon }).addTo(map);
            previewLayersRef.current.push(marker);
          }
        });
      }
    };

    if (pendingUpload.parsed.sections && pendingUpload.parsed.sections.length > 0) {
      pendingUpload.parsed.sections.forEach((sec) => renderItemsPreview(sec.items, sec.type));
    } else {
      renderItemsPreview(pendingUpload.parsed.items, pendingUpload.parsed.type);
    }

    if (previewPoints.length > 0) {
      setFollowVehicle(false);
      followVehicleRef.current = false;
      map.fitBounds(L.latLngBounds(previewPoints), { padding: [50, 50] });
    }
  }, [pendingUpload]);

  // Track waypoint/mission download state
  useEffect(() => {
    return missionManager.onStatusChange((st) => {
      setMissionStatus(st);
    });
  }, []);

  // The flight trail follows the store without re-rendering the map: each new point extends the last chunk; a trim
  // or clear (rare) rebuilds the chunks. Runs once the map exists (drawing the trail recorded so far at once, e.g.
  // on coming back to the map's tab), and clears its chunks when the map goes.
  useEffect(() => {
    if (!mapReady) return;
    let resets = -1;
    let drawn = 0;
    const sync = () => {
      const map = mapInstanceRef.current;
      if (!map) return;
      const st = useTelemetryStore.getState();
      const trace = st.flightTrace;
      if (st.traceResets !== resets || drawn > trace.length) {
        resets = st.traceResets;
        trailChunksRef.current.forEach((c) => c.remove());
        trailChunksRef.current = [];
        drawn = 0;
      }
      for (; drawn < trace.length; drawn++) {
        let chunk = trailChunksRef.current[trailChunksRef.current.length - 1];
        if (!chunk || chunk.getLatLngs().length >= TRAIL_CHUNK) {
          // A new chunk starts at the previous one's last point, so the line stays joined.
          const prev = drawn > 0 ? [trace[drawn - 1]] : [];
          chunk = L.polyline(prev, { ...TRAIL_STYLE, pane: 'trailPane', interactive: false }).addTo(map);
          trailChunksRef.current.push(chunk);
        }
        chunk.addLatLng(trace[drawn]);
      }
    };
    sync();
    const unsubscribe = useTelemetryStore.subscribe((st, prev) => {
      if (st.traceVersion !== prev.traceVersion) sync();
    });
    return () => {
      unsubscribe();
      trailChunksRef.current.forEach((c) => c.remove());
      trailChunksRef.current = [];
    };
  }, [mapReady]);

  // Register subscription for position
  useEffect(() => {
    messageRateManager.registerRequirement('map-pos', MAVLINK_MSG_ID.GLOBAL_POSITION_INT);
    return () => {
      messageRateManager.unregisterRequirement('map-pos');
    };
  }, []);

  // Invalidate map size on container resize
  useEffect(() => {
    if (!mapContainerRef.current) return;
    // At most once a frame, without animation: dragging a Cockpit divider resizes the map on every pointer move.
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        mapInstanceRef.current?.invalidateSize({ animate: false });
      });
    });
    ro.observe(mapContainerRef.current);
    return () => {
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  // Scroll and touch zoom centering during follow
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    if (followVehicle) {
      map.options.scrollWheelZoom = 'center';
      map.options.touchZoom = 'center';
    } else {
      map.options.scrollWheelZoom = true;
      map.options.touchZoom = true;
    }
  }, [followVehicle]);

  // Request waypoints, fences, and rally points from ArduPilot
  const handleFetchMission = () => {
    missionManager.fetchMission();
  };

  // Fits the vehicle and the mission's waypoints. Fence and rally points join only when there is no mission to
  // fit, or while the planner is editing that layer: a wide fence would otherwise zoom out past the route.
  const handleFitBounds = () => {
    if (!mapInstanceRef.current) return;

    const points: [number, number][] = [];
    const extras: [number, number][] = [];
    const position = useTelemetryStore.getState().position;
    if (position.lat !== 0 || position.lon !== 0) {
      points.push([position.lat, position.lon]);
    }
    let missionCount = 0;
    const addMission = (lat: number, lon: number) => {
      points.push([lat, lon]);
      missionCount++;
    };
    missionWaypoints.forEach((w) => {
      // Commands without a location carry plain parameters in lat/lon (gimbal flags, shot numbers): skip them.
      if (cmdUsesPosition(w.command) && (w.lat !== 0 || w.lon !== 0)) addMission(w.lat, w.lon);
    });
    if (planningRef.current) {
      const st = useMissionPlanStore.getState();
      st.history.present.items.forEach((it) => {
        if (drawablePosition(it.command, it.x, it.y)) addMission(it.x, it.y);
      });
      const rallyPts = st.layer === 'rally' ? points : extras;
      const fencePts = st.layer === 'fence' ? points : extras;
      st.rally.history.present.points.forEach((p) => {
        if (validMapPosition(p.lat, p.lon)) rallyPts.push([p.lat, p.lon]);
      });
      // Circles by their extent, so the whole circle fits.
      st.fence.history.present.shapes.forEach((sh) => {
        fencePts.push(...fenceShapeExtent(sh));
      });
      const rp = st.fence.history.present.returnPoint;
      if (rp && validMapPosition(rp.lat, rp.lon)) fencePts.push([rp.lat, rp.lon]);
    }
    fencePoints.forEach((f) => {
      if (f.lat !== 0 || f.lon !== 0) extras.push([f.lat, f.lon]);
    });
    rallyPoints.forEach((r) => {
      if (r.lat !== 0 || r.lon !== 0) extras.push([r.lat, r.lon]);
    });
    if (missionCount === 0 && points.length <= 1) points.push(...extras);

    if (points.length > 0) {
      setFollowVehicle(false);
      followVehicleRef.current = false;
      mapInstanceRef.current.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: FIT_MAX_ZOOM });
    }
  };

  // Every layer looks in the offline store first (kept, downloaded and imported tiles), then loads as usual.
  const createTileLayer = (layerType: MapLayerType): L.TileLayer => {
    const offline = useOfflineMapStore.getState();
    if (layerType === 'custom' && offline.customSource) {
      const src = offline.customSource;
      return offlineAwareTileLayer(src.url, {
        // Leaflet writes attributions as HTML: what the user typed (or a file brought) is shown as text.
        attribution: escapeHtml(src.attribution || src.name),
        subdomains: effectiveSubdomains(src.subdomains),
        maxNativeZoom: src.maxZoom,
        maxZoom: MAP_MAX_ZOOM,
        crossOrigin: true,
      });
    }
    if (layerType.startsWith('import:')) {
      const area = offline.areas.find((a) => `import:${a.id}` === layerType);
      if (area) {
        return offlineAwareTileLayer(`${IMPORT_HOST}/${area.id}/{z}/{x}/{y}`, {
          // From the file's metadata: escaped, never HTML (Leaflet sets attributions with innerHTML).
          attribution: escapeHtml(area.attribution || area.name),
          minNativeZoom: area.minZoom,
          maxNativeZoom: area.maxZoom,
          maxZoom: MAP_MAX_ZOOM,
          // A set covers its own area: no requests (that would fail) outside it.
          bounds: area.bounds
            ? L.latLngBounds([area.bounds.south, area.bounds.west], [area.bounds.north, area.bounds.east])
            : undefined,
        });
      }
    }
    switch (layerType) {
      case 'street':
        return offlineAwareTileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
          maxNativeZoom: 19,
          maxZoom: MAP_MAX_ZOOM,
          crossOrigin: true,
        });
      case 'satellite':
      default:
        return offlineAwareTileLayer(
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          {
            attribution: 'Tiles &copy; Esri &mdash; Source: Esri, USGS, NOAA',
            maxNativeZoom: 19,
            maxZoom: MAP_MAX_ZOOM,
            crossOrigin: true,
          }
        );
    }
  };

  /**
   * While an area is being kept, every tile this layer loads goes into it: only the layer it was started on (a
   * switch to another doesn't mix its tiles in), and never an imported set (offline already).
   */
  const keepTilesFrom = (layer: L.TileLayer, type: MapLayerType): L.TileLayer => {
    if (type.startsWith('import:')) return layer;
    layer.on('tileload', (e: L.TileEvent) => {
      const { keeper, keepingLayer } = useOfflineMapStore.getState();
      if (keeper && keepingLayer === type) void keeper.keepTile(layer.getTileUrl(e.coords));
    });
    return layer;
  };

  const openFlyToPrompt = (lat: number, lon: number, accuracyM?: number) => {
    const st = useTelemetryStore.getState();
    if (st.heartbeat.lastHeartbeatTime === 0 || st.heartbeat.modeName === 'DISCONNECTED') return;
    if (useReplayStore.getState().active) return;
    // Typed in the display units (ft or m); sent in meters. Read now: this runs from map handlers bound at mount,
    // so a unit captured then could be stale.
    const curAlt = Math.max(10, st.position.relativeAlt || 20);
    setFlyToAltInput(String(Math.round(lengthUnit(useUnitsStore.getState().system).fromSi(curAlt))));
    setPendingFlyTo({ lat, lon, accuracyM });
    setFlyToMode(false);
  };

  // Geolocation needs a secure page (https or localhost) and a browser that has it.
  const canLocate =
    typeof navigator !== 'undefined' &&
    'geolocation' in navigator &&
    (typeof window === 'undefined' || window.isSecureContext);

  /** "Fly to me": the browser's location, offered in the same card as a picked point. */
  const handleFlyToMe = () => {
    if (!canLocate || locating) return;
    setLocating(true);
    setLocateError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const { latitude: lat, longitude: lon, accuracy } = pos.coords;
        const map = mapInstanceRef.current;
        if (map && !map.getBounds().pad(-0.1).contains([lat, lon])) {
          // Bring both the vehicle and the person into view.
          setFollowVehicle(false);
          followVehicleRef.current = false;
          const v = useTelemetryStore.getState().position;
          const pts: [number, number][] = [[lat, lon]];
          if (v.lat !== 0 || v.lon !== 0) pts.push([v.lat, v.lon]);
          map.fitBounds(L.latLngBounds(pts), {
            padding: [60, 60],
            maxZoom: Math.max(map.getZoom(), 17),
            animate: false,
          });
        }
        openFlyToPrompt(lat, lon, accuracy);
      },
      (err) => {
        setLocating(false);
        setLocateError(
          err.code === err.PERMISSION_DENIED
            ? 'Location is blocked for this site. Allow it in the browser to use Fly to me.'
            : err.code === err.TIMEOUT
              ? 'Timed out finding your location.'
              : 'Your location is not available.'
        );
        setTimeout(() => setLocateError(null), 6000);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
    );
  };

  // Initialize Leaflet map
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const position = useTelemetryStore.getState().position;
    const hasFix = position.lat !== 0 || position.lon !== 0;
    // Following: center on the vehicle. Otherwise back where the user left the map. With neither (a fresh load
    // before a fix), home: one the vehicle gave this session, else where it was last session, else the cached
    // mission's item 0; and only failing all of those, the middle of the US.
    const st = useTelemetryStore.getState();
    const knownHome =
      st.homePosition.source !== 'none' && (st.homePosition.lat !== 0 || st.homePosition.lon !== 0)
        ? st.homePosition
        : null;
    const home = (st.homeFromVehicle ? knownHome : null) ?? st.lastKnownHome ?? knownHome;
    const [initialLat, initialLon]: [number, number] =
      savedMapView && !(savedMapView.follow && hasFix)
        ? savedMapView.center
        : hasFix
          ? [position.lat, position.lon]
          : home
            ? [home.lat, home.lon]
            : [39.8283457, -98.5794797];
    const following = savedMapView?.follow ?? true;

    mapContainerRef.current.classList.add('gs-map');
    const map = L.map(mapContainerRef.current, {
      center: [initialLat, initialLon],
      zoom: initialZoom(),
      maxZoom: MAP_MAX_ZOOM,
      // Half levels, as Mission Planner's zoom box steps (0.5): a wheel notch, a pinch's end, +/- and a double-click
      // move half a level, so the right view is easier to land on. Tiles between two levels are scaled from the
      // nearer one. A wheel notch is about 100 px of scroll (Chrome on Linux; half that on Windows): at Leaflet's
      // default 60 px per level that was 1.5 to 2 levels after rounding up; at 140 it's under half, rounded up to 0.5.
      zoomSnap: 0.5,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 140,
      zoomControl: false,
      scrollWheelZoom: following ? 'center' : true,
      touchZoom: following ? 'center' : true,
    });

    const saveView = () => {
      const c = map.getCenter();
      savedMapView = {
        zoom: map.getZoom(),
        center: [c.lat, c.lng],
        follow: followVehicleRef.current,
        layer: mapLayerRef.current,
      };
    };
    map.on('moveend', saveView);
    map.on('zoomend', () => {
      try {
        localStorage.setItem(ZOOM_KEY, String(map.getZoom()));
      } catch {}
    });

    const tileLayer = keepTilesFrom(createTileLayer(mapLayerRef.current), mapLayerRef.current);
    tileLayer.addTo(map);
    activeTileLayerRef.current = tileLayer;

    // Custom map panes for strict z-index layering (ensures trace and vehicle are never obscured)
    map.createPane('fencesPane');
    map.getPane('fencesPane')!.style.zIndex = '410';

    map.createPane('missionLinesPane');
    map.getPane('missionLinesPane')!.style.zIndex = '420';

    map.createPane('trailPane');
    map.getPane('trailPane')!.style.zIndex = '450';

    map.createPane('rallyMarkersPane');
    map.getPane('rallyMarkersPane')!.style.zIndex = '580';

    map.createPane('missionMarkersPane');
    map.getPane('missionMarkersPane')!.style.zIndex = '600';

    map.createPane('vehicleMarkerPane');
    map.getPane('vehicleMarkerPane')!.style.zIndex = '700';

    // Interaction listeners: unlock follow mode when user drags the map
    map.on('dragstart', () => {
      isInteractingRef.current = true;
      isFlyingToRef.current = false;
      setFollowVehicle(false);
      followVehicleRef.current = false;
    });
    map.on('dragend', () => {
      isInteractingRef.current = false;
    });
    map.on('zoomstart', () => {
      isInteractingRef.current = true;
      isFlyingToRef.current = false;
    });
    map.on('zoomend', () => {
      isInteractingRef.current = false;
    });

    // Right-click (or long-press on mobile) opens Guided Fly-To-Here prompt
    map.on('contextmenu', (e: L.LeafletMouseEvent) => {
      if (planningRef.current) {
        // Planning: the map's menu offers placing a waypoint here, never fly-to.
        if (!useMissionPlanStore.getState().uploading) {
          setPlanMenu({
            kind: 'map',
            layer: useMissionPlanStore.getState().layer,
            lat: e.latlng.lat,
            lon: e.latlng.lng,
            x: e.containerPoint.x,
            y: e.containerPoint.y,
          });
        }
        return;
      }
      openFlyToPrompt(e.latlng.lat, e.latlng.lng);
    });
    // The menu is anchored to a point on the screen: moving the map would leave it pointing at the wrong place.
    map.on('movestart zoomstart resize', () => setPlanMenu(null));

    // Left-click picks the point while the Fly To button is armed
    map.on('click', (e: L.LeafletMouseEvent) => {
      if (flyToModeRef.current && !planningRef.current) {
        openFlyToPrompt(e.latlng.lat, e.latlng.lng);
      }
    });

    // Vehicle Marker with custom rotating SVG (scoped to marker element without CSS transition delay)
    const vehicleIcon = L.divIcon({
      className: 'vehicle-marker-icon',
      html: `
        <div class="vehicle-icon-rotator" style="transform: rotate(${yawRef.current}deg); width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.8));">
          ${renderVehicleSvg(heartbeat.type)}
        </div>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    });

    const marker = L.marker([initialLat, initialLon], {
      icon: vehicleIcon,
      pane: 'vehicleMarkerPane',
      zIndexOffset: 10000,
    }).addTo(map);
    vehicleMarkerRef.current = marker;

    // The trail is drawn by the trail effect once the map is ready. SVG, not a canvas: a canvas renderer reallocates
    // and redraws its whole canvas after every map move, and following a vehicle moves the map nearly every frame;
    // SVG only shifts its viewBox, and off-screen chunks are skipped.

    // Mission polyline - Mission Planner bright electric yellow mission path
    const missionPoly = L.polyline([], {
      color: '#ffff00',
      weight: 3,
      opacity: 1.0,
      pane: 'missionLinesPane',
    }).addTo(map);
    missionPolylineRef.current = missionPoly;
    // Home to the first waypoint, dashed: the vehicle's way onto the mission, not a leg of it.
    missionHomeLegRef.current = L.polyline([], {
      color: '#ffff00',
      weight: 2.5,
      opacity: 1.0,
      dashArray: '7, 6',
      pane: 'missionLinesPane',
    }).addTo(map);

    mapInstanceRef.current = map;
    setMapReady(true);

    return () => {
      saveView();
      // A pan or zoom animation still running can fire moveend after remove(), when the map has no panes left to
      // read its center from (switching tabs mid-animation): stop listening first.
      map.off('moveend', saveView);
      map.remove();
      mapInstanceRef.current = null;
      setMapReady(false);
    };
  }, []);

  useDraftLayer(mapInstanceRef, mapReady, (layer, index, x, y) => setPlanMenu({ kind: 'item', layer, index, x, y }));
  useFenceDraftLayer(mapInstanceRef, mapReady, setPlanMenu);
  useTrafficLayer(mapInstanceRef, mapReady);
  useOtherVehiclesLayer(mapInstanceRef, mapReady);
  useGimbalLayer(mapInstanceRef, mapReady);
  // The draft's terrain profile and clearance issues, while planning.
  useMissionTerrain();
  // The profile's point marked on the map, and the route on the map pointing into the profile.
  useProfileLink(mapInstanceRef, mapReady);
  const showProfile = useMissionTerrainStore((s) => s.showProfile);
  // The elevation data's attribution, while it is in use.
  const terrainOn = useTerrainStore((s) => s.enabled);
  useEffect(() => {
    const ctl = mapInstanceRef.current?.attributionControl;
    if (!ctl || !mapReady || !terrainOn) return;
    ctl.addAttribution(TERRAIN_ATTRIBUTION);
    return () => {
      ctl.removeAttribution(TERRAIN_ATTRIBUTION);
    };
  }, [mapReady, terrainOn]);

  const planLayout = mapAreaWidth >= 560 ? 'side' : 'sheet';
  // Keep the tile attribution clear of the editor. Set on the element directly: Leaflet owns its className.
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el) return;
    el.classList.toggle('gs-plan-side', planning && planLayout === 'side');
    el.classList.toggle('gs-plan-sheet', planning && planLayout === 'sheet');
  }, [planning, planLayout]);

  // The map area's width picks the editor layout: docked at the side when there's room, a bottom sheet otherwise.
  useEffect(() => {
    const el = mapAreaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setMapAreaWidth(el.clientWidth));
    ro.observe(el);
    setMapAreaWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  /** The vehicle's mission as a draft, with the known home when the mission has none. */
  const vehicleDraft = useCallback((): MissionDraft => {
    const s = useTelemetryStore.getState();
    const home =
      s.homePosition.source !== 'none'
        ? { lat: s.homePosition.lat, lon: s.homePosition.lon, alt: s.homePosition.alt }
        : undefined;
    return draftFromWaypoints(s.missionWaypoints, home);
  }, []);

  /** The vehicle's rally points as a draft. */
  const vehicleRallyDraft = useCallback(
    (): RallyDraft => rallyDraftFromPoints(useTelemetryStore.getState().rallyPoints),
    []
  );
  /** The vehicle's fence as a draft. */
  const vehicleFenceDraft = useCallback(
    (): FenceDraft => fenceDraftFromPoints(useTelemetryStore.getState().fencePoints),
    []
  );

  const startPlanning = () => {
    setFlyToMode(false);
    setPendingFlyTo(null);
    // Maximized unless the user last chose to plan in place; always on a map too small to edit in place (narrow, or
    // a sheet with no room for the list). Measured now, with the dashboard laid out.
    const area = mapAreaRef.current;
    const w = area?.clientWidth ?? 0;
    const h = area?.clientHeight ?? 0;
    const tooSmall = mapTooSmall(w, h);
    const prefer = readFlag(PLAN_MAXIMIZE_PREF_KEY, true);
    setMaximized(prefer || tooSmall);
    forcedMaxRef.current = tooSmall && !prefer;
    const s = useTelemetryStore.getState();
    useMissionPlanStore
      .getState()
      .start(
        vehicleDraft(),
        s.missionWaypoints.length > 0 ? { kind: 'vehicle' } : { kind: 'empty' },
        vehicleRallyDraft(),
        vehicleFenceDraft()
      );
  };

  // Entering planning, from the menu or resumed after a reload: stop following the vehicle (it would pan the map away
  // from the draft). Once per entry; following can be turned back on by hand.
  useEffect(() => {
    if (!planning) return;
    setFlyToMode(false);
    setFollowVehicle(false);
    followVehicleRef.current = false;
  }, [planning]);

  // Planning resumed after a reload in place: if the map turns out too small to edit in place (a phone, a narrow
  // window), maximize it. Judged once the map's size has held for a moment, not on the first measurement: while the
  // dashboard lays out, a brief narrow width would maximize for nothing. Only ever maximizes.
  // Only when no state was saved (storage blocked, or a session from before it was kept): a restore the user made
  // before reloading is respected.
  const resumeCheckRef = useRef(
    useMissionPlanStore.getState().active && !maximized && !hasFlag(PLAN_MAXIMIZED_NOW_KEY)
  );
  useEffect(() => {
    if (!resumeCheckRef.current) return;
    if (!planning) {
      resumeCheckRef.current = false;
      return;
    }
    if (mapAreaWidth === 0) return;
    const timer = setTimeout(() => {
      if (!resumeCheckRef.current) return; // the user maximized or restored meanwhile
      resumeCheckRef.current = false;
      const el = mapAreaRef.current;
      if (el && el.clientWidth > 0 && mapTooSmall(el.clientWidth, el.clientHeight)) {
        forcedMaxRef.current = true;
        setMaximized(true);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [planning, mapAreaWidth]);

  // Keep the current maximized state while planning, for a reload; forget it when planning ends.
  useEffect(() => {
    writeFlag(PLAN_MAXIMIZED_NOW_KEY, planning ? maximized : null);
    writeFlag(PLAN_MAXIMIZE_FORCED_KEY, planning && maximized ? forcedMaxRef.current : null);
  }, [planning, maximized]);

  const stopPlanning = () => {
    setPlanMenu(null);
    forcedMaxRef.current = false;
    useMissionPlanStore.getState().stop();
    setMaximized(false);
    setPlanNotice(null);
  };

  // Whether the vehicle's mission is known: a download has finished this session, or a mission is held (cached
  // from an earlier session, or uploaded). An empty list before any download is "unknown", not "empty mission".
  const missionFetchedRef = useRef(false);

  // Another vehicle is commanded: nothing staged for the old one carries over (an upload or fly-to waiting for
  // confirmation, the fly-to target shown), its mission counts as not yet downloaded, and the vehicle icon starts
  // afresh at the new vehicle's first fix (not glides there from the old one: the two boot clocks are unrelated).
  useEffect(
    () =>
      onActiveVehicleChange(() => {
        missionFetchedRef.current = false;
        // A download of the old vehicle stopped by the switch isn't a finished download of the new one.
        wasFetchingRef.current = false;
        setPendingUpload(null);
        setPendingFlyTo(null);
        setActiveFlyToTarget(null);
        fixesRef.current = [];
        displayPosRef.current = null;
      }),
    []
  );
  const wasFetchingRef = useRef(false);
  useEffect(() => {
    if (wasFetchingRef.current && !missionStatus.isFetching) missionFetchedRef.current = true;
    wasFetchingRef.current = missionStatus.isFetching;
  }, [missionStatus.isFetching]);

  // The vehicle's mission changed (a download, an upload elsewhere): a clean draft follows it; a draft with changes
  // is kept and the banner says the vehicle's mission changed. See vehicleMissionUpdate for when nothing happens.
  const planUploading = useMissionPlanStore((s) => s.uploading);
  useEffect(() => {
    if (!planning) return;
    const st = useMissionPlanStore.getState();
    const vehicle = vehicleDraft();
    const action = vehicleMissionUpdate({
      active: st.active,
      uploading: st.uploading,
      transferring: missionStatus.isFetching || Boolean(missionStatus.isUploading),
      vehicleKnown: missionWaypoints.length > 0 || missionFetchedRef.current,
      dirty: isDraftDirty(st),
      vehicleEqualsBase: draftsEqual(vehicle, st.base),
    });
    if (action === 'sync') st.syncFromVehicle(vehicle);
    else if (action === 'changed') st.setVehicleChanged(true);
    else if (action === 'unchanged') st.setVehicleChanged(false);
  }, [planning, missionWaypoints, missionStatus.isFetching, missionStatus.isUploading, planUploading, vehicleDraft]);

  // The same for the rally layer: a clean rally draft follows the vehicle's rally points; one with changes is kept.
  // Known once the vehicle has some, or a download (which fetches rally points too) has finished.
  useEffect(() => {
    if (!planning) return;
    const st = useMissionPlanStore.getState();
    const vehicle = vehicleRallyDraft();
    const action = vehicleMissionUpdate({
      active: st.active,
      uploading: st.uploading,
      transferring: missionStatus.isFetching || Boolean(missionStatus.isUploading),
      vehicleKnown: rallyPoints.length > 0 || missionFetchedRef.current,
      dirty: isRallyDirty(st),
      vehicleEqualsBase: rallyDraftsEqual(vehicle, st.rally.base),
    });
    if (action === 'sync') st.rallySyncFromVehicle(vehicle);
    else if (action === 'changed') st.setRallyVehicleChanged(true);
    else if (action === 'unchanged') st.setRallyVehicleChanged(false);
  }, [planning, rallyPoints, missionStatus.isFetching, missionStatus.isUploading, planUploading, vehicleRallyDraft]);

  // And for the fence layer (a download fetches the fence too).
  useEffect(() => {
    const st = useMissionPlanStore.getState();
    const vehicle = vehicleFenceDraft();
    const action = vehicleMissionUpdate({
      active: planning,
      uploading: planUploading,
      transferring: missionStatus.isFetching || Boolean(missionStatus.isUploading),
      vehicleKnown: fencePoints.length > 0 || missionFetchedRef.current,
      dirty: isFenceDirty(st),
      vehicleEqualsBase: fenceDraftsEqual(vehicle, st.fence.base),
    });
    if (action === 'sync') st.fenceSyncFromVehicle(vehicle);
    else if (action === 'changed') st.setFenceVehicleChanged(true);
    else if (action === 'unchanged') st.setFenceVehicleChanged(false);
  }, [planning, fencePoints, missionStatus.isFetching, missionStatus.isUploading, planUploading, vehicleFenceDraft]);

  /**
   * Upload the rally draft, read it back and compare, like the mission: only a matching read-back counts, and the
   * vehicle's copy then becomes the draft. Otherwise the draft is kept to fix or retry.
   */
  const uploadRally = async () => {
    setRallyUploadVehicle(null);
    const st = useMissionPlanStore.getState();
    if (st.uploading) return;
    const draft = st.rally.history.present;
    st.setUploading(true);
    setPlanNotice(null);
    try {
      const res = await missionManager.uploadRallyAndReadBack(rallyDraftToItems(draft));
      if (!res.success) {
        setPlanNotice(
          `Rally upload failed: ${res.error || 'the vehicle did not accept the rally points'}. The draft is unchanged.`
        );
        return;
      }
      const check = checkRallyReadBack(draft, res.readBack, res.readOk);
      if (check.status === 'unreadable') {
        // Acknowledged but not read back: most likely the vehicle holds the draft. Compare with what was uploaded.
        useMissionPlanStore.getState().rallyRebase(draft);
        setPlanNotice(
          'Rally points uploaded (the vehicle accepted them) but could not be read back to check. Download from the vehicle to verify.'
        );
        missionManager.report('Rally points uploaded but NOT verified', 10000);
        return;
      }
      if (check.status === 'mismatch') {
        useMissionPlanStore.getState().rallyRebase(check.vehicle);
        setPlanNotice(
          `Rally points uploaded, but the vehicle's do not match the draft (${check.differences.slice(0, 3).join('; ')}). The draft is kept; check it and upload again.`
        );
        missionManager.report('Rally points uploaded but NOT verified', 10000);
        return;
      }
      useMissionPlanStore.getState().rallyUploaded(check.vehicle);
      missionManager.report(`Rally points uploaded and verified (${draft.points.length})`);
    } catch (err: any) {
      setPlanNotice(`Rally upload failed: ${err?.message || err}. The draft is unchanged.`);
    } finally {
      useMissionPlanStore.getState().setUploading(false);
    }
  };

  /**
   * Upload the fence draft, read it back and compare, like the rally points. The confirmation has already checked
   * the vehicle's position against it.
   */
  const uploadFence = async () => {
    setFenceUploadVehicle(null);
    const st = useMissionPlanStore.getState();
    if (st.uploading) return;
    const draft = st.fence.history.present;
    st.setUploading(true);
    setPlanNotice(null);
    try {
      const res = await missionManager.uploadFenceAndReadBack(fenceDraftToItems(draft));
      if (!res.success) {
        setPlanNotice(
          `Fence upload failed: ${res.error || 'the vehicle did not accept the fence'}. The draft is unchanged.`
        );
        return;
      }
      const check = checkFenceReadBack(draft, res.readBack, res.readOk);
      if (check.status === 'unreadable') {
        useMissionPlanStore.getState().fenceRebase(draft);
        setPlanNotice(
          'Fence uploaded (the vehicle accepted it) but could not be read back to check. Download from the vehicle to verify.'
        );
        missionManager.report('Fence uploaded but NOT verified', 10000);
        return;
      }
      if (check.status === 'mismatch') {
        useMissionPlanStore.getState().fenceRebase(check.vehicle);
        setPlanNotice(
          `Fence uploaded, but the vehicle's does not match the draft (${check.differences.slice(0, 3).join('; ')}). The draft is kept; check it and upload again.`
        );
        missionManager.report('Fence uploaded but NOT verified', 10000);
        return;
      }
      useMissionPlanStore.getState().fenceUploaded(check.vehicle);
      missionManager.report(
        draft.shapes.length === 0 && !draft.returnPoint
          ? 'Fence cleared and verified'
          : `Fence uploaded and verified (${draft.shapes.length} shapes)`
      );
    } catch (err: any) {
      setPlanNotice(`Fence upload failed: ${err?.message || err}. The draft is unchanged.`);
    } finally {
      useMissionPlanStore.getState().setUploading(false);
    }
  };

  /**
   * Upload the draft, read the mission back and compare. Only a read-back that matches the route counts: the draft
   * then becomes what the vehicle holds. Otherwise the draft is kept to fix or retry, compared from now on with the
   * mission the vehicle actually has.
   */
  const uploadDraft = async () => {
    setDraftUploadVehicle(null);
    const st = useMissionPlanStore.getState();
    if (st.uploading) return;
    const draft = st.history.present;
    st.setUploading(true);
    setPlanNotice(null);
    try {
      const res = await missionManager.uploadMissionAndReadBack(draftToItems(draft));
      if (!res.success) {
        setPlanNotice(
          `Upload failed: ${res.error || 'the vehicle did not accept the mission'}. The draft is unchanged.`
        );
        return;
      }
      const check = checkReadBack(draft, res.readBack);
      const diff = check.comparison;
      if (check.status === 'unreadable') {
        // The vehicle acknowledged every item, so it most likely holds the draft; it just couldn't be checked.
        // Compare from now on with what was uploaded, not with an empty mission.
        useMissionPlanStore.getState().rebase(draft);
        setPlanNotice(
          'Uploaded (the vehicle accepted every item) but the mission could not be read back to check it. Download from the vehicle to verify.'
        );
        missionManager.report('Mission uploaded but NOT verified', 10000);
        return;
      }
      if (check.status === 'mismatch') {
        useMissionPlanStore.getState().rebase(check.vehicle);
        setPlanNotice(
          `Uploaded, but the vehicle's mission does not match the draft (${diff.structural.slice(0, 3).join('; ')}). The draft is kept; check it and upload again.`
        );
        missionManager.report('Mission uploaded but NOT verified', 10000);
        return;
      }
      useMissionPlanStore.getState().uploaded(check.vehicle);
      missionManager.report(`Mission uploaded and verified (${draft.items.length - 1} items)`);
      if (check.status === 'params-differ') {
        setPlanNotice(
          `Uploaded and verified. The vehicle stored some params differently (it doesn't keep every param): ${diff.params
            .slice(0, 3)
            .join('; ')}${diff.params.length > 3 ? '…' : ''}`
        );
      }
    } catch (err: any) {
      setPlanNotice(`Upload failed: ${err?.message || err}. The draft is unchanged.`);
    } finally {
      useMissionPlanStore.getState().setUploading(false);
    }
  };

  // Closing the tab with unsaved changes: the draft is kept in this browser, but say so.
  useEffect(() => {
    if (!planDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [planDirty]);

  // Planning keys, ignored while typing in a field: Escape cancels a fence polygon being drawn, then leaves the Place
  // tool, then the maximized view (planning stays on); Enter finishes the polygon and Backspace drops its last
  // vertex; Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl+Y redoes.
  useEffect(() => {
    if (!planning) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable))
        return;
      const st = useMissionPlanStore.getState();
      const drawing = st.layer === 'fence' ? st.fenceDrawing : null;
      if (drawing && drawing.length > 0) {
        if (e.key === 'Enter') {
          e.preventDefault();
          finishFencePolygon();
          return;
        }
        if (e.key === 'Backspace') {
          e.preventDefault();
          st.setFenceDrawing(drawing.length > 1 ? drawing.slice(0, -1) : null);
          return;
        }
        if (e.key === 'Escape') {
          st.setFenceDrawing(null);
          return;
        }
      }
      if (e.key === 'Escape') {
        if (st.tool === 'add') st.setTool('select');
        else if (maximized) setMaximizedByUser(false);
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        st.undo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        st.redo();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [planning, maximized]);

  // The Place tool: crosshair cursor, and no double-click zoom (two quick clicks add two waypoints, not zoom too).
  useEffect(() => {
    const el = mapContainerRef.current;
    const map = mapInstanceRef.current;
    const adding = planning && planTool === 'add';
    el?.classList.toggle('gs-plan-add', adding);
    if (map) {
      if (adding) map.doubleClickZoom.disable();
      else map.doubleClickZoom.enable();
    }
  }, [planning, planTool, mapReady]);

  const getMapCenter = useCallback(() => {
    const c = mapInstanceRef.current?.getCenter();
    return c ? { lat: c.lat, lon: c.lng } : null;
  }, []);

  /** Pan to a draft item when it is out of view. */
  const focusDraftItem = useCallback((index: number) => {
    const map = mapInstanceRef.current;
    const it = useMissionPlanStore.getState().history.present.items[index];
    if (!map || !it || !drawablePosition(it.command, it.x, it.y)) return;
    if (!map.getBounds().pad(-0.15).contains([it.x, it.y])) map.panTo([it.x, it.y], { animate: true, duration: 0.3 });
  }, []);

  /** Pan to a draft rally point when it is out of view. */
  const focusRallyPoint = useCallback((index: number) => {
    const map = mapInstanceRef.current;
    const p = useMissionPlanStore.getState().rally.history.present.points[index];
    if (!map || !p || (p.lat === 0 && p.lon === 0)) return;
    if (!map.getBounds().pad(-0.15).contains([p.lat, p.lon]))
      map.panTo([p.lat, p.lon], { animate: true, duration: 0.3 });
  }, []);

  /** Pan to a draft fence shape (or, with -2, the return point) when it is out of view. */
  const focusFenceShape = useCallback((index: number) => {
    const map = mapInstanceRef.current;
    const d = useMissionPlanStore.getState().fence.history.present;
    const sh = index >= 0 ? d.shapes[index] : undefined;
    const p =
      index === -2 ? d.returnPoint : sh ? (sh.kind === 'circle' ? sh.center : polygonCenter(sh.vertices)) : null;
    if (!map || !p || !validMapPosition(p.lat, p.lon)) return;
    if (!map.getBounds().pad(-0.15).contains([p.lat, p.lon]))
      map.panTo([p.lat, p.lon], { animate: true, duration: 0.3 });
  }, []);

  /**
   * A file opened while planning goes into the drafts, never straight to the vehicle: its mission into the mission
   * draft (home stays the draft's), its rally points into the rally draft, its fence into the fence draft. Each is
   * one undo step on its layer.
   */
  const loadFileIntoDraft = async (file: File) => {
    if (useMissionPlanStore.getState().uploading) {
      setPlanNotice(`${file.name} was not opened: wait for the upload to finish.`);
      return;
    }
    try {
      const parsed = parseDroppedMissionFile(file.name, new Uint8Array(await file.arrayBuffer()));
      if (!parsed) {
        setPlanNotice(`${file.name} is not a mission, rally, fence or plan file.`);
        return;
      }
      const sections = parsed.sections?.length
        ? parsed.sections
        : [{ type: parsed.type === 'plan' ? 'mission' : parsed.type, items: parsed.items }];
      const missionItems = sections.find((sec) => sec.type === 'mission')?.items ?? [];
      const rallyItems = sections.find((sec) => sec.type === 'rally')?.items ?? [];
      const fenceItems = sections.find((sec) => sec.type === 'fence')?.items ?? [];
      const st = useMissionPlanStore.getState();
      const loaded: string[] = [];
      const refused: string[] = [];
      const pts: [number, number][] = [];

      if (missionItems.length > 0) {
        const fromFile = draftFromItems(missionItems);
        const current = st.history.present;
        const draft: MissionDraft = { items: [current.items[0] ?? fromFile.items[0], ...fromFile.items.slice(1)] };
        if (st.replace(draft, { kind: 'file', name: file.name })) {
          loaded.push('mission');
          draft.items.forEach((it) => drawablePosition(it.command, it.x, it.y) && pts.push([it.x, it.y]));
        } else {
          refused.push('mission');
        }
      }
      if (rallyItems.length > 0) {
        const rally = rallyDraftFromItems(rallyItems);
        if (rally.points.length > 0) {
          if (st.rallyReplace(rally)) {
            loaded.push('rally points');
            // Only real positions: a point at 0,0 or out of range would zoom the map out to the whole world.
            rally.points.forEach((p) => validMapPosition(p.lat, p.lon) && pts.push([p.lat, p.lon]));
          } else {
            refused.push('rally points');
          }
        }
      }
      if (fenceItems.length > 0) {
        const fence = fenceDraftFromItems(fenceItems);
        if (fence.shapes.length > 0 || fence.returnPoint) {
          if (st.fenceReplace(fence)) {
            loaded.push('fence');
            fence.shapes.forEach((sh) => pts.push(...fenceShapeExtent(sh)));
            if (fence.returnPoint && validMapPosition(fence.returnPoint.lat, fence.returnPoint.lon))
              pts.push([fence.returnPoint.lat, fence.returnPoint.lon]);
          } else {
            refused.push('fence');
          }
        }
      }
      if (loaded.length === 0) {
        setPlanNotice(
          refused.length > 0
            ? `${file.name} was not opened: the drafts can't be changed right now.`
            : `${file.name} has no mission, rally points or fence to edit.`
        );
        return;
      }
      // Stay on the active layer if the file had something for it (a .plan usually carries all three); otherwise
      // show the first layer that was loaded.
      const layerOf = { mission: 'mission', 'rally points': 'rally', fence: 'fence' } as const;
      const now = useMissionPlanStore.getState().layer;
      if (!loaded.some((l) => layerOf[l as keyof typeof layerOf] === now)) {
        useMissionPlanStore.getState().setLayer(layerOf[loaded[0] as keyof typeof layerOf]);
      }
      setPlanNotice(`Loaded the ${loaded.join(' and ').replace(/ and (?=.* and )/g, ', ')} from ${file.name}.`);
      if (pts.length > 0)
        mapInstanceRef.current?.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: FIT_MAX_ZOOM });
    } catch (err: any) {
      setPlanNotice(err?.message || `Could not read ${file.name}.`);
    }
  };

  // Update Tile Layer when layerType changes (or the source behind it: your tile source edited, an imported set
  // listed once the stored areas load or deleted)
  useEffect(() => {
    if (!mapInstanceRef.current) return;

    if (activeTileLayerRef.current) {
      mapInstanceRef.current.removeLayer(activeTileLayerRef.current);
    }

    const newLayer = keepTilesFrom(createTileLayer(mapLayer), mapLayer);
    newLayer.addTo(mapInstanceRef.current);
    activeTileLayerRef.current = newLayer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapLayer, offlineLayerKey]);

  // Sync followVehicleRef with followVehicle state
  useEffect(() => {
    followVehicleRef.current = followVehicle;
  }, [followVehicle]);

  // Buffer incoming GPS fixes for linear interpolation (from the store directly: no render per fix)
  useEffect(() => {
    const ingest = (position: { lat: number; lon: number; timeBootMs: number }) => {
      if (position.lat === 0 && position.lon === 0) return;

      const now = performance.now();
      const fix: GpsFix = {
        t: now,
        timeBootMs: position.timeBootMs,
        lat: position.lat,
        lon: position.lon,
        yaw: yawRef.current,
      };

      const fixes = fixesRef.current;
      if (fixes.length > 0) {
        const prev = fixes[fixes.length - 1];
        // If gap exceeds 1.0s (telemetry dropout or link loss), reset history and snap immediately
        const gapMs = fix.timeBootMs > 0 && prev.timeBootMs > 0 ? fix.timeBootMs - prev.timeBootMs : now - prev.t;
        if (gapMs > 1000) {
          fixesRef.current = [fix];
          displayPosRef.current = { lat: fix.lat, lon: fix.lon, yaw: fix.yaw };
          if (vehicleMarkerRef.current) {
            vehicleMarkerRef.current.setLatLng([fix.lat, fix.lon]);
          }
          return;
        }
      }

      fixes.push(fix);
      if (fixes.length > 4) fixes.shift();

      // Instant initialization on first received point
      if (!displayPosRef.current) {
        displayPosRef.current = {
          lat: position.lat,
          lon: position.lon,
          yaw: yawRef.current,
        };
        if (vehicleMarkerRef.current) {
          vehicleMarkerRef.current.setLatLng([position.lat, position.lon]);
        }
      }
    };
    ingest(useTelemetryStore.getState().position);
    return useTelemetryStore.subscribe((st, prev) => {
      const p = st.position;
      const q = prev.position;
      if (p.timeBootMs !== q.timeBootMs || p.lat !== q.lat || p.lon !== q.lon) ingest(p);
    });
  }, []);

  // Linear interpolation played back one fix-interval late, camera locked to marker
  useEffect(() => {
    let animId: number;

    const animate = (now: number) => {
      animId = requestAnimationFrame(animate);

      const map = mapInstanceRef.current;
      const marker = vehicleMarkerRef.current;
      if (!map || !marker) return;

      const fixes = fixesRef.current;
      if (fixes.length === 0) return;

      let curLat = fixes[fixes.length - 1].lat;
      let curLon = fixes[fixes.length - 1].lon;
      const targetYaw = yawRef.current;

      if (fixes.length >= 2) {
        const p0 = fixes[fixes.length - 2];
        const p1 = fixes[fixes.length - 1];
        // Use true autopilot time_boot_ms delta if available to eliminate WebSocket arrival jitter
        const bootDt = p1.timeBootMs > 0 && p0.timeBootMs > 0 ? p1.timeBootMs - p0.timeBootMs : 0;
        const fixDt = bootDt > 10 && bootDt <= 1000 ? bootDt : p1.t - p0.t;
        if (fixDt > 10 && fixDt <= 1000) {
          // Play back one fix-interval late (steady, even motion)
          const u = Math.min(Math.max((now - p1.t) / fixDt, 0.0), 1.0);
          curLat = p0.lat + (p1.lat - p0.lat) * u;
          curLon = p0.lon + (p1.lon - p0.lon) * u;
        } else {
          // Gap > 1s (stop or link dropout): snap directly to newest fix
          curLat = p1.lat;
          curLon = p1.lon;
        }
      }

      const latLng: [number, number] = [curLat, curLon];
      // Settled (no new fix to play back, same heading): leave the marker alone, rather than move it and restyle its
      // icon 60 times a second while the vehicle sits still.
      const shown = displayPosRef.current;
      const moved = !shown || shown.lat !== curLat || shown.lon !== curLon || shown.yaw !== targetYaw;
      displayPosRef.current = { lat: curLat, lon: curLon, yaw: targetYaw };
      if (moved) {
        marker.setLatLng(latLng);
        const iconEl = marker.getElement()?.querySelector('.vehicle-icon-rotator') as HTMLElement | null;
        if (iconEl) {
          iconEl.style.transform = `rotate(${targetYaw.toFixed(1)}deg)`;
        }
      }

      // Camera locked to marker with integer pixel panBy only on non-zero steps
      if (followVehicleRef.current && !isInteractingRef.current && !flyToOpenRef.current) {
        const centerPoint = map.getSize().divideBy(2);
        const vehiclePoint = map.latLngToContainerPoint(latLng);
        const dx = vehiclePoint.x - centerPoint.x;
        const dy = vehiclePoint.y - centerPoint.y;
        const pixelDist = Math.hypot(dx, dy);

        if (pixelDist > 180 && !isFlyingToRef.current) {
          isFlyingToRef.current = true;
          map.panTo(latLng, { animate: true, duration: 0.4 });
          // panTo onto the current view never fires moveend; release the lock after the 0.4 s pan has had time.
          const safetyTimer = setTimeout(() => {
            isFlyingToRef.current = false;
          }, 800);
          map.once('moveend', () => {
            clearTimeout(safetyTimer);
            isFlyingToRef.current = false;
          });
        } else if (!isFlyingToRef.current) {
          const stepX = Math.round(dx);
          const stepY = Math.round(dy);

          // Only call panBy on non-zero steps to avoid 60fps tile recalculation
          if (stepX !== 0 || stepY !== 0) {
            map.panBy([stepX, stepY], { animate: false });
          }
        }
      }
    };

    animId = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(animId);
    };
  }, []);

  // Update vehicle icon when vehicle type changes
  useEffect(() => {
    if (!vehicleMarkerRef.current) return;
    const vehicleIcon = L.divIcon({
      className: 'vehicle-marker-icon',
      html: `
        <div class="vehicle-icon-rotator" style="transform: rotate(${yawRef.current}deg); width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.8));">
          ${renderVehicleSvg(heartbeat.type)}
        </div>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    });
    vehicleMarkerRef.current.setIcon(vehicleIcon);
    vehicleMarkerRef.current.setZIndexOffset(10000);
  }, [heartbeat.type]);

  // Hide vehicle marker when no valid GPS position has been received, and dim on link loss
  useEffect(() => {
    if (!vehicleMarkerRef.current) return;
    if (!hasValidPosition) {
      vehicleMarkerRef.current.setOpacity(0);
    } else if (!connected) {
      vehicleMarkerRef.current.setOpacity(0.45);
    } else {
      vehicleMarkerRef.current.setOpacity(1);
    }
  }, [hasValidPosition, connected]);

  // Render standalone Home ('H') marker when homePosition is known and not already rendered by mission WP #0
  useEffect(() => {
    if (!mapInstanceRef.current) return;

    if (homeMarkerRef.current) {
      homeMarkerRef.current.remove();
      homeMarkerRef.current = null;
    }

    const hasMissionHome = missionWaypoints.some((w) => w.seq === 0 && (w.lat !== 0 || w.lon !== 0));
    if (hasMissionHome || homeSource === 'none' || (homeLat === 0 && homeLon === 0)) {
      return;
    }

    const homeIcon = L.divIcon({
      className: 'home-standalone-marker',
      html: `
        <div style="filter: drop-shadow(0 3px 6px rgba(0,0,0,0.85)); width: 26px; height: 36px; display: flex; align-items: center; justify-content: center;">
          <svg width="26" height="36" viewBox="0 0 26 36" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M 13 35 L 4.2 14.5 A 9.5 9.5 0 1 1 21.8 14.5 Z" fill="#15803d" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>
            <circle cx="13" cy="11.5" r="7.5" fill="#ffffff" />
            <text x="13" y="15" font-size="10.5" font-weight="900" font-family="ui-monospace, monospace, sans-serif" text-anchor="middle" fill="#14532d">H</text>
          </svg>
        </div>
      `,
      iconSize: [26, 36],
      iconAnchor: [13, 35],
      popupAnchor: [0, -33],
    });

    const m = L.marker([homeLat, homeLon], {
      icon: homeIcon,
      pane: 'missionMarkersPane',
      zIndexOffset: 220,
    })
      .bindPopup(homePopupHtml(useTelemetryStore.getState().homePosition))
      .addTo(mapInstanceRef.current);

    homeMarkerRef.current = m;
    // Distance and bearing change with every position update: only the popup text follows them (below), the
    // marker isn't rebuilt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeLat, homeLon, homeSource, missionWaypoints]);

  // The home popup's vector changes with every fix: kept current from the store, not by re-rendering.
  useEffect(() => {
    homeMarkerRef.current?.setPopupContent(homePopupHtml(useTelemetryStore.getState().homePosition));
    return useTelemetryStore.subscribe((st, prev) => {
      if (st.homePosition !== prev.homePosition) homeMarkerRef.current?.setPopupContent(homePopupHtml(st.homePosition));
    });
  }, [homeAlt, formatHomeVector, unitSystem]);

  // While a point is picked, track it on screen and mark it on the map.
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !pendingFlyTo) {
      setFlyToAnchor(null);
      return;
    }
    const update = () => {
      const pt = map.latLngToContainerPoint([pendingFlyTo.lat, pendingFlyTo.lon]);
      const size = map.getSize();
      setFlyToAnchor({ x: pt.x, y: pt.y, width: size.x, height: size.y });
    };
    update();
    map.on('move zoom resize', update);
    const ghost = L.marker([pendingFlyTo.lat, pendingFlyTo.lon], {
      icon: L.divIcon({
        className: 'flyto-target-marker',
        html: flyToTargetSvg(0.55),
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      }),
      pane: 'missionMarkersPane',
      zIndexOffset: 310,
      interactive: false,
    }).addTo(map);
    const extras: L.Layer[] = [];
    if (pendingFlyTo.accuracyM !== undefined) {
      extras.push(
        L.circle([pendingFlyTo.lat, pendingFlyTo.lon], {
          radius: pendingFlyTo.accuracyM,
          color: '#60a5fa',
          weight: 1,
          fillOpacity: 0.12,
          interactive: false,
          pane: 'missionLinesPane',
        }).addTo(map),
        L.circleMarker([pendingFlyTo.lat, pendingFlyTo.lon], {
          radius: 6,
          color: '#ffffff',
          weight: 2,
          fillColor: '#3b82f6',
          fillOpacity: 1,
          interactive: false,
          pane: 'missionMarkersPane',
        }).addTo(map)
      );
    }
    return () => {
      map.off('move zoom resize', update);
      ghost.remove();
      extras.forEach((l) => l.remove());
    };
  }, [pendingFlyTo]);

  // A sent target is shown only while the vehicle is going there: it is dropped on arrival, when the vehicle
  // leaves GUIDED or disarms, and if GUIDED never takes hold after the send.
  const flyToStartRef = useRef<{ wasGuided: boolean; wasArmed: boolean } | null>(null);
  useEffect(() => {
    if (!activeFlyToTarget) {
      flyToStartRef.current = null;
      return;
    }
    const hb = useTelemetryStore.getState().heartbeat;
    flyToStartRef.current = { wasGuided: hb.modeName === 'GUIDED', wasArmed: hb.isArmed };
    // The send may itself have asked for GUIDED; give the mode change a moment, then give up on it.
    const t = setTimeout(() => {
      const mode = useTelemetryStore.getState().heartbeat.modeName;
      if (mode !== 'GUIDED' && mode !== 'DISCONNECTED') setActiveFlyToTarget(null);
    }, 3000);
    return () => clearTimeout(t);
  }, [activeFlyToTarget]);

  useEffect(() => {
    const start = flyToStartRef.current;
    // A dropped link says nothing about what the vehicle is doing; keep the target until it is heard again.
    if (!activeFlyToTarget || !start || heartbeat.modeName === 'DISCONNECTED') return;
    if (heartbeat.modeName === 'GUIDED') start.wasGuided = true;
    if (heartbeat.isArmed) start.wasArmed = true;
    const leftGuided = start.wasGuided && heartbeat.modeName !== 'GUIDED';
    const disarmed = start.wasArmed && !heartbeat.isArmed;
    if (leftGuided || disarmed) setActiveFlyToTarget(null);
  }, [activeFlyToTarget, heartbeat.modeName, heartbeat.isArmed]);

  useEffect(() => {
    if (!activeFlyToTarget) return;
    const check = (position: { lat: number; lon: number }) => {
      if (position.lat === 0 && position.lon === 0) return;
      const { distanceM } = computeDistanceAndBearing(
        position.lat,
        position.lon,
        activeFlyToTarget.lat,
        activeFlyToTarget.lon
      );
      // A little over the usual 2 m waypoint radius, so a vehicle holding just outside it still counts as there.
      if (distanceM < FLY_TO_ARRIVAL_M) setActiveFlyToTarget(null);
    };
    check(useTelemetryStore.getState().position);
    return useTelemetryStore.subscribe((st, prev) => {
      if (st.position !== prev.position) check(st.position);
    });
  }, [activeFlyToTarget]);

  // Render active Fly-To target marker (only re-creates when target changes)
  useEffect(() => {
    if (!mapInstanceRef.current) return;
    if (flyToMarkerRef.current) {
      flyToMarkerRef.current.remove();
      flyToMarkerRef.current = null;
    }

    if (!activeFlyToTarget) return;

    const targetIcon = L.divIcon({
      className: 'flyto-target-marker',
      html: flyToTargetSvg(1),
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });

    const m = L.marker([activeFlyToTarget.lat, activeFlyToTarget.lon], {
      icon: targetIcon,
      pane: 'missionMarkersPane',
      zIndexOffset: 300,
    })
      .bindPopup(
        `<b>Guided Fly-To Target</b><br/>Alt: ${popAlt(activeFlyToTarget.alt)} above home<br/>Lat: ${activeFlyToTarget.lat.toFixed(
          6
        )}<br/>Lon: ${activeFlyToTarget.lon.toFixed(6)}`
      )
      .addTo(mapInstanceRef.current);
    flyToMarkerRef.current = m;

    return () => {
      if (flyToMarkerRef.current) {
        flyToMarkerRef.current.remove();
        flyToMarkerRef.current = null;
      }
    };
  }, [activeFlyToTarget, unitSystem]);

  // Update dashed vector line connecting vehicle to target (efficient setLatLngs without recreation)
  useEffect(() => {
    const removeLine = () => {
      flyToLineRef.current?.remove();
      flyToLineRef.current = null;
    };
    // No target: no line, and no subscription running on every fix.
    if (!activeFlyToTarget) {
      removeLine();
      return;
    }
    const draw = (position: { lat: number; lon: number }) => {
      if (!mapInstanceRef.current) return;

      if (position.lat === 0 && position.lon === 0) {
        if (flyToLineRef.current) {
          flyToLineRef.current.remove();
          flyToLineRef.current = null;
        }
        return;
      }

      const latLngs: [number, number][] = [
        [position.lat, position.lon],
        [activeFlyToTarget.lat, activeFlyToTarget.lon],
      ];

      if (flyToLineRef.current) {
        flyToLineRef.current.setLatLngs(latLngs);
      } else {
        flyToLineRef.current = L.polyline(latLngs, {
          color: '#38bdf8',
          weight: 2.5,
          dashArray: '6, 6',
          opacity: 0.9,
          pane: 'missionLinesPane',
        }).addTo(mapInstanceRef.current);
      }
    };
    draw(useTelemetryStore.getState().position);
    return useTelemetryStore.subscribe((st, prev) => {
      if (st.position !== prev.position) draw(st.position);
    });
  }, [activeFlyToTarget]);

  const cancelFlyTo = useCallback(() => setPendingFlyTo(null), []);

  const handleConfirmFlyTo = () => {
    if (!pendingFlyTo) return;
    const typed = Number(flyToAltInput);
    const alt = Math.max(2, Number.isFinite(typed) && typed > 0 ? flyLen.toSi(typed) : 20);
    const { lat, lon } = pendingFlyTo;
    const encoder = mavlinkConnection.getEncoder();
    const sysId = heartbeat.systemId || 1;
    const compId = heartbeat.componentId || 1;

    // DO_REPOSITION asks for the change to GUIDED itself (param2 bit 0); set the mode too, for firmware that ignores it.
    if (heartbeat.modeName !== 'GUIDED') {
      const guidedNum = getGuidedModeNum(heartbeat.type);
      const modeCmd = encoder.createSetMode(sysId, compId, guidedNum);
      sendTrackedCommand(modeCmd, { label: 'Mode GUIDED', targetKey: 'mode:GUIDED' });
    }

    setPendingFlyTo(null);
    // No link, no command: show nothing (the command feedback reports it as not sent).
    if (mavlinkConnection.getStatus() !== 'connected') {
      sendTrackedCommand(encoder.createDoReposition(sysId, compId, lat, lon, alt), {
        label: 'Fly To',
        targetKey: 'action:reposition',
      });
      return;
    }

    const repoCmd = encoder.createDoReposition(sysId, compId, lat, lon, alt);
    sendTrackedCommand(repoCmd, {
      label: `Fly To (${lat.toFixed(4)}, ${lon.toFixed(4)}) @ ${formatAltitude(alt).full}`,
      targetKey: 'action:reposition',
    }).then((ack) => {
      // Drop the target only when the vehicle refused it. A timeout keeps it (over a lossy link the ACK can go
      // missing while the vehicle is on its way), and so does NOT_SENT here: the command left, and the link
      // dropped before the answer, which says nothing about where the vehicle is going. The mode and arming
      // checks clear it once the vehicle is heard again.
      const refused = ack.result > 0 && ack.result !== 5; // not ACCEPTED (0) or IN_PROGRESS (5)
      if (refused) setActiveFlyToTarget((t) => (t && t.lat === lat && t.lon === lon ? null : t));
    });
    setActiveFlyToTarget({ lat, lon, alt });
  };

  // Update mission waypoints rendering
  useEffect(() => {
    if (!mapInstanceRef.current || !missionPolylineRef.current) return;

    // Clear old mission markers
    missionMarkersRef.current.forEach((m) => m.remove());
    missionMarkersRef.current = [];
    missionRadiiRef.current.forEach((c) => c.remove());
    missionRadiiRef.current = [];

    // Filter valid waypoints
    const validWps = missionWaypoints.filter(
      (w) =>
        cmdUsesPosition(w.command) && (w.lat !== 0 || w.lon !== 0) && Math.abs(w.lat) <= 90 && Math.abs(w.lon) <= 180
    );
    // The line follows the path the vehicle flies (missionPath): navigation items only (an ROI gets a pin, not a
    // leg), spline legs curved for a vehicle that flies them, skipped for one that doesn't.
    const ordered = [...missionWaypoints].sort((a, b) => a.seq - b.seq);
    const pathItems: PathItem[] = ordered.map((w) => ({
      command: w.command,
      lat: w.lat,
      lon: w.lon,
      alt: w.alt,
      frame: w.frame ?? 3,
      param1: w.param1 ?? 0,
    }));
    const legs = missionPathLegs(pathItems, routeIndices(pathItems, vehicleSplines), vehicleSplines);
    // The leg from home (item 0) is drawn on its own, dashed.
    const homeLeg = legs[0]?.from === 0 ? legs[0] : null;
    missionPolylineRef.current.setLatLngs(joinLegs(homeLeg ? legs.slice(1) : legs));
    missionHomeLegRef.current?.setLatLngs(homeLeg ? homeLeg.latLngs : []);
    // While planning the vehicle's mission stays visible for comparison, dimmed and not clickable.
    missionPolylineRef.current.setStyle({ opacity: planning ? 0.35 : 1 });
    missionHomeLegRef.current?.setStyle({ opacity: planning ? 0.35 : 1 });

    // Waypoint radii, as in planning (the connected vehicle's rules, else the last one's). Not while planning: the
    // draft draws its own, and both would clutter the map.
    if (!planning) {
      const vehicle = planningVehicle();
      validWps.forEach((wp) => {
        if (wp.seq === 0) return;
        const c = radiusCircle(wp, wp.lat, wp.lon, vehicle, { pane: 'missionLinesPane', opacity: 0.85 });
        if (c) {
          c.addTo(mapInstanceRef.current!);
          missionRadiiRef.current.push(c);
        }
      });
    }

    // Add numbered waypoint markers - Mission Planner vibrant green sharply tapered pin icons
    validWps.forEach((wp) => {
      const isHome = wp.seq === 0;
      const pinColor = isHome ? '#15803d' : '#22c55e';
      const textColor = isHome ? '#14532d' : '#15803d';
      const label = isHome ? 'H' : wp.seq.toString();

      const pin = wpPinHtml({ label, fill: pinColor, text: textColor });
      const wpIcon = L.divIcon({
        className: 'wp-marker',
        html: pin.html,
        iconSize: [pin.w, pin.h],
        iconAnchor: [pin.w / 2, pin.h - 1],
        popupAnchor: [0, -(pin.h - 3)],
      });

      const m = L.marker([wp.lat, wp.lon], {
        icon: wpIcon,
        pane: 'missionMarkersPane',
        zIndexOffset: isHome ? 200 : 100,
        opacity: planning ? 0.35 : 1,
        interactive: !planning,
      });
      if (!planning) {
        m.bindPopup(
          `<b>${isHome ? 'Home Location (WP #0)' : `Waypoint #${wp.seq}`}</b><br/>Cmd: ${wp.command}<br/>Alt: ${popAlt(wp.alt)}<br/>Lat: ${wp.lat.toFixed(6)}<br/>Lon: ${wp.lon.toFixed(6)}`
        );
      }
      m.addTo(mapInstanceRef.current!);
      missionMarkersRef.current.push(m);
    });
  }, [missionWaypoints, planning, vehicleSplines, radiusKey, lastVehicle, unitSystem]);

  // Update geofence rendering - Mission Planner solid red lines with transparent/dimmed interiors
  useEffect(() => {
    if (!mapInstanceRef.current) return;

    // Clear existing fence layers
    fenceLayersRef.current.forEach((l) => l.remove());
    fenceLayersRef.current = [];

    const homeWp = missionWaypoints.find((w) => w.seq === 0);
    const position = useTelemetryStore.getState().position;
    const defaultCenterLat = homeWp?.lat || position.lat || 39.8283457;
    const defaultCenterLon = homeWp?.lon || position.lon || -98.5794797;

    // 1. Group polygon fences so consecutive polygon fences are rendered independently
    // and each contains only the number of vertices described by the fence file
    const polygons = groupFencePolygons(fencePoints);
    // While planning, the vehicle's fence stays visible for comparison with the draft: dimmed, and not clickable so
    // its popups don't catch clicks meant for the draft.
    const dim = planning ? { opacity: 0.35, interactive: false } : {};

    polygons.forEach((polyData, idx) => {
      const isInclusion = polyData.type === 'inclusion';
      const typeLabel = isInclusion ? 'Inclusion Boundary' : 'Exclusion Zone (Keep Out)';
      const countLabel = polygons.length > 1 ? ` #${idx + 1}` : '';

      // Inclusion fences: blue lines with NO shading
      // Exclusion fences: red lines with translucent shading
      const poly = L.polygon(polyData.points, {
        color: isInclusion ? '#0ea5e9' : '#ef4444',
        weight: 2.5,
        fill: !isInclusion,
        fillColor: isInclusion ? 'transparent' : '#ef4444',
        fillOpacity: isInclusion ? 0 : planning ? 0.06 : 0.15,
        pane: 'fencesPane',
        ...dim,
      })
        .bindPopup(
          `<b>Geofence ${typeLabel}${countLabel}</b><br/>${polyData.points.length} vertices${
            polyData.expectedCount ? ` (file spec: ${polyData.expectedCount})` : ''
          }<br/>Items #${polyData.seqs[0]} – #${polyData.seqs[polyData.seqs.length - 1]}`
        )
        .addTo(mapInstanceRef.current!);

      fenceLayersRef.current.push(poly);
    });

    // 2. Render circular fences and fence return points
    // Deduplicate by sequence to avoid stacked layers increasing apparent opacity
    const seenCircleSeqs = new Set<number>();

    fencePoints.forEach((fp) => {
      if (seenCircleSeqs.has(fp.seq)) return;
      seenCircleSeqs.add(fp.seq);

      const centerLat = fp.lat !== 0 ? fp.lat : defaultCenterLat;
      const centerLon = fp.lon !== 0 ? fp.lon : defaultCenterLon;

      const isCircle =
        fp.command === 5004 ||
        fp.command === 5005 ||
        (fp.command === 5003 && (fp.radius !== undefined || (fp.param1 !== undefined && fp.param1 > 0)));
      const isReturnPoint = fp.command === 5000 || (fp.command === 5003 && !isCircle);

      if (isCircle) {
        // Inclusion circles: command 5003, 5005, or fp.inclusion === true
        const isInc = fp.inclusion ?? (fp.command === 5003 || fp.command === 5005);
        const rad = fp.radius ?? (fp.param1 && fp.param1 > 0 ? fp.param1 : 100);

        // For small circles, scale stroke weight so it doesn't swallow the interior
        const strokeWeight = rad < 40 ? 1.5 : 2.5;

        const circle = L.circle([centerLat, centerLon], {
          radius: rad,
          color: isInc ? '#0ea5e9' : '#ef4444',
          weight: strokeWeight,
          fill: !isInc,
          fillColor: isInc ? 'transparent' : '#ef4444',
          fillOpacity: isInc ? 0 : planning ? 0.06 : 0.15,
          pane: 'fencesPane',
          ...dim,
        })
          .bindPopup(
            `<b>${isInc ? 'Inclusion' : 'Exclusion'} Circle Fence (#${fp.seq})</b><br/>Radius: ${popAlt(rad)}<br/>Center: ${centerLat.toFixed(6)}, ${centerLon.toFixed(6)}`
          )
          .addTo(mapInstanceRef.current!);
        fenceLayersRef.current.push(circle);
      } else if (isReturnPoint) {
        // Fence Return point - purple sharply tapered needle pin
        const retIcon = L.divIcon({
          className: 'fence-ret-marker',
          html: `
            <div style="filter: drop-shadow(0 3px 6px rgba(0,0,0,0.8)); width: 26px; height: 36px; display: flex; align-items: center; justify-content: center;">
              <svg width="26" height="36" viewBox="0 0 26 36" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M 13 35 L 4.2 14.5 A 9.5 9.5 0 1 1 21.8 14.5 Z" fill="#a855f7" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>
                <circle cx="13" cy="11.5" r="7.5" fill="#ffffff" />
                <text x="13" y="15" font-size="8.5" font-weight="900" font-family="ui-monospace, monospace, sans-serif" text-anchor="middle" fill="#7e22ce">FR</text>
              </svg>
            </div>
          `,
          iconSize: [26, 36],
          iconAnchor: [13, 35],
          popupAnchor: [0, -33],
        });
        const marker = L.marker([centerLat, centerLon], {
          icon: retIcon,
          pane: 'rallyMarkersPane',
          zIndexOffset: 80,
          ...(planning ? { opacity: 0.35, interactive: false } : {}),
        })
          .bindPopup(`<b>Fence Return Point</b><br/>Lat: ${centerLat.toFixed(6)}<br/>Lon: ${centerLon.toFixed(6)}`)
          .addTo(mapInstanceRef.current!);
        fenceLayersRef.current.push(marker);
      }
    });
  }, [fencePoints, missionWaypoints, planning, unitSystem]);

  // Update rally points rendering
  useEffect(() => {
    if (!mapInstanceRef.current) return;

    // Clear existing rally markers
    rallyMarkersRef.current.forEach((m) => m.remove());
    rallyMarkersRef.current = [];

    rallyPoints.forEach((rp) => {
      if (rp.lat === 0 && rp.lon === 0) return;

      const rallyIcon = L.divIcon({
        className: 'rally-marker',
        html: `
          <div style="filter: drop-shadow(0 3px 6px rgba(0,0,0,0.8)); width: 26px; height: 36px; display: flex; align-items: center; justify-content: center;">
            <svg width="26" height="36" viewBox="0 0 26 36" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M 13 35 L 4.2 14.5 A 9.5 9.5 0 1 1 21.8 14.5 Z" fill="#9a337d" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>
              <circle cx="13" cy="11.5" r="7.5" fill="#ffffff" />
              <text x="13" y="15" font-size="8.5" font-weight="900" font-family="ui-monospace, monospace, sans-serif" text-anchor="middle" fill="#9a337d">R${rp.seq + 1}</text>
            </svg>
          </div>
        `,
        iconSize: [26, 36],
        iconAnchor: [13, 35],
        popupAnchor: [0, -33],
      });

      // While planning the vehicle's rally points stay visible for comparison, dimmed and not clickable.
      const m = L.marker([rp.lat, rp.lon], {
        icon: rallyIcon,
        pane: 'rallyMarkersPane',
        zIndexOffset: 90,
        opacity: planning ? 0.35 : 1,
        interactive: !planning,
      });
      if (!planning) {
        m.bindPopup(
          `<b>Rally Point R${rp.seq + 1}</b><br/>Alt: ${popAlt(rp.alt)}<br/>Lat: ${rp.lat.toFixed(6)}<br/>Lon: ${rp.lon.toFixed(6)}`
        );
      }
      m.addTo(mapInstanceRef.current!);
      rallyMarkersRef.current.push(m);
    });
  }, [rallyPoints, planning, unitSystem]);

  // Update RTK base station marker rendering - blue needle pin with bold "B"
  useEffect(() => {
    if (!mapInstanceRef.current) return;

    if (baseMarkerRef.current) {
      baseMarkerRef.current.remove();
      baseMarkerRef.current = null;
    }

    if (!baseStationPosition || (baseStationPosition.lat === 0 && baseStationPosition.lon === 0)) {
      return;
    }

    const baseIcon = L.divIcon({
      className: 'base-station-marker',
      html: `
        <div style="filter: drop-shadow(0 3px 6px rgba(0,0,0,0.85)); width: 26px; height: 36px; display: flex; align-items: center; justify-content: center;">
          <svg width="26" height="36" viewBox="0 0 26 36" fill="none" xmlns="http://www.w3.org/2000/svg">
            <!-- Sharply Tapered Needle Pin Shape pointing directly downward at bottom tip -->
            <path d="M 13 35 L 4.2 14.5 A 9.5 9.5 0 1 1 21.8 14.5 Z" fill="#2563eb" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>
            <!-- High-contrast White Inner Badge -->
            <circle cx="13" cy="11.5" r="7.5" fill="#ffffff" />
            <!-- Base Station Label 'B' -->
            <text x="13" y="15" font-size="10.5" font-weight="900" font-family="ui-monospace, monospace, sans-serif" text-anchor="middle" fill="#1d4ed8">B</text>
          </svg>
        </div>
      `,
      iconSize: [26, 36],
      iconAnchor: [13, 35],
      popupAnchor: [0, -33],
    });

    const marker = L.marker([baseStationPosition.lat, baseStationPosition.lon], {
      icon: baseIcon,
      pane: 'missionMarkersPane',
      zIndexOffset: 150,
    })
      .bindPopup(
        `<b>RTK Base Station (ARP)</b><br/>Lat: ${baseStationPosition.lat.toFixed(6)}<br/>Lon: ${baseStationPosition.lon.toFixed(
          6
        )}${baseStationPosition.alt !== undefined ? `<br/>Alt: ${popAlt(baseStationPosition.alt)} MSL` : ''}`
      )
      .addTo(mapInstanceRef.current);

    baseMarkerRef.current = marker;

    return () => {
      if (baseMarkerRef.current) {
        baseMarkerRef.current.remove();
        baseMarkerRef.current = null;
      }
    };
  }, [baseStationPosition, unitSystem]);

  const cardRef = useRef<HTMLDivElement | null>(null);
  // The room from the card's top (on the page, not the scrolled view) to the window's bottom, less a margin: kept
  // current as the window, or what's above the map (banners, the action bar), changes size.
  const [fitBelow, setFitBelow] = useState<number | null>(null);
  useEffect(() => {
    if (!isFullWidth || maximized) return;
    const measure = () => {
      const el = cardRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      // Less the dashboard's bottom padding (20 px) and a little air.
      const room = Math.max(440, Math.floor(window.innerHeight - top - 24));
      setFitBelow((prev) => (prev === room ? prev : room));
    };
    measure();
    window.addEventListener('resize', measure);
    // What's above the map changing height moves it: watch the page's content (the map's own height doesn't
    // change where it starts, so this settles).
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    return () => {
      window.removeEventListener('resize', measure);
      ro.disconnect();
    };
  }, [isFullWidth, maximized]);

  // A full-width map keeps its shape, but no taller than the window below where it starts (fitBelow): on a wide
  // screen its shape would otherwise make it taller than the window.
  const aspectClass = isFullWidth
    ? aspectRatio === '1:1'
      ? 'aspect-square min-h-[440px]'
      : aspectRatio === '4:3'
        ? 'aspect-[16/9] md:aspect-[4/3] min-h-[440px]'
        : 'aspect-[16/9] min-h-[440px]'
    : inPane
      ? 'h-full min-h-0'
      : 'h-full min-h-[350px] lg:min-h-[480px]';

  return (
    <Card
      // isolate: Leaflet's panes and the map's own overlays (z-index 400-1000, to sit above those panes) stack inside
      // the card, not against the page: without it they showed over a dialog's backdrop (z-50).
      className={`isolate flex w-full flex-col overflow-hidden border-zinc-800 bg-zinc-950/90 shadow-lg ${
        // Maximized: fills the window below the navbar, under it (z-40) so its menus open over the map, and above
        // the dashboard. Dialogs (z-50) stay on top.
        maximized ? 'fixed inset-x-0 bottom-0 z-[39] rounded-none' : aspectClass
      }`}
      ref={cardRef}
      style={maximized ? { top: navBottom } : isFullWidth && fitBelow ? { maxHeight: fitBelow } : undefined}
    >
      <CardHeader className="border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5 sm:px-3.5">
        <div ref={headerRef} className="flex min-w-0 items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
            <CardTitle className="flex shrink-0 items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-zinc-300">
              <MapIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              Map
            </CardTitle>
            {missionStatus.isFetching && (
              <Badge
                variant={missionStatus.method === 'ftp' ? 'info' : 'secondary'}
                className="flex shrink-0 items-center gap-1 px-1.5 py-0.5 font-mono text-[9px]"
              >
                <RefreshCw className="h-2.5 w-2.5 animate-spin" />
                {missionStatus.method === 'ftp' ? 'MAVFTP' : 'STREAM'}
              </Badge>
            )}
            {planning && (
              <Badge
                variant="warning"
                className="shrink-0 gap-1 px-1.5 py-0.5 text-[10px] font-bold tracking-wider"
                title={planDirty ? 'Planning: unsaved changes' : 'Planning'}
              >
                PLANNING
                {/* The badge's own text color: visible on its dark (night) and light amber (daylight) background. */}
                {planDirty && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
              </Badge>
            )}
            {!hideBadges && !planning && (
              <div className="flex min-w-0 items-center gap-1.5">
                {userWpCount > 0 && (
                  <Badge variant="warning" className="shrink-0 px-1.5 py-0.5 font-mono text-[10px]">
                    {userWpCount} {userWpCount === 1 ? 'WP' : 'WPs'}
                  </Badge>
                )}
                {fencePoints.length > 0 && (
                  <Badge variant="destructive" className="shrink-0 gap-1 px-1.5 py-0.5 font-mono text-[10px]">
                    <Shield className="inline h-2.5 w-2.5" /> {fencePoints.length} Fence
                  </Badge>
                )}
                {rallyPoints.length > 0 && (
                  <Badge
                    variant="secondary"
                    className="shrink-0 gap-1 border-[#9a337d]/40 bg-[#9a337d]/15 px-1.5 py-0.5 font-mono text-[10px] text-[#f0abfc]"
                  >
                    <Flag className="inline h-2.5 w-2.5 text-[#f0abfc]" /> {rallyPoints.length} Rally
                  </Badge>
                )}
              </div>
            )}
          </div>

          <div ref={rightControlsRef} className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
            <Button
              variant={flyToMode ? 'default' : 'outline'}
              size="sm"
              disabled={!canCommand || planning}
              onClick={() => setFlyToMode((v) => !v)}
              aria-pressed={flyToMode}
              aria-label="Fly to a point"
              className={`h-7 gap-1 px-1.5 text-[11px] font-bold ${flyToMode ? 'bg-sky-500 text-white ring-2 ring-sky-300' : 'text-zinc-300 hover:text-white disabled:opacity-40'}`}
              title={
                planning
                  ? 'Fly To is off while planning'
                  : replaying
                    ? 'Not while replaying a log: nothing is sent to a vehicle'
                    : connected
                      ? flyToMode
                        ? 'Pick a point on the map (Esc to cancel)'
                        : 'Fly to a point: click here, then the map. Right-click or long-press the map works too.'
                      : 'Connect to a vehicle to use Fly To'
              }
            >
              {/* A pin, not the navigation arrow: that arrow reads as "center on my position" (Google Maps). */}
              <MapPinned className={`h-3.5 w-3.5 ${flyToMode ? '' : 'text-sky-300'}`} />
              <span className="hidden sm:inline">Fly to</span>
            </Button>
            <AltitudeAction
              target={activeFlyToTarget ? { lat: activeFlyToTarget.lat, lon: activeFlyToTarget.lon } : null}
              disabled={!canCommand || planning}
            />

            <Button
              variant={followVehicle ? 'default' : 'outline'}
              size="sm"
              onClick={() => {
                setFollowVehicle(true);
                followVehicleRef.current = true;
                const lastFix = fixesRef.current[fixesRef.current.length - 1];
                const position = useTelemetryStore.getState().position;
                const target =
                  displayPosRef.current ??
                  (lastFix ? { lat: lastFix.lat, lon: lastFix.lon } : { lat: position.lat, lon: position.lon });
                if (mapInstanceRef.current && (target.lat !== 0 || target.lon !== 0)) {
                  isFlyingToRef.current = true;
                  mapInstanceRef.current.panTo([target.lat, target.lon], {
                    animate: true,
                    duration: 0.4,
                  });
                  const safetyTimer = setTimeout(() => {
                    isFlyingToRef.current = false;
                  }, 800);
                  mapInstanceRef.current.once('moveend', () => {
                    clearTimeout(safetyTimer);
                    isFlyingToRef.current = false;
                  });
                }
              }}
              className={`h-7 w-7 p-0 text-xs font-bold ${followVehicle ? 'bg-sky-500 text-white' : 'text-zinc-400'}`}
              title={followVehicle ? 'Centered on vehicle (click to re-center)' : 'Click to center and follow vehicle'}
            >
              <Crosshair className="h-3.5 w-3.5" />
            </Button>

            <MapViewMenu
              layer={mapLayer}
              onLayer={setMapLayer}
              aspect={isFullWidth ? aspectRatio : undefined}
              onAspect={isFullWidth ? handleAspectChange : undefined}
              onFit={handleFitBounds}
              onClearTrace={clearTrace}
              onOffline={() => setOfflineOpen(true)}
            />

            <MissionMenu
              connected={canCommand}
              isFetching={missionStatus.isFetching}
              isUploading={Boolean(missionStatus.isUploading)}
              onFetch={handleFetchMission}
              onCancelFetch={() => missionManager.cancelFetch()}
              onOpenFile={planning ? loadFileIntoDraft : loadMissionFile}
              planning={planning}
              onTogglePlanning={
                planning
                  ? async () => {
                      if (
                        !planDirty ||
                        (await askConfirm({
                          title: 'Discard the drafts?',
                          message: ['The mission, fence and rally drafts have unsaved changes.'],
                          confirmLabel: 'Discard',
                          danger: true,
                        }))
                      )
                        stopPlanning();
                    }
                  : startPlanning
              }
            />
          </div>
        </div>
      </CardHeader>

      {/* Progress / Status banner */}
      {(missionStatus.message || uploadError) && (
        <div className="flex min-w-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/90 px-3 py-1 font-mono text-[11px] sm:px-4">
          <span
            className={`min-w-0 truncate ${
              uploadError
                ? 'font-medium text-red-400'
                : missionStatus.isFetching || missionStatus.isUploading
                  ? 'animate-pulse font-medium text-amber-400'
                  : 'text-emerald-400'
            }`}
            title={uploadError || missionStatus.message}
          >
            {uploadError || missionStatus.message}
          </span>
          {!uploadError &&
            (missionStatus.isFetching || missionStatus.isUploading) &&
            missionStatus.method === 'ftp' && (
              <span className="ml-2 shrink-0 text-[10px] font-bold text-sky-400">MAVFTP</span>
            )}
          {!uploadError &&
            (missionStatus.isFetching || missionStatus.isUploading) &&
            missionStatus.method === 'legacy' && (
              <span className="ml-2 shrink-0 text-[10px] font-bold text-purple-400">ITEM-BY-ITEM</span>
            )}
        </div>
      )}

      <CardContent
        ref={mapAreaRef}
        className={`relative flex-1 p-0 ${inPane ? 'min-h-0' : 'min-h-[300px]'} h-full overflow-hidden`}
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingOver(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setIsDraggingOver(false);
        }}
        onDrop={handleFileDrop}
      >
        <div ref={mapContainerRef} className={`h-full w-full ${inPane ? 'min-h-0' : 'min-h-[300px]'} z-0`} />

        {/* Drag and Drop Upload Overlay */}
        {isDraggingOver && (
          <div className="animate-in fade-in pointer-events-none absolute inset-0 z-[500] flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-sky-400 bg-zinc-950/85 p-6 text-center backdrop-blur-sm duration-150">
            <div className="mb-3 animate-bounce rounded-full border border-sky-500/30 bg-sky-500/10 p-4 text-sky-400">
              <Upload className="h-8 w-8" />
            </div>
            <div className="mb-1 text-base font-bold text-white">
              {planning ? 'Drop a Mission File into the Draft' : 'Drop Mission, Geofence, or Rally Point File'}
            </div>
            <div className="max-w-sm text-xs text-zinc-400">
              Supports <span className="font-mono text-sky-300">.waypoints</span>,{' '}
              <span className="font-mono text-sky-300">.fence</span>,{' '}
              <span className="font-mono text-sky-300">.rally</span>,{' '}
              <span className="font-mono text-sky-300">.plan</span>, or binary{' '}
              <span className="font-mono text-sky-300">.dat</span>.{' '}
              {planning
                ? 'Its mission, rally points and fence replace the drafts (undo brings them back). Nothing is sent to the vehicle.'
                : 'Automatically uploads via high-speed MAVFTP with item-by-item fallback.'}
            </div>
          </div>
        )}

        {/* Top-left column: the GPS readout (decoupled from the bottom Leaflet attribution), and while planning the map
            tools, hint and notices stacked below it, so neither covers the other. Kept clear of the side panel. */}
        {/* With the bottom sheet, the column sits under the sheet (z-450) so the editor always wins if they meet,
            and the readout keeps to one line so the column stays short: clipped at the column's width, lat/lon/alt
            first, so only the home vector at the end gives way on the narrowest maps. */}
        <div
          className={`pointer-events-none absolute left-2 top-2 flex flex-col items-start gap-1.5 ${
            planning && planLayout === 'sheet' ? 'z-[440]' : 'z-[460]'
          }`}
          // Stops short of the side panel and of the layer switch at the top right.
          style={{
            maxWidth: planning
              ? `calc(100% - ${(planLayout === 'side' ? 288 : 16) + PLAN_LAYER_SWITCH_WIDTH + 8}px)`
              : 'calc(100% - 1rem)',
          }}
        >
          <div
            className={`pointer-events-none flex items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-950/90 px-2.5 py-1 font-mono text-[11px] text-zinc-300 shadow-md sm:text-xs ${
              planning && planLayout === 'sheet'
                ? 'max-w-full flex-nowrap overflow-hidden whitespace-nowrap'
                : 'flex-wrap'
            }`}
          >
            <PositionReadout show={hasValidPosition} />
          </div>
          {/* The vehicle's fence: on, off or breached, and the switch. */}
          <div className="flex items-center gap-1.5">
            <FenceChip />
            {/* Only while a gimbal is enabled. */}
            <GimbalChip />
            {/* Only once the vehicle reports terrain. */}
            <TerrainChip />
            <KeepingChip />
            <OfflineMapsPanel
              isOpen={offlineOpen}
              onClose={() => setOfflineOpen(false)}
              getView={() => {
                const m = mapInstanceRef.current;
                if (!m) return null;
                const b = m.getBounds();
                return {
                  bounds: { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() },
                  zoom: m.getZoom(),
                };
              }}
              layer={mapLayer}
              layerName={
                mapLayer === 'street'
                  ? 'street map'
                  : mapLayer === 'custom'
                    ? (useOfflineMapStore.getState().customSource?.name ?? 'custom')
                    : mapLayer.startsWith('import:')
                      ? 'imported'
                      : 'satellite'
              }
              onShowLayer={setMapLayer}
              onFitBounds={(b) => {
                setFollowVehicle(false);
                followVehicleRef.current = false;
                mapInstanceRef.current?.fitBounds(L.latLngBounds([b.south, b.west], [b.north, b.east]));
              }}
            />
          </div>
          {/* The worst ADS-B traffic threat, if any. */}
          <TrafficBanner onFocus={(lat, lon) => mapInstanceRef.current?.panTo([lat, lon], { animate: true })} />
          {planning && (
            <div className="pointer-events-auto flex flex-col items-start gap-1.5">
              <div
                className="flex items-center rounded-lg border border-zinc-700 bg-zinc-950/90 p-0.5 shadow-md"
                role="group"
                aria-label="Map tool"
              >
                {(
                  [
                    {
                      tool: 'select',
                      label: 'Select',
                      icon: <MousePointer2 className="h-3.5 w-3.5" />,
                      title: 'Select and drag waypoints',
                    },
                    {
                      tool: 'add',
                      label: 'Place',
                      icon: <MapPinPlus className="h-3.5 w-3.5" />,
                      title: 'Click the map to place waypoints, rally points or fence shapes (Esc to stop)',
                    },
                  ] as const
                ).map((b) => (
                  <button
                    key={b.tool}
                    type="button"
                    aria-pressed={planTool === b.tool}
                    title={b.title}
                    onClick={() => useMissionPlanStore.getState().setTool(b.tool)}
                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-bold ${
                      planTool === b.tool
                        ? b.tool === 'add'
                          ? 'bg-amber-500 text-zinc-950'
                          : 'bg-zinc-700 text-white'
                        : 'text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    {b.icon}
                    {b.label}
                  </button>
                ))}
              </div>
              {profileMode(getVehicleCategory(heartbeat.type)) !== null && terrainOn && (
                <ProfileToggle
                  disabledReason={planLayout === 'sheet' ? 'The profile needs a wider map (maximize it)' : undefined}
                />
              )}
              {planTool === 'add' && (
                <div className="rounded-lg border border-amber-500/40 bg-zinc-950/90 px-2.5 py-1 text-[11px] text-amber-200 shadow-md">
                  {planLayer === 'fence' ? (
                    <FencePlaceHint />
                  ) : (
                    <>
                      {planLayer === 'rally'
                        ? `Click the map to place rally points${planRallySelected !== null ? ` after R${planRallySelected + 1}` : ''}`
                        : `Click the map to place waypoints after ${planSelected !== null && planSelected >= 1 ? `#${planSelected}` : 'the last item'}`}
                      <span className="text-zinc-500"> · Esc to stop</span>
                    </>
                  )}
                </div>
              )}
              {planNotice && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-zinc-950/90 px-2.5 py-1 text-[11px] text-amber-200 shadow-md">
                  <span className="min-w-0">{planNotice}</span>
                  <button
                    type="button"
                    className="text-zinc-500 hover:text-zinc-200"
                    onClick={() => setPlanNotice(null)}
                    aria-label="Dismiss"
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Fly-To prompt (mission progress moved to the footer below the map) */}
        {canCommand && (flyToMode || locating || locateError) && !pendingFlyTo && (
          <div className="absolute bottom-2 left-2 right-2 z-[400] flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/90 px-2.5 py-1 font-mono text-[11px] shadow-md sm:right-auto">
            {locateError ? (
              <span className="text-amber-400">{locateError}</span>
            ) : locating ? (
              <span className="animate-pulse text-sky-300">Finding your location…</span>
            ) : (
              <>
                <span>
                  <span className="font-bold text-sky-300">Pick a point to fly to</span>
                  <span className="text-zinc-500"> · Esc to cancel</span>
                </span>
                {canLocate && (
                  <button
                    type="button"
                    onClick={handleFlyToMe}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-500/40 bg-blue-500/10 px-1.5 py-0.5 font-sans font-bold text-blue-300 hover:bg-blue-500/20"
                    title="Send the vehicle to where this device is (the browser asks for your location)"
                  >
                    <LocateFixed className="h-3 w-3" /> Fly to me
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {pendingFlyTo && flyToAnchor && (
          <FlyToPopover
            lat={pendingFlyTo.lat}
            lon={pendingFlyTo.lon}
            anchor={flyToAnchor}
            bounds={flyToAnchor}
            altInput={flyToAltInput}
            onAltInput={setFlyToAltInput}
            modeName={heartbeat.modeName}
            armed={heartbeat.isArmed}
            accuracyM={pendingFlyTo.accuracyM}
            onSend={handleConfirmFlyTo}
            onCancel={cancelFlyTo}
            extra={
              <>
                {pendingFlyTo.accuracyM === undefined && (
                  <PointCameraButton lat={pendingFlyTo.lat} lon={pendingFlyTo.lon} onDone={cancelFlyTo} />
                )}
                <PointGuidedActions
                  lat={pendingFlyTo.lat}
                  lon={pendingFlyTo.lon}
                  altRelM={Math.max(2, flyLen.toSi(Number(flyToAltInput)) || 20)}
                  onDone={cancelFlyTo}
                />
              </>
            }
          />
        )}

        {/* Which draft the map and panel edit: the map's top right, opposite the GPS readout; left of the side
            panel when it is docked. */}
        {planning && (
          <PlanLayerSwitch
            className="absolute z-[460]"
            // With the sheet, the tile attribution moves to the top right (index.css): sit just below it.
            style={{ right: planLayout === 'side' ? 280 : 8, top: planLayout === 'sheet' ? 28 : 8 }}
          />
        )}
        {planning && planMenu && (
          <PlanContextMenu
            target={planMenu}
            area={{ width: mapAreaWidth, height: mapAreaRef.current?.clientHeight ?? 0 }}
            onClose={closePlanMenu}
          />
        )}
        {planning &&
          showProfile &&
          planLayout === 'side' &&
          planLayer === 'mission' &&
          terrainOn &&
          profileMode(getVehicleCategory(heartbeat.type)) !== null && (
            // Along the bottom, left of the side panel (264 px wide, 8 px in).
            <MissionProfileStrip
              style={{ left: 8, right: 280, bottom: 8 }}
              onShowPoint={(lat, lon) => {
                setFollowVehicle(false);
                followVehicleRef.current = false;
                mapInstanceRef.current?.panTo([lat, lon], { animate: true });
              }}
            />
          )}
        {planning && (
          <MissionPlanPanel
            layout={planLayout}
            maximized={maximized}
            onToggleMaximize={() => setMaximizedByUser(!maximized)}
            getMapCenter={getMapCenter}
            onFocusItem={focusDraftItem}
            onOpenFile={loadFileIntoDraft}
            onResetToVehicle={() => {
              useMissionPlanStore.getState().resetToVehicle(vehicleDraft());
              setPlanNotice(null);
            }}
            onExit={stopPlanning}
            onRequestUpload={() => setDraftUploadVehicle(vehicleDraft())}
            onKeepDraft={() => useMissionPlanStore.getState().rebase(vehicleDraft())}
            connected={canCommand}
            transferBusy={missionStatus.isFetching || Boolean(missionStatus.isUploading)}
            onFocusRallyPoint={focusRallyPoint}
            onRallyResetToVehicle={() => {
              useMissionPlanStore.getState().rallyResetToVehicle(vehicleRallyDraft());
              setPlanNotice(null);
            }}
            onRallyKeepDraft={() => useMissionPlanStore.getState().rallyRebase(vehicleRallyDraft())}
            onRequestRallyUpload={() => setRallyUploadVehicle(vehicleRallyDraft())}
            onFocusFenceShape={focusFenceShape}
            onFenceResetToVehicle={() => {
              useMissionPlanStore.getState().fenceResetToVehicle(vehicleFenceDraft());
              setPlanNotice(null);
            }}
            onFenceKeepDraft={() => useMissionPlanStore.getState().fenceRebase(vehicleFenceDraft())}
            onRequestFenceUpload={() => setFenceUploadVehicle(vehicleFenceDraft())}
          />
        )}
      </CardContent>

      <MapMissionFooter isFetching={missionStatus.isFetching} onFetch={handleFetchMission} />

      {planning && rallyUploadVehicle && (
        <RallyUploadModal
          vehicle={rallyUploadVehicle}
          vehicleType={heartbeat.type}
          armed={heartbeat.isArmed}
          modeName={heartbeat.modeName}
          onConfirm={uploadRally}
          onCancel={() => setRallyUploadVehicle(null)}
        />
      )}
      {planning && fenceUploadVehicle && (
        <FenceUploadModal
          vehicle={fenceUploadVehicle}
          vehicleType={heartbeat.type}
          armed={heartbeat.isArmed}
          modeName={heartbeat.modeName}
          onConfirm={uploadFence}
          onCancel={() => setFenceUploadVehicle(null)}
        />
      )}
      {planning && draftUploadVehicle && (
        <DraftUploadModal
          vehicle={draftUploadVehicle}
          vehicleType={heartbeat.type}
          armed={heartbeat.isArmed}
          modeName={heartbeat.modeName}
          onConfirm={uploadDraft}
          onCancel={() => setDraftUploadVehicle(null)}
        />
      )}

      {/* Confirmation Modal with Armed/Auto Warning and Summary */}
      {pendingUpload && (
        <Modal
          isOpen={true}
          onClose={handleCancelUpload}
          title={`Confirm Upload: ${pendingUpload.filename}`}
          description="Review flight plan items and vehicle status before replacing vehicle memory."
        >
          <div className="space-y-4">
            {/* Explicit Armed / AUTO Flight Warning */}
            {(heartbeat.isArmed || heartbeat.modeName === 'AUTO') && (
              <div className="flex items-start gap-2.5 rounded-lg border border-red-500/70 bg-red-950/80 p-3 text-xs text-red-200 shadow-md">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
                <div>
                  <b className="mb-1 block font-bold text-red-300">
                    ACTIVE FLIGHT WARNING: VEHICLE IS {heartbeat.isArmed ? 'ARMED' : ''}
                    {heartbeat.isArmed && heartbeat.modeName === 'AUTO' ? ' AND IN ' : ''}
                    {heartbeat.modeName === 'AUTO' ? 'AUTO MODE' : ''}!
                  </b>
                  Uploading will immediately overwrite the active flight plan or geofence in mid-air. Ensure you intend
                  to replace the active mission now.
                </div>
              </div>
            )}

            <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 text-xs">
              <div className="flex items-center justify-between text-zinc-300">
                <span className="text-zinc-400">File Type:</span>
                <Badge variant="outline" className="border-sky-500/30 font-mono uppercase text-sky-400">
                  {pendingUpload.parsed.type}
                </Badge>
              </div>

              {pendingUpload.parsed.sections && pendingUpload.parsed.sections.length > 1 ? (
                <div className="space-y-1.5 border-t border-zinc-800/60 pt-1">
                  <span className="block font-medium text-zinc-400">Plan Sections:</span>
                  {pendingUpload.parsed.sections.map((s, idx) => (
                    <div key={idx} className="flex items-center justify-between pl-2 text-zinc-300">
                      <span className="capitalize">{s.type}:</span>
                      <span className="font-mono text-zinc-400">{s.items.length} items</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between text-zinc-300">
                  <span className="text-zinc-400">Total Items:</span>
                  <span className="font-mono font-bold text-zinc-100">{pendingUpload.parsed.items.length}</span>
                </div>
              )}

              <p className="pt-1 text-[11px] text-zinc-500">
                Preview route and boundaries are highlighted with dashed lines on the map.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-zinc-800 pt-2">
              <Button variant="outline" size="sm" onClick={handleCancelUpload}>
                Cancel
              </Button>
              <Button
                variant={heartbeat.isArmed ? 'destructive' : 'default'}
                size="sm"
                className="font-bold"
                onClick={handleConfirmUpload}
              >
                Confirm & Upload
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
};
