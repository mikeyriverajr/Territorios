import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  ArrowLeft,
  Car,
  Check,
  CheckCircle2,
  Clock,
  Crosshair,
  Edit3,
  ExternalLink,
  Home,
  Layers,
  MapPin,
  Maximize2,
  Minimize2,
  MoreVertical,
  Move,
  Navigation,
  Plus,
  Radio,
  RotateCcw,
  Route,
  Share2,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  Block,
  BlockStatus,
  ConductorLiveLocation,
  HousePoint,
  HousePointCategory,
  HousePointStatus,
  LatLngTuple,
  ScheduleSlot,
  Territory,
} from '../types/territory';
import { getDistanceMeters, getPolygonCentroid } from '../services/kmlImporter';
import { compareBlockCodes } from '../services/mapGeometry';
import {
  findBlockForCoordinates,
  getSlotConductorLabel,
  getTerritoryAssignees,
} from '../services/storageAndSync';
import {
  buildPublisherLinkWhatsAppMessage,
  buildPublisherTerritoryWhatsAppMessage,
  copyTextToClipboard,
  formatDistanceLabel,
  getGoogleMapsMultiStopRouteUrl,
  getGoogleMapsNavigationUrl,
  getPublisherGroupLink,
  getPublisherTerritoryLink,
  openWhatsAppShare,
} from '../services/notificationHelper';
import { useLiveGps } from '../hooks/useLiveGps';
import { useConductorLocationBroadcast } from '../hooks/useConductorLocationBroadcast';
import { useActiveConductorLocations } from '../hooks/useActiveConductorLocations';
import { getLocationFreshness } from '../services/liveLocationService';
import {
  ConductorMarkerEntry,
  GpsLayerHandle,
  removeConductorLocationsFromMap,
  removeGpsMarkerFromMap,
  syncConductorLocationsOnMap,
  syncGpsMarkerOnMap,
} from '../services/gpsMarker';
import { OfflineDownloadButton } from './OfflineDownloadButton';
import { SyncStatusPill } from './SyncStatusPill';

interface FieldMapViewProps {
  territories: Territory[];
  blocks: Block[];
  housePoints: HousePoint[];
  activeTerritoryId: string;
  activeSlot: ScheduleSlot | null;
  currentConductor?: { id: string; name: string } | null;
  canSwitchAllTerritories?: boolean;
  allowedTerritoryIds?: string[];
  onSelectTerritory: (territoryId: string) => void;
  onBack: () => void;
  onAddHousePoint: (point: {
    territoryId: string;
    blockId?: string;
    blockCode?: string;
    lat: number;
    lng: number;
    category: HousePointCategory;
    initialStatus?: HousePointStatus;
    label: string;
    notes?: string;
  }) => void;
  onUpdateHouseStatus: (
    pointId: string,
    newStatus: HousePointStatus,
    note?: string
  ) => void;
  onEditHousePoint?: (
    pointId: string,
    updates: {
      label?: string;
      notes?: string;
      category?: HousePointCategory;
      lat?: number;
      lng?: number;
      blockId?: string;
      blockCode?: string;
    }
  ) => void;
  onDeleteHousePoint: (pointId: string) => void;
  onUpdateBlockStatus: (
    blockId: string,
    status: BlockStatus,
    conductorName?: string
  ) => void;
  onCompleteWholeTerritory: (
    territoryId: string,
    conductorName?: string
  ) => void;
  onResetTerritory: (territoryId: string, conductorName?: string) => void;
  onCompleteAndReturnTerritory?: (
    territoryId: string,
    conductorName?: string
  ) => void;
  pendingOfflineActions?: number;
  onForceSync?: () => Promise<void> | void;
}

function escapeHtmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const QUICK_DESCRIPTIONS = [
  'Casa sin número',
  'Reja negra',
  'Portón blanco',
  'Casa de esquina',
  'Puerta de madera',
  '2do piso / Escalera',
  'Pasillo al fondo',
  'Ladrillo a la vista',
];

export const FieldMapView: React.FC<FieldMapViewProps> = ({
  territories,
  blocks,
  housePoints,
  activeTerritoryId,
  activeSlot,
  currentConductor = null,
  canSwitchAllTerritories = false,
  allowedTerritoryIds,
  onSelectTerritory,
  onBack,
  onAddHousePoint,
  onUpdateHouseStatus,
  onEditHousePoint,
  onDeleteHousePoint,
  onUpdateBlockStatus,
  onCompleteWholeTerritory,
  onResetTerritory,
  onCompleteAndReturnTerritory,
  pendingOfflineActions = 0,
  onForceSync,
}) => {
  const selectableTerritories = useMemo(() => {
    if (canSwitchAllTerritories) return territories;
    if (allowedTerritoryIds && allowedTerritoryIds.length > 0) {
      const assigned = territories.filter((t) =>
        allowedTerritoryIds.includes(t.id)
      );
      if (assigned.length > 0) return assigned;
    }
    if (activeSlot) {
      const assigned = territories.filter((t) =>
        activeSlot.territoryIds.includes(t.id)
      );
      if (assigned.length > 0) return assigned;
    }
    const single = territories.find((t) => t.id === activeTerritoryId);
    return single ? [single] : territories;
  }, [
    territories,
    activeSlot,
    canSwitchAllTerritories,
    allowedTerritoryIds,
    activeTerritoryId,
  ]);

  const selectableTerritoryIdSet = useMemo(
    () => new Set(selectableTerritories.map((t) => t.id)),
    [selectableTerritories]
  );

  const activeTerritory = useMemo(
    () =>
      selectableTerritories.find((t) => t.id === activeTerritoryId) ||
      selectableTerritories[0] ||
      territories[0],
    [selectableTerritories, territories, activeTerritoryId]
  );

  const territoryBlocks = useMemo(
    () =>
      blocks
        .filter((b) => b.territoryId === activeTerritory?.id)
        .sort((a, b) => compareBlockCodes(a.code, b.code)),
    [blocks, activeTerritory]
  );

  const territoryPoints = useMemo(
    () => housePoints.filter((p) => p.territoryId === activeTerritory?.id),
    [housePoints, activeTerritory]
  );

  const isRuralTerritory = activeTerritory?.type === 'rural';

  const ruralHouses = useMemo(() => {
    if (!activeTerritory) return [];
    if (activeTerritory.type === 'rural') {
      return territoryPoints.filter((p) => p.category !== 'no_visitar');
    }
    if (activeTerritory.type === 'mixto') {
      return territoryPoints.filter((p) => p.category === 'casa_rural');
    }
    return [];
  }, [territoryPoints, activeTerritory]);

  const showRuralSection =
    isRuralTerritory ||
    (activeTerritory?.type === 'mixto' && ruralHouses.length > 0);

  const pendingRuralHouses = useMemo(
    () => ruralHouses.filter((p) => p.status !== 'atendido'),
    [ruralHouses]
  );

  const visitedRuralHouses = useMemo(
    () => ruralHouses.filter((p) => p.status === 'atendido'),
    [ruralHouses]
  );

  const pendingNotAtHome = useMemo(
    () =>
      territoryPoints.filter(
        (p) =>
          p.status === 'no_en_casa' &&
          p.category !== 'casa_rural' &&
          activeTerritory?.type !== 'rural'
      ),
    [territoryPoints, activeTerritory]
  );

  const doNotCallList = useMemo(
    () => territoryPoints.filter((p) => p.category === 'no_visitar'),
    [territoryPoints]
  );

  const [mapStyle, setMapStyle] = useState<'calles' | 'satelite'>('satelite');
  const [isMapFullscreen, setIsMapFullscreen] = useState<boolean>(false);
  const [mapBearing, setMapBearing] = useState<number>(0);
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState<boolean>(false);
  const [showInitialBriefing, setShowInitialBriefing] = useState<boolean>(true);
  const [showReturnConfirmModal, setShowReturnConfirmModal] =
    useState<boolean>(false);
  const [isChangingBlock, setIsChangingBlock] = useState<boolean>(false);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [sortNotAtHomeByDistance, setSortNotAtHomeByDistance] =
    useState<boolean>(false);
  const [ruralFilter, setRuralFilter] = useState<
    'pendientes' | 'todas' | 'atendidas'
  >('pendientes');
  const [sortRuralByDistance, setSortRuralByDistance] =
    useState<boolean>(false);
  const [isSelectingRuralRoute, setIsSelectingRuralRoute] =
    useState<boolean>(false);
  const [selectedRuralRouteIds, setSelectedRuralRouteIds] = useState<string[]>(
    []
  );
  const [ruralRouteLimitNotice, setRuralRouteLimitNotice] =
    useState<boolean>(false);
  const [movingPointId, setMovingPointId] = useState<string | null>(null);
  const [movingCoords, setMovingCoords] = useState<LatLngTuple | null>(null);
  const [editingPointDraft, setEditingPointDraft] = useState<{
    id: string;
    label: string;
    notes: string;
    category: HousePointCategory;
    blockId?: string;
    blockCode?: string;
  } | null>(null);
  const [isChangingEditBlock, setIsChangingEditBlock] =
    useState<boolean>(false);

  const {
    coords: userGps,
    heading: userHeading,
    accuracy: userAccuracy,
    startTracking: startGpsTracking,
    requestCompassPermission,
    setManualCoords: setUserGpsManual,
  } = useLiveGps({ autoStart: true });
  const [gpsStatusText, setGpsStatusText] = useState<string>('');
  const [copiedPubLink, setCopiedPubLink] = useState<boolean>(false);
  const [isSharingLocation, setIsSharingLocation] = useState<boolean>(true);
  const [selectedCoConductor, setSelectedCoConductor] =
    useState<ConductorLiveLocation | null>(null);

  const [newPointDraft, setNewPointDraft] = useState<{
    lat: number;
    lng: number;
    blockId?: string;
    blockCode?: string;
    category: HousePointCategory;
    initialStatus: HousePointStatus;
    houseNumber: string;
    selectedChips: string[];
    notes: string;
  } | null>(null);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const currentTileStyleRef = useRef<'calles' | 'satelite' | null>(null);
  const overlaysGroupRef = useRef<L.LayerGroup | null>(null);
  const gpsLayerRef = useRef<GpsLayerHandle | null>(null);
  const coConductorMarkersRef = useRef<Map<string, ConductorMarkerEntry>>(
    new Map()
  );

  const { isBroadcasting, unavailable: liveLocationUnavailable } =
    useConductorLocationBroadcast({
      enabled: Boolean(currentConductor && isSharingLocation),
      conductorId: currentConductor?.id ?? null,
      conductorName: currentConductor?.name ?? null,
      coords: userGps,
      accuracy: userAccuracy,
      heading: userHeading,
      slotId: activeSlot?.id ?? null,
      territoryId: activeTerritory?.id ?? null,
      territoryName: activeTerritory?.name ?? null,
    });

  const { locations: coConductors } = useActiveConductorLocations({
    enabled: Boolean(currentConductor),
    slotId: activeSlot?.id ?? null,
    territoryIds: activeTerritory ? [activeTerritory.id] : [],
    excludeConductorId: currentConductor?.id ?? null,
  });

  const hasActiveTerritory = Boolean(activeTerritory);

  const selectedPoint = useMemo(
    () => territoryPoints.find((p) => p.id === selectedPointId) || null,
    [territoryPoints, selectedPointId]
  );

  const currentUserBlock = useMemo(() => {
    if (!userGps || !activeTerritory) return undefined;
    return findBlockForCoordinates(blocks, activeTerritory.id, userGps);
  }, [userGps, blocks, activeTerritory]);

  useEffect(() => {
    if (!hasActiveTerritory || !mapContainerRef.current || mapInstanceRef.current) {
      return;
    }

    const initialCenter: LatLngTuple = activeTerritory?.polygon?.length
      ? getPolygonCentroid(activeTerritory.polygon)
      : [-34.612, -58.443];

    const map = L.map(mapContainerRef.current, {
      center: initialCenter,
      zoom: 15,
      zoomControl: false,
      rotate: true,
      bearing: 0,
      touchRotate: true,
      rotateControl: false,
      shiftKeyRotate: true,
    });

    const handleRotate = () => {
      setMapBearing(map.getBearing());
    };
    map.on('rotate', handleRotate);

    const tileLayer = (
      mapStyle === 'satelite'
        ? L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            {
              maxZoom: 19,
              maxNativeZoom: 17,
              attribution: '© Esri Satellite',
            }
          )
        : L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '© OpenStreetMap',
          })
    ).addTo(map);

    const overlays = L.layerGroup().addTo(map);

    mapInstanceRef.current = map;
    tileLayerRef.current = tileLayer;
    currentTileStyleRef.current = mapStyle;
    overlaysGroupRef.current = overlays;

    const containerEl = mapContainerRef.current;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize();
          })
        : null;
    resizeObserver?.observe(containerEl);

    const rafId = requestAnimationFrame(() => {
      map.invalidateSize();
    });

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      map.off('rotate', handleRotate);
      removeGpsMarkerFromMap(map, gpsLayerRef);
      removeConductorLocationsFromMap(map, coConductorMarkersRef);
      map.remove();
      mapInstanceRef.current = null;
      tileLayerRef.current = null;
      currentTileStyleRef.current = null;
      overlaysGroupRef.current = null;
    };
  }, [hasActiveTerritory]);

  useEffect(() => {
    if (!isActionsMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        actionsMenuRef.current &&
        !actionsMenuRef.current.contains(e.target as Node)
      ) {
        setIsActionsMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsActionsMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isActionsMenuOpen]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [activeTerritoryId]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const rafId = requestAnimationFrame(() => {
      map.invalidateSize();
    });
    const timerId = window.setTimeout(() => {
      map.invalidateSize();
    }, 150);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [showInitialBriefing, isMapFullscreen]);

  useEffect(() => {
    if (!isMapFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !newPointDraft &&
        !editingPointDraft &&
        !showInitialBriefing &&
        !showReturnConfirmModal
      ) {
        setIsMapFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    isMapFullscreen,
    newPointDraft,
    editingPointDraft,
    showInitialBriefing,
    showReturnConfirmModal,
  ]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !tileLayerRef.current || currentTileStyleRef.current === mapStyle) {
      return;
    }

    map.removeLayer(tileLayerRef.current);

    const newTileLayer =
      mapStyle === 'satelite'
        ? L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            {
              maxZoom: 19,
              maxNativeZoom: 17,
              attribution: '© Esri Satellite',
            }
          )
        : L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '© OpenStreetMap',
          });

    newTileLayer.addTo(map);
    tileLayerRef.current = newTileLayer;
    currentTileStyleRef.current = mapStyle;
  }, [mapStyle]);

  const getDefaultCategoryForClick = (
    matchedBlock?: Block
  ): HousePointCategory => {
    if (activeTerritory?.type === 'rural') return 'casa_rural';
    if (activeTerritory?.type === 'mixto' && !matchedBlock) {
      return 'casa_rural';
    }
    return 'no_en_casa';
  };

  const toggleRuralRoutePoint = (pointId: string) => {
    setSelectedRuralRouteIds((prev) => {
      if (prev.includes(pointId)) {
        setRuralRouteLimitNotice(false);
        return prev.filter((id) => id !== pointId);
      }
      if (prev.length >= 9) {
        setRuralRouteLimitNotice(true);
        return prev;
      }
      setRuralRouteLimitNotice(false);
      return [...prev, pointId];
    });
  };

  useEffect(() => {
    setIsSelectingRuralRoute(false);
    setSelectedRuralRouteIds([]);
    setRuralRouteLimitNotice(false);
  }, [activeTerritory?.id]);

  useEffect(() => {
    const validIds = new Set(ruralHouses.map((p) => p.id));
    setSelectedRuralRouteIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [ruralHouses]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const handleMapClick = (e: L.LeafletMouseEvent) => {
      if (!activeTerritory) return;
      if (movingPointId) {
        setMovingCoords([e.latlng.lat, e.latlng.lng]);
        return;
      }
      setSelectedPointId(null);
      setIsChangingBlock(false);
      const coords: LatLngTuple = [e.latlng.lat, e.latlng.lng];
      const matchedBlock = findBlockForCoordinates(
        blocks,
        activeTerritory.id,
        coords
      );
      const defaultCategory = getDefaultCategoryForClick(matchedBlock);
      setNewPointDraft({
        lat: coords[0],
        lng: coords[1],
        blockId: matchedBlock?.id,
        blockCode: matchedBlock?.code,
        category: defaultCategory,
        initialStatus:
          defaultCategory === 'casa_rural' ? 'pendiente' : 'no_en_casa',
        houseNumber: '',
        selectedChips: [],
        notes: '',
      });
    };

    map.on('click', handleMapClick);
    return () => {
      map.off('click', handleMapClick);
    };
  }, [activeTerritory, blocks, movingPointId]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !activeTerritory) return;

    const coordsToFit: LatLngTuple[] =
      activeTerritory.polygon.length > 0
        ? activeTerritory.polygon
        : [
            ...territoryBlocks.flatMap((b) => b.polygon),
            ...territoryPoints.map((p): LatLngTuple => [p.lat, p.lng]),
          ];

    if (coordsToFit.length === 0) return;
    const bounds = L.latLngBounds(coordsToFit);
    if (!bounds.isValid()) return;

    map.setBearing?.(0);
    setMapBearing(0);
    map.invalidateSize();
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
  }, [activeTerritory?.id, hasActiveTerritory]);

  useEffect(() => {
    const group = overlaysGroupRef.current;
    if (!group || !activeTerritory) return;

    group.clearLayers();

    // Dibujar los demás territorios de la congregación como polígonos de solo lectura con su nombre
    territories
      .filter((t) => t.id !== activeTerritory.id && t.polygon.length >= 3)
      .forEach((t) => {
        L.polygon(t.polygon, {
          color: '#64748b',
          weight: 2,
          dashArray: '6, 6',
          fillColor: '#94a3b8',
          fillOpacity: 0.08,
          interactive: false,
        }).addTo(group);

        const safeName = t.name
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const terrCentroid = getPolygonCentroid(t.polygon);
        const terrLabelIcon = L.divIcon({
          className: 'custom-readonly-terr-label',
          html: `<div style="display:flex;align-items:center;justify-content:center;width:160px;height:24px;pointer-events:none;"><span style="background:rgba(15,23,42,0.75);color:#e2e8f0;padding:2px 8px;border-radius:999px;font-weight:800;font-size:11px;border:1px solid rgba(255,255,255,0.5);box-shadow:0 1px 4px rgba(0,0,0,0.35);white-space:nowrap;">${safeName}</span></div>`,
          iconSize: [160, 24],
          iconAnchor: [80, 12],
        });
        L.marker(terrCentroid, {
          icon: terrLabelIcon,
          interactive: false,
        }).addTo(group);
      });

    if (activeTerritory.polygon.length >= 3) {
      L.polygon(activeTerritory.polygon, {
        color: '#1e3a8a',
        weight: 3,
        dashArray: '8, 6',
        fillColor: '#3b82f6',
        fillOpacity: territoryBlocks.length === 0 ? 0.08 : 0.02,
        interactive: false,
      }).addTo(group);
    }

    territoryBlocks.forEach((block) => {
      if (block.polygon.length < 3) return;

      const strokeColor =
        block.status === 'completada'
          ? '#059669'
          : block.status === 'en_progreso'
          ? '#d97706'
          : '#2563eb';
      const fillColor =
        block.status === 'completada'
          ? '#10b981'
          : block.status === 'en_progreso'
          ? '#f59e0b'
          : '#3b82f6';

      const poly = L.polygon(block.polygon, {
        color: strokeColor,
        weight: 2.5,
        fillColor,
        fillOpacity: 0.22,
      }).addTo(group);

      // Tocar dentro de una manzana abre el registro directamente en ese punto (o mueve el pin activo)
      poly.on('click', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        if (movingPointId) {
          setMovingCoords([e.latlng.lat, e.latlng.lng]);
          return;
        }
        setIsChangingBlock(false);
        setSelectedPointId(null);
        setNewPointDraft({
          lat: e.latlng.lat,
          lng: e.latlng.lng,
          blockId: block.id,
          blockCode: block.code,
          category: 'no_en_casa',
          initialStatus: 'no_en_casa',
          houseNumber: '',
          selectedChips: [],
          notes: '',
        });
      });

      const centroid = getPolygonCentroid(block.polygon);
      const badgeBg =
        block.status === 'completada'
          ? 'background:#059669;color:#fff;border:2px solid #ecfdf5;'
          : block.status === 'en_progreso'
          ? 'background:#d97706;color:#fff;border:2px solid #fffbeb;'
          : 'background:#1e40af;color:#fff;border:2px solid #eff6ff;';

      const safeBlockCode = block.code
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const blockLabelIcon = L.divIcon({
        className: 'custom-block-label',
        html: `<div style="transform:translate(-50%,-50%);${badgeBg}padding:3px 9px;border-radius:999px;font-weight:900;font-size:13px;box-shadow:0 2px 6px rgba(0,0,0,0.35);white-space:nowrap;display:inline-flex;align-items:center;gap:4px;">
          <span>${safeBlockCode}</span>
          ${block.status === 'completada' ? '<span>✓</span>' : ''}
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      L.marker(centroid, { icon: blockLabelIcon, interactive: false }).addTo(
        group
      );
    });

    territoryPoints.forEach((pt, idx) => {
      // Iconos circulares pequeños (22px) con el número corto para que no se encimen
      let bg = '#f97316';
      let label = String(pt.seqNumber ?? idx + 1);

      if (pt.category === 'no_visitar') {
        bg = '#dc2626';
        label = '!';
      } else if (pt.status === 'atendido') {
        bg = '#16a34a';
        label = '✓';
      } else if (pt.category === 'casa_rural' && pt.status === 'pendiente') {
        bg = '#2563eb';
      }

      const isMovingThis = pt.id === movingPointId;
      const isInRoute =
        isSelectingRuralRoute && selectedRuralRouteIds.includes(pt.id);
      const isSelected = pt.id === selectedPointId || isMovingThis;
      const ring = isMovingThis
        ? 'box-shadow:0 0 0 4px #38bdf8, 0 4px 12px rgba(0,0,0,0.7);transform:scale(1.2);'
        : isInRoute
        ? 'box-shadow:0 0 0 4px #4f46e5, 0 3px 10px rgba(0,0,0,0.65);transform:scale(1.18);'
        : isSelected
        ? 'box-shadow:0 0 0 3px #fde047, 0 2px 8px rgba(0,0,0,0.6);'
        : 'box-shadow:0 2px 6px rgba(0,0,0,0.6);';

      const markerIcon = L.divIcon({
        className: 'custom-house-pin',
        html: `<div title="${escapeHtmlAttr(pt.shortCode || '')}" style="width:22px;height:22px;border-radius:999px;background:${bg};color:#fff;border:2px solid #fff;font-weight:900;font-size:11px;display:flex;align-items:center;justify-content:center;cursor:${
          isMovingThis ? 'grab' : 'pointer'
        };${ring}">${label}</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });

      const markerCoords: LatLngTuple =
        isMovingThis && movingCoords ? movingCoords : [pt.lat, pt.lng];
      const marker = L.marker(markerCoords, {
        icon: markerIcon,
        draggable: isMovingThis,
      }).addTo(group);

      if (isMovingThis) {
        marker.on('dragend', () => {
          const pos = marker.getLatLng();
          setMovingCoords([pos.lat, pos.lng]);
        });
      } else {
        marker.on('click', (e: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(e);
          if (movingPointId) return;
          if (
            isSelectingRuralRoute &&
            pt.category !== 'no_visitar' &&
            (isRuralTerritory || pt.category === 'casa_rural')
          ) {
            toggleRuralRoutePoint(pt.id);
            return;
          }
          setSelectedPointId(pt.id);
        });
      }
    });

  }, [
    activeTerritory,
    territories,
    territoryBlocks,
    territoryPoints,
    selectedPointId,
    movingPointId,
    movingCoords,
    isSelectingRuralRoute,
    selectedRuralRouteIds,
    isRuralTerritory,
  ]);

  // Marcador GPS dedicado (se mueve y rota en vivo sin redibujar polígonos)
  useEffect(() => {
    syncGpsMarkerOnMap(
      mapInstanceRef.current,
      gpsLayerRef,
      userGps,
      userHeading,
      userAccuracy
    );
  }, [userGps, userHeading, userAccuracy, hasActiveTerritory]);

  // Marcadores de otros co-conductores activos en la misma salida/territorio
  useEffect(() => {
    syncConductorLocationsOnMap(
      mapInstanceRef.current,
      coConductorMarkersRef,
      coConductors,
      (loc) => {
        setSelectedCoConductor(loc);
        mapInstanceRef.current?.setView([loc.lat, loc.lng], 17, {
          animate: true,
        });
      }
    );
  }, [coConductors, hasActiveTerritory]);

  const handleLocateMeGps = (
    openAddDialogAfter = false,
    defaultCategory?: HousePointCategory
  ) => {
    startGpsTracking();

    const applyCoords = (coords: LatLngTuple) => {
      setGpsStatusText('📍 Ubicación GPS en vivo activa');
      if (mapInstanceRef.current) {
        mapInstanceRef.current.setView(coords, 17);
      }
      if (openAddDialogAfter && activeTerritory) {
        const matchedBlock = findBlockForCoordinates(
          blocks,
          activeTerritory.id,
          coords
        );
        const cat =
          defaultCategory ?? getDefaultCategoryForClick(matchedBlock);
        setNewPointDraft({
          lat: coords[0],
          lng: coords[1],
          blockId: matchedBlock?.id,
          blockCode: matchedBlock?.code,
          category: cat,
          initialStatus: cat === 'casa_rural' ? 'pendiente' : 'no_en_casa',
          houseNumber: '',
          selectedChips: [],
          notes: '',
        });
      }
      setTimeout(() => setGpsStatusText(''), 3500);
    };

    if (userGps) {
      applyCoords(userGps);
      return;
    }

    if (!('geolocation' in navigator)) {
      handleSimulateGpsInTerritory(openAddDialogAfter, defaultCategory);
      return;
    }

    setGpsStatusText('Buscando señal GPS...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords: LatLngTuple = [
          pos.coords.latitude,
          pos.coords.longitude,
        ];
        setUserGpsManual(coords);
        applyCoords(coords);
      },
      () => {
        handleSimulateGpsInTerritory(openAddDialogAfter, defaultCategory);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleSimulateGpsInTerritory = (
    openAddDialogAfter = false,
    defaultCategory?: HousePointCategory
  ) => {
    if (!activeTerritory) return;
    const targetBlock =
      territoryBlocks.find((b) => b.status !== 'completada') ||
      territoryBlocks[0];
    const baseCenter: LatLngTuple = targetBlock?.polygon?.length
      ? getPolygonCentroid(targetBlock.polygon)
      : activeTerritory.polygon.length
      ? getPolygonCentroid(activeTerritory.polygon)
      : [-34.612, -58.443];

    const offsetLat = (Math.random() - 0.5) * 0.0006;
    const offsetLng = (Math.random() - 0.5) * 0.0006;
    const simulatedCoords: LatLngTuple = [
      Number((baseCenter[0] + offsetLat).toFixed(6)),
      Number((baseCenter[1] + offsetLng).toFixed(6)),
    ];

    setUserGpsManual(simulatedCoords);
    const matchedBlock = findBlockForCoordinates(
      blocks,
      activeTerritory.id,
      simulatedCoords
    );
    setGpsStatusText(
      matchedBlock
        ? `📍 Ubicado en Manzana ${matchedBlock.code}`
        : `📍 Ubicado en ${activeTerritory.name}`
    );

    if (mapInstanceRef.current) {
      mapInstanceRef.current.setView(simulatedCoords, 17);
    }

    if (openAddDialogAfter) {
      const cat = defaultCategory ?? getDefaultCategoryForClick(matchedBlock);
      setNewPointDraft({
        lat: simulatedCoords[0],
        lng: simulatedCoords[1],
        blockId: matchedBlock?.id,
        blockCode: matchedBlock?.code,
        category: cat,
        initialStatus: cat === 'casa_rural' ? 'pendiente' : 'no_en_casa',
        houseNumber: '',
        selectedChips: [],
        notes: '',
      });
    }
    setTimeout(() => setGpsStatusText(''), 4000);
  };

  const displayedPendingNotAtHome = useMemo(() => {
    if (!sortNotAtHomeByDistance || !userGps) return pendingNotAtHome;
    return [...pendingNotAtHome].sort(
      (a, b) =>
        getDistanceMeters(userGps, [a.lat, a.lng]) -
        getDistanceMeters(userGps, [b.lat, b.lng])
    );
  }, [pendingNotAtHome, sortNotAtHomeByDistance, userGps]);

  const multiStopRouteUrl = useMemo(
    () => getGoogleMapsMultiStopRouteUrl(userGps, pendingNotAtHome),
    [userGps, pendingNotAtHome]
  );

  const displayedRuralHouses = useMemo(() => {
    const filtered = ruralHouses.filter((p) => {
      if (ruralFilter === 'pendientes') return p.status !== 'atendido';
      if (ruralFilter === 'atendidas') return p.status === 'atendido';
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (ruralFilter === 'todas') {
        const aVisited = a.status === 'atendido' ? 1 : 0;
        const bVisited = b.status === 'atendido' ? 1 : 0;
        if (aVisited !== bVisited) return aVisited - bVisited;
      }
      if (sortRuralByDistance && userGps) {
        return (
          getDistanceMeters(userGps, [a.lat, a.lng]) -
          getDistanceMeters(userGps, [b.lat, b.lng])
        );
      }
      return 0;
    });
  }, [ruralHouses, ruralFilter, sortRuralByDistance, userGps]);

  const ruralAutoRouteUrl = useMemo(
    () =>
      getGoogleMapsMultiStopRouteUrl(userGps, pendingRuralHouses, 'driving'),
    [userGps, pendingRuralHouses]
  );

  const selectedRuralRoutePoints = useMemo(
    () => ruralHouses.filter((p) => selectedRuralRouteIds.includes(p.id)),
    [ruralHouses, selectedRuralRouteIds]
  );

  const ruralCustomRouteUrl = useMemo(
    () =>
      getGoogleMapsMultiStopRouteUrl(
        userGps,
        selectedRuralRoutePoints,
        'driving'
      ),
    [userGps, selectedRuralRoutePoints]
  );

  const handleSaveEditedPoint = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPointDraft || !onEditHousePoint) return;
    onEditHousePoint(editingPointDraft.id, {
      label: editingPointDraft.label,
      notes: editingPointDraft.notes,
      category: editingPointDraft.category,
      blockId: editingPointDraft.blockId,
      blockCode: editingPointDraft.blockCode,
    });
    setEditingPointDraft(null);
    setIsChangingEditBlock(false);
  };

  const handleConfirmMovePoint = () => {
    if (!movingPointId || !movingCoords || !onEditHousePoint || !activeTerritory) {
      setMovingPointId(null);
      setMovingCoords(null);
      return;
    }
    const matched = findBlockForCoordinates(
      blocks,
      activeTerritory.id,
      movingCoords
    );
    onEditHousePoint(movingPointId, {
      lat: movingCoords[0],
      lng: movingCoords[1],
      blockId: matched?.id,
      blockCode: matched?.code,
    });
    setSelectedPointId(movingPointId);
    setMovingPointId(null);
    setMovingCoords(null);
  };

  const handleSaveNewPoint = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPointDraft || !activeTerritory) return;

    const parts: string[] = [];
    if (newPointDraft.houseNumber.trim()) {
      parts.push(newPointDraft.houseNumber.trim());
    }
    if (newPointDraft.selectedChips.length > 0) {
      parts.push(newPointDraft.selectedChips.join(', '));
    }
    const finalLabel =
      parts.join(' — ') ||
      (newPointDraft.category === 'no_visitar'
        ? 'Dirección NO VISITAR'
        : newPointDraft.category === 'casa_rural'
        ? 'Casa Rural (Pin GPS)'
        : 'Casa sin número (Pin GPS)');

    onAddHousePoint({
      territoryId: activeTerritory.id,
      blockId: newPointDraft.blockId,
      blockCode: newPointDraft.blockCode,
      lat: newPointDraft.lat,
      lng: newPointDraft.lng,
      category: newPointDraft.category,
      initialStatus:
        newPointDraft.category === 'casa_rural'
          ? newPointDraft.initialStatus
          : undefined,
      label: finalLabel,
      notes: newPointDraft.notes.trim() || undefined,
    });

    setNewPointDraft(null);
    setIsChangingBlock(false);
  };

  const handleConfirmReturnTerritory = () => {
    if (!activeTerritory) return;
    const firstAssigneeName = getTerritoryAssignees(activeTerritory)[0]?.name;
    const conductorName =
      firstAssigneeName ||
      activeSlot?.conductorName ||
      activeTerritory.assignedToName;
    setShowReturnConfirmModal(false);
    if (onCompleteAndReturnTerritory) {
      onCompleteAndReturnTerritory(activeTerritory.id, conductorName);
    } else {
      onCompleteWholeTerritory(activeTerritory.id, conductorName);
      onBack();
    }
  };

  const toggleChip = (chip: string) => {
    if (!newPointDraft) return;
    const exists = newPointDraft.selectedChips.includes(chip);
    setNewPointDraft({
      ...newPointDraft,
      selectedChips: exists
        ? newPointDraft.selectedChips.filter((c) => c !== chip)
        : [...newPointDraft.selectedChips, chip],
    });
  };

  const handleSharePublisherLink = () => {
    if (!activeTerritory) return;
    if (activeSlot) {
      const slotTerrNames = territories
        .filter((t) => activeSlot.territoryIds.includes(t.id))
        .map((t) => t.name);
      const message = buildPublisherLinkWhatsAppMessage(activeSlot, slotTerrNames);
      openWhatsAppShare(message);
      void copyTextToClipboard(getPublisherGroupLink(activeSlot.id));
    } else {
      const assignees = getTerritoryAssignees(activeTerritory)
        .map((a) => a.name)
        .filter(Boolean)
        .join(' / ');
      const message = buildPublisherTerritoryWhatsAppMessage(
        activeTerritory,
        assignees || undefined
      );
      openWhatsAppShare(message);
      void copyTextToClipboard(getPublisherTerritoryLink(activeTerritory.id));
    }
    setCopiedPubLink(true);
    setTimeout(() => setCopiedPubLink(false), 3000);
  };

  if (!activeTerritory) {
    return (
      <div className="min-h-[calc(100vh-64px)] bg-slate-100 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl border-2 border-slate-200 p-6 max-w-md w-full text-center space-y-4 shadow-sm">
          <div className="text-lg font-black text-slate-900">
            No hay territorios disponibles para mostrar en el mapa
          </div>
          <p className="text-sm text-slate-600">
            Verifique que existan territorios cargados en la congregación o
            vuelva al panel de salidas.
          </p>
          <button
            onClick={onBack}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Mis Salidas
          </button>
        </div>
      </div>
    );
  }

  const normalizedBearing = ((mapBearing % 360) + 360) % 360;
  const isMapRotated = normalizedBearing > 2 && normalizedBearing < 358;

  return (
    <div className="flex flex-col lg:flex-row min-h-[100dvh] lg:min-h-0 lg:h-[calc(100vh-64px)] bg-slate-100 lg:overflow-hidden">
      {/* MODAL DE AVISO INICIAL AL ABRIR EL TERRITORIO */}
      {showInitialBriefing && (
        <div className="fixed inset-0 z-[2000] bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
          <div className="bg-white rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border-2 border-blue-900 p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-extrabold uppercase bg-blue-100 text-blue-900">
                  Vista del Conductor
                </span>
                <h2 className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
                  {activeTerritory.name}
                  {activeSlot
                    ? ` — ${getSlotConductorLabel(activeSlot)}`
                    : (() => {
                        const names = getTerritoryAssignees(activeTerritory)
                          .map((a) => a.name)
                          .filter(Boolean);
                        return names.length > 0 ? ` — ${names.join(' / ')}` : '';
                      })()}
                </h2>
                {(activeSlot?.date || activeTerritory.assignedAt) && (
                  <div className="text-xs font-bold text-slate-600 mt-0.5">
                    Fecha:{' '}
                    {activeSlot?.date || activeTerritory.assignedAt}
                  </div>
                )}
              </div>
              <button
                onClick={() => {
                  void requestCompassPermission();
                  setShowInitialBriefing(false);
                }}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            {/* Direcciones NO VISITAR en este territorio */}
            <div className="space-y-2">
              <h3 className="text-sm font-extrabold uppercase tracking-wider text-red-800 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-red-600" />
                Direcciones "NO VISITAR" en este territorio (
                {doNotCallList.length})
              </h3>
              {doNotCallList.length === 0 ? (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm p-3 rounded-xl font-medium">
                  ✅ No hay direcciones "NO VISITAR" registradas en este
                  territorio.
                </div>
              ) : (
                <div className="space-y-2">
                  {doNotCallList.map((w) => (
                    <div
                      key={w.id}
                      className="p-3 rounded-xl border-2 bg-red-50 border-red-400 text-red-950"
                    >
                      <div className="font-extrabold text-sm">
                        🛑 NO VISITAR
                        {w.blockCode ? ` — Manzana ${w.blockCode}` : ''}
                      </div>
                      <div className="font-bold text-sm mt-0.5">{w.label}</div>
                      {w.notes && (
                        <div className="text-xs opacity-90 mt-0.5">
                          {w.notes}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Falta por hacer */}
            <div className="space-y-2">
              <h3 className="text-sm font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <Home className="w-4 h-4 text-blue-700" />
                Falta por hacer ({activeTerritory.name})
              </h3>
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2 text-sm">
                {territoryBlocks.length > 0 && (
                  <div>
                    <strong>Manzanas por completar: </strong>
                    {territoryBlocks
                      .filter((b) => b.status !== 'completada')
                      .map((b) => b.code)
                      .join(', ') || '¡Todas las manzanas marcadas como listas!'}
                  </div>
                )}
                {showRuralSection && (
                  <div>
                    <strong>Casas rurales: </strong>
                    <span className="font-bold text-blue-800">
                      {visitedRuralHouses.length}/{ruralHouses.length} visitadas
                    </span>{' '}
                    ({pendingRuralHouses.length} pendientes)
                  </div>
                )}
                {!isRuralTerritory && (
                  <div>
                    <strong>Casas "No en casa": </strong>
                    <span className="font-bold text-amber-800">
                      {pendingNotAtHome.length} casa(s) pendientes
                    </span>
                  </div>
                )}
              </div>
            </div>

            <button
              onClick={() => {
                void requestCompassPermission();
                setShowInitialBriefing(false);
              }}
              className="w-full py-4 bg-blue-700 hover:bg-blue-800 text-white font-black text-base sm:text-lg rounded-xl shadow-md cursor-pointer transition"
            >
              Entendido — Abrir Mapa del Territorio
            </button>
          </div>
        </div>
      )}

      {/* MODAL DE CONFIRMACIÓN PARA COMPLETAR Y DEVOLVER EL TERRITORIO */}
      {showReturnConfirmModal && (
        <div className="fixed inset-0 z-[2000] bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border-2 border-emerald-600 p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-black text-slate-900">
                  ¿Completar y devolver {activeTerritory.name}?
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowReturnConfirmModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-sm text-slate-700 leading-relaxed">
              ¿Deseas marcar este territorio como completado y devolverlo? Al
              confirmar, quedará guardado en el historial S-13 y ya no aparecerá
              en tus asignaciones ni en las salidas de quienes lo tenían. El
              administrador decidirá cuándo reiniciarlo para la próxima vez.
            </p>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowReturnConfirmModal(false)}
                className="w-1/2 py-3 rounded-xl border-2 border-slate-300 font-bold text-slate-700 text-sm cursor-pointer hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmReturnTerritory}
                className="w-1/2 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow-md cursor-pointer"
              >
                Sí, devolver territorio
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DEL CONDUCTOR PARA ANOTAR "NO EN CASA" O "🛑 NO VISITAR" */}
      {newPointDraft && (
        <div className="fixed inset-0 z-[2000] bg-slate-900/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveNewPoint}
            className="bg-white rounded-t-3xl sm:rounded-2xl max-w-lg w-full max-h-[92vh] overflow-y-auto shadow-2xl border-t-4 sm:border-2 border-blue-900 p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <span className="text-xs font-extrabold uppercase tracking-wider text-blue-800">
                  Anotar en el Mapa
                </span>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <h3 className="text-xl font-black text-slate-900 leading-tight">
                    {newPointDraft.blockCode
                      ? `Manzana ${newPointDraft.blockCode}`
                      : activeTerritory.name}
                  </h3>
                  {territoryBlocks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setIsChangingBlock(!isChangingBlock)}
                      className="px-2.5 py-0.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-blue-700 font-extrabold text-xs cursor-pointer border border-slate-300 transition"
                    >
                      {isChangingBlock ? 'Cerrar' : 'Cambiar'}
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setNewPointDraft(null);
                  setIsChangingBlock(false);
                }}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            {isChangingBlock && territoryBlocks.length > 0 && (
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1.5">
                <label className="block text-xs font-extrabold uppercase text-slate-600">
                  Seleccionar Manzana:
                </label>
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                  {territoryBlocks.map((b) => (
                    <button
                      type="button"
                      key={b.id}
                      onClick={() => {
                        setNewPointDraft({
                          ...newPointDraft,
                          blockId: b.id,
                          blockCode: b.code,
                        });
                        setIsChangingBlock(false);
                      }}
                      className={`px-3 py-1 rounded-lg font-extrabold text-xs border cursor-pointer transition ${
                        newPointDraft.blockCode === b.code
                          ? 'bg-blue-700 text-white border-blue-800 shadow-xs'
                          : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {b.code}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* El Conductor es quien tiene el permiso exclusivo de elegir categoría */}
            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1.5">
                Categoría:
              </label>
              {activeTerritory.type === 'rural' ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setNewPointDraft({
                        ...newPointDraft,
                        category: 'casa_rural',
                      })
                    }
                    className={`p-3 rounded-xl border-2 font-extrabold text-sm text-center cursor-pointer ${
                      newPointDraft.category === 'casa_rural'
                        ? 'bg-blue-700 text-white border-blue-800'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🏡 Casa Rural
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNewPointDraft({
                        ...newPointDraft,
                        category: 'no_visitar',
                      })
                    }
                    className={`p-3 rounded-xl border-2 font-extrabold text-sm text-center cursor-pointer ${
                      newPointDraft.category === 'no_visitar'
                        ? 'bg-red-600 text-white border-red-700'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🛑 NO VISITAR
                  </button>
                </div>
              ) : activeTerritory.type === 'mixto' ? (
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setNewPointDraft({
                        ...newPointDraft,
                        category: 'no_en_casa',
                        initialStatus: 'no_en_casa',
                      })
                    }
                    className={`p-2.5 rounded-xl border-2 font-extrabold text-xs text-center cursor-pointer ${
                      newPointDraft.category === 'no_en_casa'
                        ? 'bg-amber-500 text-white border-amber-600'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🏠 No en Casa
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNewPointDraft({
                        ...newPointDraft,
                        category: 'casa_rural',
                        initialStatus: 'pendiente',
                      })
                    }
                    className={`p-2.5 rounded-xl border-2 font-extrabold text-xs text-center cursor-pointer ${
                      newPointDraft.category === 'casa_rural'
                        ? 'bg-blue-700 text-white border-blue-800'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🏡 Casa Rural
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNewPointDraft({
                        ...newPointDraft,
                        category: 'no_visitar',
                      })
                    }
                    className={`p-2.5 rounded-xl border-2 font-extrabold text-xs text-center cursor-pointer ${
                      newPointDraft.category === 'no_visitar'
                        ? 'bg-red-600 text-white border-red-700'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🛑 NO VISITAR
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setNewPointDraft({
                        ...newPointDraft,
                        category: 'no_en_casa',
                      })
                    }
                    className={`p-3 rounded-xl border-2 font-extrabold text-sm text-center cursor-pointer ${
                      newPointDraft.category === 'no_en_casa'
                        ? 'bg-amber-500 text-white border-amber-600'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🏠 No en Casa
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNewPointDraft({
                        ...newPointDraft,
                        category: 'no_visitar',
                      })
                    }
                    className={`p-3 rounded-xl border-2 font-extrabold text-sm text-center cursor-pointer ${
                      newPointDraft.category === 'no_visitar'
                        ? 'bg-red-600 text-white border-red-700'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🛑 NO VISITAR
                  </button>
                </div>
              )}
            </div>

            {newPointDraft.category === 'casa_rural' && (
              <div>
                <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1.5">
                  Estado inicial:
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      {
                        key: 'pendiente',
                        label: '🏡 Pendiente',
                        activeCls: 'bg-blue-700 text-white border-blue-800',
                      },
                      {
                        key: 'no_en_casa',
                        label: '🏠 No en casa',
                        activeCls: 'bg-amber-500 text-white border-amber-600',
                      },
                      {
                        key: 'atendido',
                        label: '✅ Visitada',
                        activeCls: 'bg-emerald-600 text-white border-emerald-700',
                      },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.key}
                      type="button"
                      onClick={() =>
                        setNewPointDraft({
                          ...newPointDraft,
                          initialStatus: st.key,
                        })
                      }
                      className={`p-2 rounded-xl border-2 font-extrabold text-xs text-center cursor-pointer ${
                        newPointDraft.initialStatus === st.key
                          ? st.activeCls
                          : 'bg-slate-50 text-slate-800 border-slate-200'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1">
                Descripción de la casa:
              </label>
              <input
                type="text"
                autoFocus
                value={newPointDraft.houseNumber}
                onChange={(e) =>
                  setNewPointDraft({
                    ...newPointDraft,
                    houseNumber: e.target.value,
                  })
                }
                placeholder="Ej. Portón blanco, reja negra, casa amarilla..."
                className="w-full px-3.5 py-3 rounded-xl border-2 border-slate-300 focus:border-blue-600 focus:outline-none text-base font-semibold"
              />
            </div>

            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1.5">
                Descripción rápida:
              </label>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_DESCRIPTIONS.map((chip) => {
                  const active = newPointDraft.selectedChips.includes(chip);
                  return (
                    <button
                      type="button"
                      key={chip}
                      onClick={() => toggleChip(chip)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                        active
                          ? 'bg-amber-100 border-amber-500 text-amber-950'
                          : 'bg-slate-100 border-slate-300 text-slate-700'
                      }`}
                    >
                      {active ? `✓ ${chip}` : `+ ${chip}`}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1">
                Nota adicional (Opcional):
              </label>
              <input
                type="text"
                value={newPointDraft.notes}
                onChange={(e) =>
                  setNewPointDraft({ ...newPointDraft, notes: e.target.value })
                }
                placeholder="Nota breve (sin datos personales)..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  setNewPointDraft(null);
                  setIsChangingBlock(false);
                }}
                className="w-1/3 py-3.5 rounded-xl border-2 border-slate-300 font-bold text-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className={`w-2/3 py-3.5 rounded-xl text-white font-black text-base shadow-md cursor-pointer ${
                  newPointDraft.category === 'no_visitar'
                    ? 'bg-red-600 hover:bg-red-700'
                    : newPointDraft.category === 'casa_rural'
                    ? 'bg-blue-700 hover:bg-blue-800'
                    : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                Guardar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL PARA EDITAR UN PUNTO EXISTENTE */}
      {editingPointDraft && (
        <div className="fixed inset-0 z-[2000] bg-slate-900/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveEditedPoint}
            className="bg-white rounded-t-3xl sm:rounded-2xl max-w-lg w-full max-h-[92vh] overflow-y-auto shadow-2xl border-t-4 sm:border-2 border-blue-900 p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <span className="text-xs font-extrabold uppercase tracking-wider text-blue-800">
                  Editar Casa Registrada
                </span>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <h3 className="text-xl font-black text-slate-900 leading-tight">
                    {editingPointDraft.blockCode
                      ? `Manzana ${editingPointDraft.blockCode}`
                      : activeTerritory.name}
                  </h3>
                  {territoryBlocks.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setIsChangingEditBlock(!isChangingEditBlock)
                      }
                      className="px-2.5 py-0.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-blue-700 font-extrabold text-xs cursor-pointer border border-slate-300 transition"
                    >
                      {isChangingEditBlock ? 'Cerrar' : 'Cambiar'}
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingPointDraft(null);
                  setIsChangingEditBlock(false);
                }}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            {isChangingEditBlock && territoryBlocks.length > 0 && (
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1.5">
                <label className="block text-xs font-extrabold uppercase text-slate-600">
                  Seleccionar Manzana:
                </label>
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                  {territoryBlocks.map((b) => (
                    <button
                      type="button"
                      key={b.id}
                      onClick={() => {
                        setEditingPointDraft({
                          ...editingPointDraft,
                          blockId: b.id,
                          blockCode: b.code,
                        });
                        setIsChangingEditBlock(false);
                      }}
                      className={`px-3 py-1 rounded-lg font-extrabold text-xs border cursor-pointer transition ${
                        editingPointDraft.blockCode === b.code
                          ? 'bg-blue-700 text-white border-blue-800 shadow-xs'
                          : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {b.code}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1.5">
                Categoría:
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { key: 'no_en_casa', label: '🏠 No en Casa' },
                    { key: 'casa_rural', label: '🏡 Rural' },
                    { key: 'no_visitar', label: '🛑 NO VISITAR' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() =>
                      setEditingPointDraft({
                        ...editingPointDraft,
                        category: opt.key,
                      })
                    }
                    className={`p-2.5 rounded-xl border-2 font-extrabold text-xs text-center cursor-pointer ${
                      editingPointDraft.category === opt.key
                        ? opt.key === 'no_visitar'
                          ? 'bg-red-600 text-white border-red-700'
                          : opt.key === 'casa_rural'
                          ? 'bg-blue-700 text-white border-blue-800'
                          : 'bg-amber-500 text-white border-amber-600'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1">
                Descripción de la casa:
              </label>
              <input
                type="text"
                autoFocus
                value={editingPointDraft.label}
                onChange={(e) =>
                  setEditingPointDraft({
                    ...editingPointDraft,
                    label: e.target.value,
                  })
                }
                className="w-full px-3.5 py-3 rounded-xl border-2 border-slate-300 focus:border-blue-600 focus:outline-none text-base font-semibold"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1">
                Nota adicional (Opcional):
              </label>
              <input
                type="text"
                value={editingPointDraft.notes}
                onChange={(e) =>
                  setEditingPointDraft({
                    ...editingPointDraft,
                    notes: e.target.value,
                  })
                }
                placeholder="Nota breve (sin datos personales)..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  setEditingPointDraft(null);
                  setIsChangingEditBlock(false);
                }}
                className="w-1/3 py-3 rounded-xl border-2 border-slate-300 font-bold text-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="w-2/3 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-black text-base shadow-md cursor-pointer"
              >
                Guardar Cambios
              </button>
            </div>
          </form>
        </div>
      )}

      {/* COLUMNA IZQUIERDA: MAPA INTERACTIVO */}
      <div className="relative h-[72dvh] sm:h-[74dvh] shrink-0 lg:h-full lg:flex-1 lg:min-w-0 lg:min-h-0 flex flex-col">
        {/* Encabezado limpio en una sola fila */}
        <div className="bg-white border-b border-slate-200 px-2.5 sm:px-3 py-1.5 flex items-center justify-between gap-2 z-20 shrink-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Volver a Salidas"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs sm:text-sm cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Salidas</span>
          </button>

          <div className="flex-1 min-w-0">
            {canSwitchAllTerritories && selectableTerritories.length > 1 ? (
              <select
                value={activeTerritory.id}
                onChange={(e) => {
                  if (!selectableTerritoryIdSet.has(e.target.value)) return;
                  onSelectTerritory(e.target.value);
                  setSelectedPointId(null);
                }}
                className="w-full max-w-xs px-2.5 py-1.5 rounded-xl border-2 border-blue-700 bg-blue-50 text-blue-950 font-extrabold text-xs sm:text-sm cursor-pointer truncate"
              >
                {selectableTerritories.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            ) : selectableTerritories.length > 1 ? (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {selectableTerritories.map((t) => {
                  const isActive = t.id === activeTerritory.id;
                  const tBlocks = blocks.filter((b) => b.territoryId === t.id);
                  const tDone = tBlocks.filter(
                    (b) => b.status === 'completada'
                  ).length;
                  const tRural = housePoints.filter((p) =>
                    t.type === 'rural'
                      ? p.territoryId === t.id && p.category !== 'no_visitar'
                      : p.territoryId === t.id && p.category === 'casa_rural'
                  );
                  const tRuralDone = tRural.filter(
                    (p) => p.status === 'atendido'
                  ).length;
                  const isAllDone =
                    t.status === 'completado' ||
                    (tBlocks.length > 0 && tDone === tBlocks.length) ||
                    (tBlocks.length === 0 &&
                      tRural.length > 0 &&
                      tRuralDone === tRural.length);

                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        if (!selectableTerritoryIdSet.has(t.id)) return;
                        onSelectTerritory(t.id);
                        setSelectedPointId(null);
                      }}
                      className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-extrabold text-xs cursor-pointer transition ${
                        isActive
                          ? 'bg-blue-700 text-white border-blue-800 shadow-xs'
                          : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-blue-50 hover:border-blue-300'
                      }`}
                    >
                      <span>{t.name}</span>
                      {(tBlocks.length > 0 || tRural.length > 0) && (
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[10px] font-black ${
                            isActive
                              ? isAllDone
                                ? 'bg-emerald-400/25 text-emerald-100'
                                : 'bg-white/20 text-white'
                              : isAllDone
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200/80 text-slate-700'
                          }`}
                        >
                          {isAllDone
                            ? '✓'
                            : tBlocks.length > 0
                            ? `${tDone}/${tBlocks.length}`
                            : `${tRuralDone}/${tRural.length}`}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="font-black text-sm sm:text-base text-slate-900 truncate block">
                {activeTerritory.name}
              </span>
            )}
          </div>

          <div
            ref={actionsMenuRef}
            className="flex items-center gap-1.5 shrink-0 relative"
          >
            <div className="lg:hidden">
              <SyncStatusPill
                compact
                hideWhenSynced
                tone="light"
                pendingOfflineActions={pendingOfflineActions}
                onForceSync={onForceSync}
              />
            </div>

            <button
              type="button"
              onClick={() => setIsActionsMenuOpen((prev) => !prev)}
              aria-label="Más opciones"
              aria-expanded={isActionsMenuOpen}
              title="Más opciones"
              className="relative inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 cursor-pointer transition"
            >
              <MoreVertical className="w-4 h-4" />
              {currentConductor &&
                !liveLocationUnavailable &&
                isSharingLocation && (
                  <span
                    className={`absolute top-1 right-1 w-2 h-2 rounded-full ring-2 ring-white ${
                      isBroadcasting
                        ? 'bg-emerald-500 animate-pulse'
                        : 'bg-amber-500 animate-pulse'
                    }`}
                  />
                )}
            </button>

            <div
              className={`${
                isActionsMenuOpen ? 'block' : 'hidden'
              } absolute right-0 top-full mt-1.5 w-72 max-w-[calc(100vw-1.5rem)] bg-white rounded-2xl shadow-2xl border border-slate-200 p-2.5 space-y-2 z-[1200]`}
            >
              <button
                type="button"
                onClick={handleSharePublisherLink}
                className="w-full px-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs flex items-center justify-between gap-2 cursor-pointer transition"
              >
                <span className="inline-flex items-center gap-2">
                  <Share2 className="w-4 h-4 shrink-0" />
                  <span>
                    {copiedPubLink ? '¡Link copiado!' : 'Link Publicadores'}
                  </span>
                </span>
                <span className="text-[10px] font-bold text-emerald-100">
                  WhatsApp
                </span>
              </button>

              {currentConductor && !liveLocationUnavailable && (
                <button
                  type="button"
                  onClick={() => setIsSharingLocation((prev) => !prev)}
                  className={`w-full px-3 py-2.5 rounded-xl font-extrabold text-xs flex items-center justify-between gap-2 cursor-pointer border transition ${
                    isSharingLocation
                      ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border-emerald-300'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Radio className="w-4 h-4 shrink-0" />
                    <span>Ubicación en vivo</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-black">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isSharingLocation
                          ? isBroadcasting
                            ? 'bg-emerald-500 animate-pulse'
                            : 'bg-amber-500 animate-pulse'
                          : 'bg-slate-400'
                      }`}
                    />
                    {isSharingLocation ? 'En vivo' : 'Pausada'}
                  </span>
                </button>
              )}

              <OfflineDownloadButton
                territories={[activeTerritory]}
                variant="card"
              />
            </div>
          </div>
        </div>

        {(gpsStatusText || currentUserBlock) && (
          <div className="bg-blue-900 text-white px-3.5 py-1.5 text-xs sm:text-sm font-bold flex items-center justify-between z-10">
            <span>
              {gpsStatusText ||
                (currentUserBlock
                  ? `📍 Estás en Manzana ${currentUserBlock.code}`
                  : '')}
            </span>
          </div>
        )}

        {/* Contenedor del mapa con controles flotantes */}
        <div
          className={
            isMapFullscreen
              ? 'fixed inset-0 z-[1500] h-[100dvh] w-screen bg-slate-900'
              : 'relative flex-1 min-h-[280px] lg:min-h-0 w-full'
          }
        >
          <div
            ref={mapContainerRef}
            className="w-full h-full z-0 bg-slate-900"
          />

          {/* Fila flotante superior: banners activos + controles Satélite/Calles/Norte/Pantalla completa */}
          <div className="absolute top-2.5 left-2.5 right-2.5 z-[1000] flex items-center justify-between gap-2 pointer-events-none">
            {movingPointId ? (
              <div className="pointer-events-auto bg-amber-500 text-slate-950 px-3 py-1.5 rounded-xl text-xs font-black shadow-lg border-2 border-white flex items-center gap-2 flex-wrap">
                <Move className="w-3.5 h-3.5 shrink-0" />
                <span>Arrastra el pin o toca el mapa para moverlo</span>
                <button
                  type="button"
                  onClick={handleConfirmMovePoint}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 text-white font-extrabold text-[11px] cursor-pointer"
                >
                  Guardar posición
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMovingPointId(null);
                    setMovingCoords(null);
                  }}
                  className="px-2 py-1 rounded-lg bg-white/80 text-slate-900 font-bold text-[11px] cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            ) : isSelectingRuralRoute ? (
              <div className="bg-indigo-700/95 backdrop-blur-xs text-white px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-extrabold shadow-md border border-white/25 flex items-center gap-1.5 min-w-0">
                <Route className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span className="truncate">
                  Toca pines o casas para armar ruta ({selectedRuralRouteIds.length}/9)
                </span>
              </div>
            ) : null}

            <div className="pointer-events-auto ml-auto shrink-0 flex items-center gap-1.5">
              {isMapRotated && (
                <button
                  type="button"
                  onClick={() => {
                    mapInstanceRef.current?.setBearing(0);
                    setMapBearing(0);
                  }}
                  title="Orientar al Norte"
                  aria-label="Orientar mapa al Norte"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/95 hover:bg-white text-slate-900 font-black text-xs shadow-lg border border-slate-300 cursor-pointer transition"
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    style={{
                      transform: `rotate(${mapBearing}deg)`,
                      transition: 'transform 0.08s linear',
                    }}
                    aria-hidden="true"
                  >
                    <polygon points="12,2 17,12 12,10 7,12" fill="#dc2626" />
                    <polygon points="12,22 17,12 12,14 7,12" fill="#94a3b8" />
                  </svg>
                  <span>N</span>
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  setMapStyle(mapStyle === 'calles' ? 'satelite' : 'calles')
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-950 text-white font-bold text-xs shadow-lg border border-white/20 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-amber-300" />
                <span>{mapStyle === 'calles' ? 'Satélite' : 'Calles'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsMapFullscreen((v) => !v)}
                title={
                  isMapFullscreen
                    ? 'Salir de pantalla completa'
                    : 'Ver mapa en pantalla completa'
                }
                aria-label={
                  isMapFullscreen
                    ? 'Salir de pantalla completa'
                    : 'Ver mapa en pantalla completa'
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-extrabold text-xs shadow-lg border cursor-pointer transition ${
                  isMapFullscreen
                    ? 'bg-amber-400 hover:bg-amber-300 text-slate-950 border-white'
                    : 'bg-slate-900/90 hover:bg-slate-950 text-white border-white/20'
                }`}
              >
                {isMapFullscreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Salir</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span className="hidden sm:inline">Pantalla completa</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Fila flotante inferior dentro del mapa: GPS */}
          <div className="absolute bottom-3 left-3 right-3 z-[1000] flex items-center justify-between gap-2 pointer-events-none">
            <button
              type="button"
              onClick={() => handleLocateMeGps(false)}
              title="Ubicar mi posición GPS"
              className="pointer-events-auto py-2.5 px-3 rounded-xl bg-white/95 hover:bg-white text-blue-900 font-extrabold text-xs shadow-xl border-2 border-blue-600 flex items-center gap-1.5 cursor-pointer"
            >
              <Crosshair className="w-4 h-4 text-blue-700" />
              <span>Mi GPS</span>
            </button>

            {(activeTerritory.type === 'rural' ||
              activeTerritory.type === 'mixto') && (
              <button
                type="button"
                onClick={() => handleLocateMeGps(true, 'casa_rural')}
                title="Marcar una casa rural en mi posición GPS actual"
                className="pointer-events-auto py-2.5 px-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-extrabold text-xs shadow-xl border-2 border-white flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Casa en mi GPS</span>
              </button>
            )}
          </div>

          {/* Tarjeta compacta al tocar un co-conductor en el mapa */}
          {selectedCoConductor && !selectedPoint && (
            <div className="absolute bottom-16 left-3 right-3 sm:left-auto sm:right-4 sm:w-80 z-[1001] bg-white rounded-2xl shadow-2xl border-2 border-violet-600 p-3.5 space-y-2">
              {(() => {
                const freshness = getLocationFreshness(
                  selectedCoConductor.updatedAt
                );
                return (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span
                          className={`inline-block text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${
                            freshness.status === 'live'
                              ? 'bg-emerald-100 text-emerald-800'
                              : freshness.status === 'recent'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {freshness.label}
                        </span>
                        <div className="font-black text-sm text-slate-900 mt-1 truncate">
                          {selectedCoConductor.conductorName}
                        </div>
                        {userGps && (
                          <div className="text-[11px] font-bold text-violet-700">
                            📍 A{' '}
                            {formatDistanceLabel(
                              getDistanceMeters(userGps, [
                                selectedCoConductor.lat,
                                selectedCoConductor.lng,
                              ])
                            )}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedCoConductor(null)}
                        className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <a
                      href={getGoogleMapsNavigationUrl(
                        selectedCoConductor.lat,
                        selectedCoConductor.lng,
                        isRuralTerritory ? 'driving' : 'walking'
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-2 px-3 rounded-xl bg-violet-700 hover:bg-violet-800 text-white font-extrabold text-xs flex items-center justify-center gap-1.5"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      <span>Cómo llegar</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </>
                );
              })()}
            </div>
          )}

          {/* Tarjeta flotante al tocar un pin en el mapa */}
          {selectedPoint && (
            <div className="absolute bottom-16 left-3 right-3 sm:left-auto sm:right-4 sm:w-96 z-[1001] bg-white rounded-2xl shadow-2xl border-2 border-blue-900 p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span
                    className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-extrabold uppercase ${
                      selectedPoint.category === 'no_visitar'
                        ? 'bg-red-100 text-red-900'
                        : selectedPoint.status === 'atendido'
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-orange-100 text-orange-900'
                    }`}
                  >
                    {selectedPoint.category === 'no_visitar'
                      ? '🛑 NO VISITAR'
                      : selectedPoint.category === 'casa_rural'
                      ? '🏡 Casa Rural'
                      : '🏠 Casa No en Casa'}
                    {selectedPoint.shortCode
                      ? ` • #${selectedPoint.shortCode}`
                      : selectedPoint.blockCode
                      ? ` • Manzana ${selectedPoint.blockCode}`
                      : ''}
                  </span>
                  <h4 className="font-black text-base text-slate-900 mt-1">
                    {selectedPoint.label}
                  </h4>
                  {userGps && (
                    <div className="text-[11px] font-extrabold text-blue-700 mt-0.5">
                      📍 A{' '}
                      {formatDistanceLabel(
                        getDistanceMeters(userGps, [
                          selectedPoint.lat,
                          selectedPoint.lng,
                        ])
                      )}
                    </div>
                  )}
                  {selectedPoint.notes && (
                    <p className="text-xs text-slate-600 mt-0.5">
                      {selectedPoint.notes}
                    </p>
                  )}
                </div>
                <button
                  onClick={() => setSelectedPointId(null)}
                  className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <a
                href={getGoogleMapsNavigationUrl(
                  selectedPoint.lat,
                  selectedPoint.lng,
                  isRuralTerritory || selectedPoint.category === 'casa_rural'
                    ? 'driving'
                    : 'walking'
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-3 px-4 bg-blue-700 hover:bg-blue-800 text-white font-extrabold text-sm rounded-xl flex items-center justify-center gap-2 shadow-sm transition"
              >
                <Navigation className="w-4 h-4 text-amber-300" />
                Cómo llegar{' '}
                {isRuralTerritory || selectedPoint.category === 'casa_rural'
                  ? '(Auto)'
                  : '(Google Maps)'}
                <ExternalLink className="w-3.5 h-3.5" />
              </a>

              {(selectedPoint.category === 'no_en_casa' ||
                selectedPoint.category === 'casa_rural') && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  {selectedPoint.status === 'atendido' &&
                  selectedPoint.category === 'casa_rural' ? (
                    <button
                      onClick={() => {
                        onUpdateHouseStatus(selectedPoint.id, 'pendiente');
                        setSelectedPointId(null);
                      }}
                      className="py-2.5 px-3 bg-slate-700 hover:bg-slate-800 text-white font-extrabold text-xs sm:text-sm rounded-xl flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                      Reabrir
                    </button>
                  ) : (
                    <button
                      onClick={() => {
                        onUpdateHouseStatus(
                          selectedPoint.id,
                          'atendido',
                          'Se encontró a la persona y se predicó'
                        );
                        setSelectedPointId(null);
                      }}
                      className="py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs sm:text-sm rounded-xl flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      ¡Ya Atendió!
                    </button>
                  )}
                  <button
                    onClick={() => {
                      onUpdateHouseStatus(
                        selectedPoint.id,
                        'no_en_casa',
                        'Se volvió a tocar y no había nadie'
                      );
                      setSelectedPointId(null);
                    }}
                    className="py-2.5 px-3 bg-amber-500 hover:bg-amber-600 text-white font-extrabold text-xs sm:text-sm rounded-xl flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Clock className="w-4 h-4" />
                    No en casa
                  </button>
                </div>
              )}

              {selectedPoint.category !== 'no_visitar' &&
                selectedPoint.attempts.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {selectedPoint.attempts.slice(-4).map((att, idx) => (
                      <span
                        key={`${att.date}-${idx}`}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                          att.outcome === 'atendido'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-slate-100 text-slate-700 border-slate-200'
                        }`}
                      >
                        {att.date.slice(5).replace('-', '/')}
                        {att.timeOfDay ? ` · ${att.timeOfDay}` : ''}
                        {att.time ? ` (${att.time})` : ''}
                      </span>
                    ))}
                  </div>
                )}

              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 text-xs text-slate-500 flex-wrap">
                <span>
                  {selectedPoint.category === 'no_visitar'
                    ? 'Dirección permanente'
                    : `Intentos: ${selectedPoint.attempts.length}`}
                </span>
                <div className="flex items-center gap-2.5">
                  {onEditHousePoint && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setIsChangingEditBlock(false);
                          setEditingPointDraft({
                            id: selectedPoint.id,
                            label: selectedPoint.label,
                            notes: selectedPoint.notes || '',
                            category: selectedPoint.category,
                            blockId: selectedPoint.blockId,
                            blockCode: selectedPoint.blockCode,
                          });
                        }}
                        className="text-blue-700 hover:underline inline-flex items-center gap-1 font-bold cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMovingPointId(selectedPoint.id);
                          setMovingCoords([selectedPoint.lat, selectedPoint.lng]);
                          setSelectedPointId(null);
                        }}
                        className="text-amber-700 hover:underline inline-flex items-center gap-1 font-bold cursor-pointer"
                      >
                        <Move className="w-3.5 h-3.5" />
                        Mover pin
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => {
                      onDeleteHousePoint(selectedPoint.id);
                      setSelectedPointId(null);
                    }}
                    className="text-red-600 hover:underline inline-flex items-center gap-1 font-semibold cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Borrar
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* PANEL DEL CONDUCTOR: MANZANAS Y LISTAS SIMPLIFICADAS */}
      <div className="w-full lg:w-[400px] shrink-0 bg-white border-t-2 lg:border-t-0 lg:border-l-2 border-slate-200 flex flex-col lg:h-full lg:overflow-y-auto">
        <div className="p-4 space-y-5">
          {/* 1. Manzanas en píldoras compactas */}
          {territoryBlocks.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                  Manzanas (
                  {
                    territoryBlocks.filter((b) => b.status === 'completada')
                      .length
                  }
                  /{territoryBlocks.length})
                </h3>
                <span className="text-[11px] font-semibold text-slate-400">
                  Toque para marcar
                </span>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-3 gap-2">
                {territoryBlocks.map((block) => {
                  const isDone = block.status === 'completada';
                  return (
                    <button
                      key={block.id}
                      onClick={() =>
                        onUpdateBlockStatus(
                          block.id,
                          isDone ? 'pendiente' : 'completada',
                          activeSlot?.conductorName ||
                            activeTerritory.assignedToName
                        )
                      }
                      className={`py-2 px-2.5 rounded-xl border-2 font-black text-xs flex items-center justify-between gap-1 transition cursor-pointer ${
                        isDone
                          ? 'bg-emerald-600 border-emerald-700 text-white'
                          : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-blue-500'
                      }`}
                    >
                      <span>{block.code}</span>
                      <CheckCircle2
                        className={`w-4 h-4 shrink-0 ${
                          isDone ? 'text-white' : 'text-slate-300'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2A. Lista de Casas Rurales (para Rural y Mixto con casas rurales) */}
          {showRuralSection && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                  Casas Rurales ({visitedRuralHouses.length}/{ruralHouses.length}{' '}
                  visitadas)
                </h3>

                {ruralHouses.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const next = !sortRuralByDistance;
                        if (next && !userGps) {
                          startGpsTracking();
                        }
                        setSortRuralByDistance(next);
                      }}
                      className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1 cursor-pointer transition ${
                        sortRuralByDistance
                          ? 'bg-blue-700 text-white border-blue-800'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300'
                      }`}
                      title="Ordenar por distancia desde tu GPS actual"
                    >
                      <Crosshair className="w-3 h-3" />
                      <span>Más cercanas</span>
                    </button>

                    {ruralAutoRouteUrl && (
                      <a
                        href={ruralAutoRouteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2 py-1 rounded-lg text-[11px] font-extrabold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1"
                        title="Abrir ruta en auto en Google Maps (hasta 9 paradas más cercanas)"
                      >
                        <Car className="w-3 h-3" />
                        <span>Ruta en auto</span>
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setIsSelectingRuralRoute((v) => !v);
                        setRuralRouteLimitNotice(false);
                      }}
                      className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1 cursor-pointer transition ${
                        isSelectingRuralRoute
                          ? 'bg-indigo-700 text-white border-indigo-800'
                          : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-300'
                      }`}
                      title="Elegir casas específicas para armar tu ruta en auto"
                    >
                      <Route className="w-3 h-3" />
                      <span>Armar ruta</span>
                    </button>
                  </div>
                )}
              </div>

              {ruralHouses.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      {
                        key: 'pendientes',
                        label: `Por visitar (${pendingRuralHouses.length})`,
                      },
                      {
                        key: 'atendidas',
                        label: `Visitadas (${visitedRuralHouses.length})`,
                      },
                      {
                        key: 'todas',
                        label: `Todas (${ruralHouses.length})`,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setRuralFilter(tab.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border cursor-pointer transition ${
                        ruralFilter === tab.key
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              )}

              {isSelectingRuralRoute && (
                <div className="p-2.5 rounded-xl bg-indigo-50 border-2 border-indigo-300 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-black text-indigo-950">
                      Ruta personalizada: {selectedRuralRouteIds.length}/9
                      paradas
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsSelectingRuralRoute(false);
                        setRuralRouteLimitNotice(false);
                      }}
                      className="text-[11px] font-bold text-indigo-800 hover:underline cursor-pointer"
                    >
                      Listo
                    </button>
                  </div>
                  {ruralRouteLimitNotice && (
                    <div className="text-[11px] font-bold text-amber-800">
                      Google Maps admite hasta 9 paradas por ruta.
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    {ruralCustomRouteUrl ? (
                      <a
                        href={ruralCustomRouteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 py-1.5 px-3 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white font-extrabold text-xs text-center inline-flex items-center justify-center gap-1.5"
                      >
                        <Car className="w-3.5 h-3.5" />
                        Abrir ruta ({selectedRuralRouteIds.length})
                      </a>
                    ) : (
                      <span className="flex-1 text-[11px] text-indigo-800 font-semibold">
                        Toca casas de la lista o pines del mapa.
                      </span>
                    )}
                    {selectedRuralRouteIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRuralRouteIds([]);
                          setRuralRouteLimitNotice(false);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-indigo-200 text-indigo-900 font-bold text-xs cursor-pointer"
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>
              )}

              {ruralHouses.length === 0 ? (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-center text-sm text-slate-600">
                  No hay casas rurales registradas en {activeTerritory.name}.
                  Toca cualquier punto del mapa para marcar una.
                </div>
              ) : displayedRuralHouses.length === 0 ? (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-center text-xs text-slate-600">
                  No hay casas en esta vista. Cambia el filtro arriba o marca
                  una casa en el mapa.
                </div>
              ) : (
                <div className="space-y-2">
                  {displayedRuralHouses.map((pt, idx) => {
                    const distanceLabel = userGps
                      ? formatDistanceLabel(
                          getDistanceMeters(userGps, [pt.lat, pt.lng])
                        )
                      : '';
                    const lastAttempt = pt.attempts?.[pt.attempts.length - 1];
                    const isChecked = selectedRuralRouteIds.includes(pt.id);
                    const isVisited = pt.status === 'atendido';
                    const isNotAtHome = pt.status === 'no_en_casa';
                    return (
                      <div
                        key={pt.id}
                        onClick={() => {
                          if (isSelectingRuralRoute) {
                            toggleRuralRoutePoint(pt.id);
                            return;
                          }
                          setSelectedPointId(pt.id);
                          mapInstanceRef.current?.setView(
                            [pt.lat, pt.lng],
                            17
                          );
                        }}
                        className={`p-3 rounded-xl border-2 cursor-pointer transition space-y-2 ${
                          isSelectingRuralRoute && isChecked
                            ? 'bg-indigo-50 border-indigo-500'
                            : isVisited
                            ? 'bg-emerald-50/70 border-emerald-300'
                            : isNotAtHome
                            ? 'bg-amber-50 border-amber-400'
                            : 'bg-white border-slate-200 hover:border-blue-400'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2 min-w-0">
                            {isSelectingRuralRoute && (
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleRuralRoutePoint(pt.id)}
                                onClick={(e) => e.stopPropagation()}
                                className="mt-1 w-4 h-4 accent-indigo-700 cursor-pointer shrink-0"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[11px] font-black px-2 py-0.5 rounded bg-slate-800 text-white">
                                  #{pt.shortCode || pt.seqNumber || idx + 1}
                                </span>
                                <span
                                  className={`text-[11px] font-extrabold uppercase px-2 py-0.5 rounded ${
                                    isVisited
                                      ? 'bg-emerald-100 text-emerald-900'
                                      : isNotAtHome
                                      ? 'bg-amber-200 text-amber-950'
                                      : 'bg-blue-100 text-blue-900'
                                  }`}
                                >
                                  {isVisited
                                    ? '✅ Visitada'
                                    : isNotAtHome
                                    ? '🏠 No en casa'
                                    : '🏡 Pendiente'}
                                </span>
                              </div>
                              <div className="font-extrabold text-sm text-slate-900 mt-1">
                                {pt.label}
                              </div>
                              {(distanceLabel || lastAttempt?.timeOfDay) && (
                                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                  {distanceLabel && (
                                    <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-900 text-[10px] font-extrabold">
                                      📍 {distanceLabel}
                                    </span>
                                  )}
                                  {lastAttempt?.timeOfDay && (
                                    <span className="px-1.5 py-0.5 rounded bg-white text-slate-700 border border-slate-200 text-[10px] font-bold">
                                      Últ: {lastAttempt.timeOfDay}
                                    </span>
                                  )}
                                </div>
                              )}
                              {pt.notes && (
                                <div className="text-xs text-slate-600 mt-0.5">
                                  {pt.notes}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap">
                          <a
                            href={getGoogleMapsNavigationUrl(
                              pt.lat,
                              pt.lng,
                              'driving'
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="flex-1 min-w-[96px] py-1.5 px-2.5 bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs rounded-lg flex items-center justify-center gap-1"
                          >
                            <Navigation className="w-3.5 h-3.5" />
                            Cómo llegar
                          </a>
                          {isVisited ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateHouseStatus(pt.id, 'pendiente');
                              }}
                              className="py-1.5 px-2.5 bg-slate-700 hover:bg-slate-800 text-white font-bold text-xs rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Reabrir
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onUpdateHouseStatus(pt.id, 'atendido');
                                }}
                                className="py-1.5 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                                Atendido
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onUpdateHouseStatus(pt.id, 'no_en_casa');
                                }}
                                className="py-1.5 px-2.5 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-lg inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Clock className="w-3 h-3" />
                                No en casa
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 2B. Lista de casas "No en Casa" pendientes (Urbano / Mixto) */}
          {activeTerritory.type !== 'rural' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                Casas "No en Casa" ({pendingNotAtHome.length})
              </h3>

              {pendingNotAtHome.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !sortNotAtHomeByDistance;
                      if (next && !userGps) {
                        startGpsTracking();
                      }
                      setSortNotAtHomeByDistance(next);
                    }}
                    className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1 cursor-pointer transition ${
                      sortNotAtHomeByDistance
                        ? 'bg-blue-700 text-white border-blue-800'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300'
                    }`}
                    title="Ordenar por distancia desde tu GPS actual"
                  >
                    <Crosshair className="w-3 h-3" />
                    <span>Más cercanas</span>
                  </button>
                  {multiStopRouteUrl && (
                    <a
                      href={multiStopRouteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2 py-1 rounded-lg text-[11px] font-extrabold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1"
                      title="Abrir ruta a pie en Google Maps (hasta 9 paradas)"
                    >
                      <Route className="w-3 h-3" />
                      <span>Ruta a pie</span>
                    </a>
                  )}
                </div>
              )}
            </div>

            {pendingNotAtHome.length === 0 ? (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-center text-sm text-slate-600">
                No hay casas "No en casa" pendientes para{' '}
                {activeTerritory.name}.
              </div>
            ) : (
              <div className="space-y-2">
                {displayedPendingNotAtHome.map((pt) => {
                  const distanceLabel = userGps
                    ? formatDistanceLabel(
                        getDistanceMeters(userGps, [pt.lat, pt.lng])
                      )
                    : '';
                  const lastAttempt = pt.attempts?.[pt.attempts.length - 1];
                  return (
                    <div
                      key={pt.id}
                      onClick={() => {
                        setSelectedPointId(pt.id);
                        mapInstanceRef.current?.setView([pt.lat, pt.lng], 17);
                      }}
                      className="p-3 rounded-xl bg-amber-50/80 border-2 border-amber-300 hover:border-amber-500 cursor-pointer transition space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="inline-block text-xs font-black px-2 py-0.5 rounded bg-amber-500 text-white mr-1.5">
                            #{pt.shortCode || pt.blockCode || 'S/N'}
                          </span>
                          <span className="font-extrabold text-sm text-slate-900">
                            {pt.label}
                          </span>
                          {(distanceLabel || lastAttempt?.timeOfDay) && (
                            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                              {distanceLabel && (
                                <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-900 text-[10px] font-extrabold">
                                  📍 {distanceLabel}
                                </span>
                              )}
                              {lastAttempt?.timeOfDay && (
                                <span className="px-1.5 py-0.5 rounded bg-white text-slate-700 border border-amber-200 text-[10px] font-bold">
                                  Últ: {lastAttempt.timeOfDay}
                                </span>
                              )}
                            </div>
                          )}
                          {pt.notes && (
                            <div className="text-xs text-slate-600 mt-0.5">
                              {pt.notes}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <a
                          href={getGoogleMapsNavigationUrl(pt.lat, pt.lng)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="flex-1 py-2 px-2.5 bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs rounded-lg flex items-center justify-center gap-1"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          Cómo llegar (Maps)
                        </a>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateHouseStatus(pt.id, 'atendido');
                          }}
                          className="py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Ya atendió
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {/* 3. Direcciones "NO VISITAR" */}
          <div className="space-y-2 pt-2 border-t border-slate-200">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-red-700 flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5" />
              Direcciones "NO VISITAR" ({doNotCallList.length})
            </h3>
            {doNotCallList.length === 0 ? (
              <div className="text-xs text-slate-500">
                Ninguna dirección marcada como NO VISITAR en este territorio.
              </div>
            ) : (
              doNotCallList.map((w) => (
                <div
                  key={w.id}
                  onClick={() => {
                    setSelectedPointId(w.id);
                    mapInstanceRef.current?.setView([w.lat, w.lng], 17);
                  }}
                  className="p-2.5 rounded-xl bg-red-50 border border-red-300 text-red-950 text-xs cursor-pointer"
                >
                  <div className="font-extrabold">
                    🛑 NO VISITAR
                    {w.blockCode ? ` (Manzana ${w.blockCode})` : ''}: {w.label}
                  </div>
                  {w.notes && <div className="opacity-85 mt-0.5">{w.notes}</div>}
                </div>
              ))
            )}
          </div>

          {/* 4. Marcar Territorio Completado */}
          <div className="pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setShowReturnConfirmModal(true)}
              className="w-full py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow-md flex items-center justify-center gap-2 cursor-pointer transition"
            >
              <Check className="w-4 h-4 shrink-0" />
              <span>Marcar Territorio Completado</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
