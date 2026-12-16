import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Car,
  Check,
  CheckCircle2,
  Clock,
  Crosshair,
  Edit3,
  ExternalLink,
  HelpCircle,
  Home,
  Layers,
  MapPin,
  Maximize2,
  Minimize2,
  Move,
  Navigation,
  Radio,
  RotateCcw,
  Route,
  X,
} from 'lucide-react';
import {
  Block,
  ConductorLiveLocation,
  HousePoint,
  HousePointStatus,
  LatLngTuple,
  ScheduleSlot,
  Territory,
} from '../types/territory';
import {
  getDistanceMeters,
  getPolygonCentroid,
  isPointInPolygon,
} from '../services/kmlImporter';
import { compareBlockCodes } from '../services/mapGeometry';
import {
  findBlockForCoordinates,
  getSlotConductorLabel,
  getTerritoryAssignees,
} from '../services/storageAndSync';
import {
  formatDistanceLabel,
  getGoogleMapsMultiStopRouteUrl,
  getGoogleMapsNavigationUrl,
} from '../services/notificationHelper';
import { HelpCenterModal } from './HelpCenterModal';
import { TerriMapLogo } from './TerriMapLogo';
import { useLiveGps } from '../hooks/useLiveGps';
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
import { SyncStatusPill } from './SyncStatusPill';
import { OfflineDownloadButton } from './OfflineDownloadButton';

interface PublisherLightViewProps {
  slot?: ScheduleSlot | null;
  personalTerritoryId?: string | null;
  territories: Territory[];
  blocks: Block[];
  housePoints: HousePoint[];
  onAddNotAtHome: (point: {
    territoryId: string;
    blockId?: string;
    blockCode?: string;
    lat: number;
    lng: number;
    category?: 'no_en_casa' | 'casa_rural';
    initialStatus?: HousePointStatus;
    label: string;
    notes?: string;
  }) => void;
  onMarkHouseVisited: (pointId: string, newStatus: HousePointStatus) => void;
  onEditHousePoint?: (
    pointId: string,
    updates: {
      label?: string;
      notes?: string;
      lat?: number;
      lng?: number;
      blockId?: string;
      blockCode?: string;
    }
  ) => void;
  onForceSync?: () => Promise<void> | void;
  onExitPreview?: () => void;
}

function escapeHtmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const PublisherLightView: React.FC<PublisherLightViewProps> = ({
  slot,
  personalTerritoryId,
  territories,
  blocks,
  housePoints,
  onAddNotAtHome,
  onMarkHouseVisited,
  onEditHousePoint,
  onForceSync,
  onExitPreview,
}) => {
  const assignedTerritories = useMemo(() => {
    if (slot) {
      return territories.filter((t) => slot.territoryIds.includes(t.id));
    }
    if (personalTerritoryId) {
      const found = territories.find((t) => t.id === personalTerritoryId);
      return found ? [found] : [];
    }
    return [];
  }, [territories, slot, personalTerritoryId]);

  const [activeTerritoryId, setActiveTerritoryId] = useState<string>(
    assignedTerritories[0]?.id || ''
  );

  // Vista satelital por defecto
  const [mapStyle, setMapStyle] = useState<'satelite' | 'calles'>('satelite');
  const [isMapFullscreen, setIsMapFullscreen] = useState<boolean>(false);
  const [mapBearing, setMapBearing] = useState<number>(0);

  const activeTerritory = useMemo(
    () =>
      assignedTerritories.find((t) => t.id === activeTerritoryId) ||
      assignedTerritories[0],
    [assignedTerritories, activeTerritoryId]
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

  // Borrador al tocar el mapa (o usar GPS)
  const [formDraft, setFormDraft] = useState<{
    lat: number;
    lng: number;
    blockId?: string;
    blockCode?: string;
    category: 'no_en_casa' | 'casa_rural';
    initialStatus: HousePointStatus;
    previewCode: string;
    description: string;
  } | null>(null);

  const [isChangingBlock, setIsChangingBlock] = useState<boolean>(false);
  const [isHelpOpen, setIsHelpOpen] = useState<boolean>(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [sortByDistance, setSortByDistance] = useState<boolean>(false);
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
    blockId?: string;
    blockCode?: string;
  } | null>(null);
  const [isChangingEditBlock, setIsChangingEditBlock] =
    useState<boolean>(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const gpsLayerRef = useRef<GpsLayerHandle | null>(null);
  const conductorMarkersRef = useRef<Map<string, ConductorMarkerEntry>>(
    new Map()
  );
  const [selectedConductorId, setSelectedConductorId] = useState<string | null>(
    null
  );

  const assignedTerritoryIds = useMemo(
    () => assignedTerritories.map((t) => t.id),
    [assignedTerritories]
  );

  const { locations: activeConductors } = useActiveConductorLocations({
    enabled: Boolean(slot?.id || assignedTerritoryIds.length > 0),
    slotId: slot?.id ?? null,
    territoryIds: assignedTerritoryIds,
  });

  const selectedConductor = useMemo(
    () =>
      activeConductors.find((c) => c.conductorId === selectedConductorId) ||
      null,
    [activeConductors, selectedConductorId]
  );
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const activeTerritoryRef = useRef(activeTerritory);
  activeTerritoryRef.current = activeTerritory;
  const assignedTerritoriesRef = useRef(assignedTerritories);
  assignedTerritoriesRef.current = assignedTerritories;

  const {
    coords: userGps,
    heading: userHeading,
    accuracy: userAccuracy,
    startTracking: startGpsTracking,
    setManualCoords: setUserGpsManual,
  } = useLiveGps({
    autoStart: true,
    onFirstFix: (coords) => {
      if (!mapRef.current) return;
      const currentTerrId = activeTerritoryRef.current?.id || '';
      let matchedBlock = findBlockForCoordinates(
        blocksRef.current,
        currentTerrId,
        coords
      );

      if (!matchedBlock) {
        for (const t of assignedTerritoriesRef.current) {
          if (t.id === currentTerrId) continue;
          const b = findBlockForCoordinates(blocksRef.current, t.id, coords);
          if (b) {
            matchedBlock = b;
            setActiveTerritoryId(t.id);
            break;
          }
        }
      }

      if (matchedBlock && matchedBlock.polygon.length >= 3) {
        mapRef.current.fitBounds(L.latLngBounds(matchedBlock.polygon), {
          padding: [45, 45],
          maxZoom: 17,
        });
      } else {
        mapRef.current.setView(coords, 17);
      }
    },
  });

  const selectedPoint = useMemo(
    () => territoryPoints.find((p) => p.id === selectedPointId) || null,
    [territoryPoints, selectedPointId]
  );

  // Calcular código único previsto (ej. 1A-1, 1A-2)
  const computeNextShortCode = (blockCode?: string) => {
    const prefix = blockCode
      ? blockCode.toUpperCase()
      : `T${activeTerritory?.number ?? 1}`;
    const sameGroup = territoryPoints.filter(
      (p) =>
        (blockCode ? p.blockCode === blockCode : !p.blockCode) &&
        p.category !== 'no_visitar'
    );
    const maxSeq = sameGroup.reduce(
      (max, p, idx) => Math.max(max, p.seqNumber ?? idx + 1),
      0
    );
    return `${prefix}-${maxSeq + 1}`;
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
    window.scrollTo(0, 0);
  }, [activeTerritoryId]);

  useEffect(() => {
    setIsSelectingRuralRoute(false);
    setSelectedRuralRouteIds([]);
    setRuralRouteLimitNotice(false);
  }, [activeTerritory?.id]);

  useEffect(() => {
    const validIds = new Set(ruralHouses.map((p) => p.id));
    setSelectedRuralRouteIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [ruralHouses]);

  const openDraftAtCoordinates = (coords: LatLngTuple, explicitBlock?: Block) => {
    if (!activeTerritory) return;
    const matchedBlock =
      explicitBlock ||
      findBlockForCoordinates(blocks, activeTerritory.id, coords);
    const bCode = matchedBlock?.code;
    const defaultCategory: 'no_en_casa' | 'casa_rural' =
      activeTerritory.type === 'rural'
        ? 'casa_rural'
        : activeTerritory.type === 'mixto' && !matchedBlock
        ? 'casa_rural'
        : 'no_en_casa';
    setIsChangingBlock(false);
    setFormDraft({
      lat: Number(coords[0].toFixed(6)),
      lng: Number(coords[1].toFixed(6)),
      blockId: matchedBlock?.id,
      blockCode: bCode,
      category: defaultCategory,
      initialStatus:
        defaultCategory === 'casa_rural' ? 'pendiente' : 'no_en_casa',
      previewCode: computeNextShortCode(bCode),
      description: '',
    });
  };

  // Inicializar Mapa Grande con Satélite por defecto
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const center: LatLngTuple = activeTerritory?.polygon?.length
      ? getPolygonCentroid(activeTerritory.polygon)
      : [-34.612, -58.443];

    const map = L.map(mapContainerRef.current, {
      center,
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

    const tile = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 19,
        maxNativeZoom: 17,
        attribution: '© Esri Satellite',
      }
    ).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    tileLayerRef.current = tile;
    layerGroupRef.current = group;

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
      removeConductorLocationsFromMap(map, conductorMarkersRef);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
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
  }, [isMapFullscreen]);

  useEffect(() => {
    if (!isMapFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !formDraft &&
        !editingPointDraft &&
        !isHelpOpen
      ) {
        setIsMapFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMapFullscreen, formDraft, editingPointDraft, isHelpOpen]);

  // Alternar entre Satélite y Calles
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !tileLayerRef.current) return;

    map.removeLayer(tileLayerRef.current);

    const nextTile =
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

    nextTile.addTo(map);
    tileLayerRef.current = nextTile;
  }, [mapStyle]);

  // Ajustar vista al territorio activo
  useEffect(() => {
    if (!mapRef.current || !activeTerritory?.polygon?.length) return;
    mapRef.current.setBearing?.(0);
    setMapBearing(0);
    const bounds = L.latLngBounds(activeTerritory.polygon);
    mapRef.current.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
  }, [activeTerritory?.id]);

  // PRIORIDAD #1: Tocar cualquier parte del mapa abre inmediatamente el registro de "No en casa" (o mueve pin activo)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const onClick = (e: L.LeafletMouseEvent) => {
      if (movingPointId) {
        setMovingCoords([e.latlng.lat, e.latlng.lng]);
        return;
      }
      openDraftAtCoordinates([e.latlng.lat, e.latlng.lng]);
    };

    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [activeTerritory, blocks, territoryPoints, movingPointId]);

  // Dibujar manzanas e iconos circulares pequeños (22x22px) con número único
  useEffect(() => {
    const group = layerGroupRef.current;
    if (!group || !activeTerritory) return;

    group.clearLayers();

    if (activeTerritory.polygon.length >= 3) {
      L.polygon(activeTerritory.polygon, {
        color: '#60a5fa',
        weight: 2.5,
        dashArray: '6, 6',
        fillOpacity: 0.02,
        interactive: false,
      }).addTo(group);
    }

    territoryBlocks.forEach((b) => {
      if (b.polygon.length < 3) return;
      const isDone = b.status === 'completada';
      const poly = L.polygon(b.polygon, {
        color: isDone ? '#34d399' : '#60a5fa',
        weight: 2.5,
        fillColor: isDone ? '#10b981' : '#3b82f6',
        fillOpacity: 0.14,
      }).addTo(group);

      // Tocar dentro de una manzana coloca el "No en casa" directamente en ese punto exacto
      poly.on('click', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        if (movingPointId) {
          setMovingCoords([e.latlng.lat, e.latlng.lng]);
          return;
        }
        openDraftAtCoordinates([e.latlng.lat, e.latlng.lng], b);
      });

      const centroid = getPolygonCentroid(b.polygon);
      const safeCode = b.code
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const labelIcon = L.divIcon({
        className: 'custom-block-label',
        html: `<div style="transform:translate(-50%,-50%);white-space:nowrap;display:inline-flex;align-items:center;gap:3px;background:${
          isDone ? 'rgba(5,150,105,0.9)' : 'rgba(30,64,175,0.9)'
        };color:#fff;padding:2px 7px;border-radius:999px;font-weight:900;font-size:11px;border:1.5px solid #fff;box-shadow:0 2px 5px rgba(0,0,0,0.5);">
          ${safeCode}${isDone ? ' ✓' : ''}
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker(centroid, { icon: labelIcon, interactive: false }).addTo(group);
    });

    // Iconos circulares pequeños (22x22px) para que no se encimen aunque haya muchos
    territoryPoints.forEach((pt, idx) => {
      const isRuralPin = isRuralTerritory || pt.category === 'casa_rural';
      if (pt.status === 'atendido' && !isRuralPin) return;

      const isNoVisitar = pt.category === 'no_visitar';
      const bg = isNoVisitar
        ? '#dc2626'
        : pt.status === 'atendido'
        ? '#16a34a'
        : isRuralPin && pt.status === 'pendiente'
        ? '#2563eb'
        : '#f97316';
      const displayNum = isNoVisitar
        ? '!'
        : pt.status === 'atendido'
        ? '✓'
        : String(pt.seqNumber ?? idx + 1);
      const isMovingThis = pt.id === movingPointId;
      const isInRoute =
        isSelectingRuralRoute && selectedRuralRouteIds.includes(pt.id);
      const isSelected = pt.id === selectedPointId;
      const ringStyle = isMovingThis
        ? 'box-shadow:0 0 0 4px #38bdf8,0 4px 12px rgba(0,0,0,0.7);transform:scale(1.2);'
        : isInRoute
        ? 'box-shadow:0 0 0 4px #4f46e5,0 3px 10px rgba(0,0,0,0.65);transform:scale(1.18);'
        : isSelected
        ? 'box-shadow:0 0 0 3px #fde047,0 2px 8px rgba(0,0,0,0.6);'
        : 'box-shadow:0 2px 6px rgba(0,0,0,0.6);';

      const pinIcon = L.divIcon({
        className: 'custom-house-pin',
        html: `<div title="${escapeHtmlAttr(
          `${pt.shortCode || ''} ${pt.label}`.trim()
        )}" style="width:22px;height:22px;border-radius:999px;background:${bg};color:#ffffff;border:2px solid #ffffff;font-weight:900;font-size:11px;display:flex;align-items:center;justify-content:center;${ringStyle}cursor:${
          isMovingThis ? 'grab' : 'pointer'
        };">
          ${displayNum}
        </div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });

      const coords: LatLngTuple =
        isMovingThis && movingCoords ? movingCoords : [pt.lat, pt.lng];
      const m = L.marker(coords, {
        icon: pinIcon,
        draggable: isMovingThis,
      }).addTo(group);
      if (isMovingThis) {
        m.on('dragend', () => {
          const pos = m.getLatLng();
          setMovingCoords([pos.lat, pos.lng]);
        });
      } else {
        m.on('click', (e: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(e);
          if (movingPointId) return;
          if (isSelectingRuralRoute && !isNoVisitar && isRuralPin) {
            toggleRuralRoutePoint(pt.id);
            return;
          }
          setSelectedPointId(pt.id);
        });
      }
    });

  }, [
    activeTerritory,
    territoryBlocks,
    territoryPoints,
    movingPointId,
    movingCoords,
    isRuralTerritory,
    isSelectingRuralRoute,
    selectedRuralRouteIds,
    selectedPointId,
  ]);

  // Marcador azul GPS en vivo con haz de dirección (sin redibujar los polígonos)
  useEffect(() => {
    syncGpsMarkerOnMap(
      mapRef.current,
      gpsLayerRef,
      userGps,
      userHeading,
      userAccuracy
    );
  }, [userGps, userHeading, userAccuracy]);

  // Marcadores en vivo del conductor o conductores asignados
  useEffect(() => {
    syncConductorLocationsOnMap(
      mapRef.current,
      conductorMarkersRef,
      activeConductors,
      (loc: ConductorLiveLocation) => {
        setSelectedPointId(null);
        setSelectedConductorId(loc.conductorId);
        mapRef.current?.setView([loc.lat, loc.lng], 17, { animate: true });
      }
    );
  }, [activeConductors]);

  const handleUseMyCurrentGps = () => {
    if (!activeTerritory) return;
    startGpsTracking();

    const centerOnCoords = (coords: LatLngTuple) => {
      setUserGpsManual(coords);
      mapRef.current?.setView(coords, 17);
      openDraftAtCoordinates(coords);
    };

    if (userGps) {
      centerOnCoords(userGps);
      return;
    }

    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const coords: LatLngTuple = [
            pos.coords.latitude,
            pos.coords.longitude,
          ];
          centerOnCoords(coords);
        },
        () => {
          const center = mapRef.current
            ? ([
                mapRef.current.getCenter().lat,
                mapRef.current.getCenter().lng,
              ] as LatLngTuple)
            : getPolygonCentroid(activeTerritory.polygon);
          openDraftAtCoordinates(center);
        },
        { enableHighAccuracy: true, timeout: 5000 }
      );
    } else {
      const center = mapRef.current
        ? ([
            mapRef.current.getCenter().lat,
            mapRef.current.getCenter().lng,
          ] as LatLngTuple)
        : getPolygonCentroid(activeTerritory.polygon);
      openDraftAtCoordinates(center);
    }
  };

  const displayedPendingNotAtHome = useMemo(() => {
    if (!sortByDistance || !userGps) return pendingNotAtHome;
    return [...pendingNotAtHome].sort(
      (a, b) =>
        getDistanceMeters(userGps, [a.lat, a.lng]) -
        getDistanceMeters(userGps, [b.lat, b.lng])
    );
  }, [pendingNotAtHome, sortByDistance, userGps]);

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
      blockId: editingPointDraft.blockId,
      blockCode: editingPointDraft.blockCode,
    });
    setSavedToast('✅ Cambios guardados en la casa');
    setTimeout(() => setSavedToast(null), 3500);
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
    setSavedToast('✅ Posición del pin actualizada');
    setTimeout(() => setSavedToast(null), 3500);
    setSelectedPointId(movingPointId);
    setMovingPointId(null);
    setMovingCoords(null);
  };

  const handleSaveNotAtHome = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formDraft || !activeTerritory) return;

    const label =
      formDraft.description.trim() ||
      (formDraft.category === 'casa_rural'
        ? 'Casa Rural (Pin GPS)'
        : 'Casa sin número');

    onAddNotAtHome({
      territoryId: activeTerritory.id,
      blockId: formDraft.blockId,
      blockCode: formDraft.blockCode,
      lat: formDraft.lat,
      lng: formDraft.lng,
      category: formDraft.category,
      initialStatus:
        formDraft.category === 'casa_rural'
          ? formDraft.initialStatus
          : undefined,
      label,
    });

    setSavedToast(
      `✅ Guardado ${formDraft.previewCode}: "${label}"`
    );
    setFormDraft(null);
    setIsChangingBlock(false);
    setTimeout(() => setSavedToast(null), 4000);
  };

  if (!activeTerritory) {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-4">
        <div className="bg-slate-800 border border-slate-700 rounded-3xl p-6 sm:p-8 max-w-md w-full text-center space-y-4 shadow-2xl">
          <TerriMapLogo className="w-12 h-12 mx-auto" />
          <h1 className="text-xl font-black">
            No hay territorio disponible para este enlace
          </h1>
          <p className="text-sm text-slate-300">
            Solicita al conductor del grupo que te comparta el enlace actualizado.
          </p>
          {onExitPreview && (
            <button
              type="button"
              onClick={onExitPreview}
              className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm cursor-pointer"
            >
              Volver
            </button>
          )}
        </div>
      </div>
    );
  }

  const normalizedBearing = ((mapBearing % 360) + 360) % 360;
  const isMapRotated = normalizedBearing > 2 && normalizedBearing < 358;

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      {/* Encabezado compacto */}
      <header className="bg-slate-900 text-white px-3.5 py-2.5 flex items-center justify-between gap-2 shadow-md">
        <div className="flex items-center gap-2.5 min-w-0">
          <TerriMapLogo className="w-8 h-8 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300 truncate">
              {slot
                ? `${slot.dayOfWeek || slot.dayName} (${slot.time} hs) • Conductor: ${getSlotConductorLabel(slot)}`
                : (() => {
                    const assignees = activeTerritory
                      ? getTerritoryAssignees(activeTerritory)
                      : [];
                    const names = assignees.map((a) => a.name).filter(Boolean);
                    return names.length > 0
                      ? `Territorio Personal • ${names.join(' / ')}`
                      : 'Territorio Personal • Mapa para Publicadores';
                  })()}
            </div>
            <div className="font-black text-sm sm:text-base truncate">
              {isRuralTerritory
                ? `${activeTerritory?.name} — Casas rurales (toca una casa o el mapa para marcar)`
                : `${activeTerritory?.name} — Toque la casa en el mapa para anotar "No en casa"`}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <SyncStatusPill compact onForceSync={onForceSync} />

          <OfflineDownloadButton
            territories={[activeTerritory]}
            variant="compact"
          />

          <button
            type="button"
            onClick={() => setIsHelpOpen(true)}
            className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 inline-flex items-center justify-center cursor-pointer transition shrink-0"
            title="Ayuda"
            aria-label="Abrir Ayuda"
          >
            <HelpCircle className="w-4 h-4 text-amber-300" />
          </button>

          <button
            onClick={() =>
              setMapStyle(mapStyle === 'satelite' ? 'calles' : 'satelite')
            }
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs flex items-center gap-1 cursor-pointer border border-slate-700"
          >
            <Layers className="w-3.5 h-3.5 text-amber-300" />
            {mapStyle === 'satelite' ? '🗺️ Calles' : '🛰️ Satélite'}
          </button>

          {onExitPreview && (
            <button
              onClick={onExitPreview}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold cursor-pointer"
            >
              Salir
            </button>
          )}
        </div>
      </header>

      {/* Selector de territorio si la salida tiene más de uno */}
      {assignedTerritories.length > 1 && (
        <div className="bg-blue-50/95 border-b border-blue-200 px-3 py-2 flex items-center gap-2 overflow-x-auto">
          <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 text-white font-black text-[11px] uppercase tracking-wide shadow-2xs">
            <Layers className="w-3.5 h-3.5 shrink-0" />
            <span>{assignedTerritories.length} mapas</span>
          </span>
          <div className="flex items-center gap-1.5 min-w-0">
            {assignedTerritories.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveTerritoryId(t.id);
                  setSelectedPointId(null);
                  setFormDraft(null);
                  setIsChangingBlock(false);
                }}
                className={`shrink-0 py-1.5 px-3 rounded-xl font-extrabold text-xs border-2 cursor-pointer transition ${
                  activeTerritory?.id === t.id
                    ? 'bg-blue-700 text-white border-blue-800 shadow-sm'
                    : 'bg-white text-slate-800 border-blue-300 hover:bg-blue-100/70'
                }`}
              >
                {t.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {savedToast && (
        <div className="bg-emerald-600 text-white px-4 py-2.5 font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{savedToast}</span>
        </div>
      )}

      {/* 1. MAPA SATELITAL GRANDE (70vh) — TOCAR EL MAPA ES LA PRIORIDAD */}
      <div
        className={
          isMapFullscreen
            ? 'fixed inset-0 z-[1500] h-[100dvh] w-screen bg-slate-900'
            : 'relative w-full h-[68vh] sm:h-[72vh] bg-slate-900'
        }
      >
        {/* Cinta superior flotante indicando que tocar el mapa anota directamente */}
        <div className="absolute top-2.5 left-2.5 right-3 z-[1000] pointer-events-none flex justify-between items-center gap-2">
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
            <div className="bg-indigo-700/95 backdrop-blur-xs text-white px-3 py-1.5 rounded-xl text-xs font-extrabold shadow-lg border border-white/25 flex items-center gap-1.5 min-w-0">
              <Route className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              <span className="truncate">
                Toca pines o casas para armar ruta (
                {selectedRuralRouteIds.length}/9)
              </span>
            </div>
          ) : (
            <div className="bg-slate-900/85 backdrop-blur-xs text-white px-3 py-1.5 rounded-xl text-xs font-extrabold shadow-lg border border-slate-700 flex items-center gap-1.5 min-w-0">
              <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">
                {isRuralTerritory
                  ? 'Toque en el mapa para marcar una nueva casa rural'
                  : 'Toque directamente sobre la casa en el mapa para anotar "No en casa"'}
              </span>
            </div>
          )}

          <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
            {isMapRotated && (
              <button
                type="button"
                onClick={() => {
                  mapRef.current?.setBearing(0);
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

            {isMapFullscreen && (
              <button
                type="button"
                onClick={() =>
                  setMapStyle(mapStyle === 'satelite' ? 'calles' : 'satelite')
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-950 text-white font-bold text-xs shadow-lg border border-white/20 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-amber-300" />
                <span>{mapStyle === 'satelite' ? '🗺️ Calles' : '🛰️ Satélite'}</span>
              </button>
            )}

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

        {isMapFullscreen && savedToast && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-[1002] bg-emerald-600 text-white px-4 py-2 rounded-xl font-extrabold text-xs sm:text-sm flex items-center gap-2 shadow-xl border border-white/30 max-w-[90vw]">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate">{savedToast}</span>
          </div>
        )}

        <div ref={mapContainerRef} className="w-full h-full z-0" />

        {/* Botón auxiliar flotante abajo para usar GPS actual */}
        <div className="absolute bottom-3 left-3 right-3 z-[1000] flex items-center justify-between gap-2 pointer-events-none">
          <button
            type="button"
            onClick={handleUseMyCurrentGps}
            className="pointer-events-auto py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs sm:text-sm shadow-xl flex items-center gap-2 cursor-pointer border-2 border-white"
          >
            <Crosshair className="w-4 h-4" />
            <span>
              {isRuralTerritory
                ? 'Marcar casa rural en mi GPS'
                : 'Anotar en mi ubicación GPS actual'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              startGpsTracking();
              if (userGps && mapRef.current) {
                mapRef.current.setView(userGps, 17);
              }
            }}
            title="Centrar en mi ubicación GPS"
            className="pointer-events-auto py-2.5 px-3 rounded-xl bg-white/95 hover:bg-white text-blue-900 font-extrabold text-xs shadow-xl border-2 border-blue-600 flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Crosshair className="w-4 h-4 text-blue-700" />
            <span>Mi GPS</span>
          </button>
        </div>

        {/* Botón rápido para saltar al conductor en vivo */}
        {activeConductors.length > 0 && (
          <div className="absolute top-14 right-3 z-[1000] pointer-events-none">
            <button
              type="button"
              onClick={() => {
                const target =
                  selectedConductor || activeConductors[0];
                if (!target) return;
                setSelectedPointId(null);
                setSelectedConductorId(target.conductorId);
                mapRef.current?.setView([target.lat, target.lng], 17, {
                  animate: true,
                });
              }}
              className="pointer-events-auto py-1.5 px-3 rounded-xl bg-violet-700 hover:bg-violet-800 text-white font-extrabold text-xs shadow-xl border-2 border-white flex items-center gap-1.5 cursor-pointer"
              title="Ver ubicación en vivo del conductor"
            >
              <Radio className="w-3.5 h-3.5 animate-pulse text-emerald-300 shrink-0" />
              <span>
                {activeConductors.length === 1
                  ? 'Conductor en vivo'
                  : `Conductores (${activeConductors.length})`}
              </span>
            </button>
          </div>
        )}

        {/* Tarjeta flotante del conductor seleccionado */}
        {selectedConductor && !selectedPoint && (
          <div className="absolute bottom-16 left-3 right-3 sm:left-auto sm:right-3 sm:w-84 z-[1001] bg-white rounded-2xl shadow-2xl border-2 border-violet-600 p-4 space-y-2.5">
            {(() => {
              const freshness = getLocationFreshness(
                selectedConductor.updatedAt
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
                      <div className="font-black text-base text-slate-900 mt-1 truncate">
                        {selectedConductor.conductorName}
                      </div>
                      {userGps && (
                        <div className="text-xs font-extrabold text-violet-700 mt-0.5">
                          📍 A{' '}
                          {formatDistanceLabel(
                            getDistanceMeters(userGps, [
                              selectedConductor.lat,
                              selectedConductor.lng,
                            ])
                          )}
                        </div>
                      )}
                      {selectedConductor.territoryName && (
                        <div className="text-[11px] font-semibold text-slate-600">
                          {selectedConductor.territoryName}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedConductorId(null)}
                      className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                  <a
                    href={getGoogleMapsNavigationUrl(
                      selectedConductor.lat,
                      selectedConductor.lng,
                      isRuralTerritory ? 'driving' : 'walking'
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-2.5 px-3 bg-violet-700 hover:bg-violet-800 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    <span>Cómo llegar hasta el conductor</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </>
              );
            })()}
          </div>
        )}

        {/* Detalle flotante si tocó un pin existente en el mapa */}
        {selectedPoint && (
          <div className="absolute bottom-16 left-3 right-3 sm:left-auto sm:right-3 sm:w-88 z-[1000] bg-white rounded-2xl shadow-2xl border-2 border-amber-500 p-4 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="inline-block text-xs font-black uppercase px-2 py-0.5 rounded bg-amber-200 text-amber-950">
                  {selectedPoint.category === 'no_visitar'
                    ? `🛑 NO VISITAR (${selectedPoint.shortCode || 'NV'})`
                    : selectedPoint.category === 'casa_rural'
                    ? `🏡 Casa Rural #${selectedPoint.shortCode || selectedPoint.seqNumber || 1}`
                    : `🏠 Casa #${selectedPoint.shortCode || selectedPoint.seqNumber || 1}`}
                </span>
                <div className="font-black text-sm sm:text-base text-slate-900 mt-1">
                  {selectedPoint.label}
                </div>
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
                  <div className="text-xs text-slate-600">
                    {selectedPoint.notes}
                  </div>
                )}
              </div>
              <button
                onClick={() => setSelectedPointId(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {selectedPoint.category !== 'no_visitar' && (
              <>
                {selectedPoint.attempts.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {selectedPoint.attempts.slice(-4).map((att, idx) => (
                      <span
                        key={`${att.date}-${idx}`}
                        className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200"
                      >
                        {att.date.slice(5).replace('-', '/')}
                        {att.timeOfDay ? ` · ${att.timeOfDay}` : ''}
                        {att.time ? ` (${att.time})` : ''}
                      </span>
                    ))}
                  </div>
                )}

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
                  className="w-full py-2.5 px-3 bg-blue-700 hover:bg-blue-800 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-1"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  Cómo llegar{' '}
                  {isRuralTerritory || selectedPoint.category === 'casa_rural'
                    ? '(Auto)'
                    : ''}
                  <ExternalLink className="w-3 h-3" />
                </a>

                <div className="grid grid-cols-2 gap-2">
                  {selectedPoint.status === 'atendido' &&
                  selectedPoint.category === 'casa_rural' ? (
                    <button
                      onClick={() => {
                        onMarkHouseVisited(selectedPoint.id, 'pendiente');
                        setSelectedPointId(null);
                      }}
                      className="py-2 px-3 bg-slate-700 hover:bg-slate-800 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reabrir
                    </button>
                  ) : (
                    <button
                      onClick={() => {
                        onMarkHouseVisited(selectedPoint.id, 'atendido');
                        setSelectedPointId(null);
                        setSavedToast(
                          `✅ Casa ${selectedPoint.shortCode || ''} marcada como atendida`
                        );
                        setTimeout(() => setSavedToast(null), 3500);
                      }}
                      className="py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      ¡Ya atendieron!
                    </button>
                  )}

                  <button
                    onClick={() => {
                      onMarkHouseVisited(selectedPoint.id, 'no_en_casa');
                      setSelectedPointId(null);
                      setSavedToast(
                        `🏠 Casa ${selectedPoint.shortCode || ''} marcada "No en casa"`
                      );
                      setTimeout(() => setSavedToast(null), 3500);
                    }}
                    className="py-2 px-3 bg-amber-500 hover:bg-amber-600 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    No en casa
                  </button>
                </div>

                {onEditHousePoint && (
                  <div className="flex items-center justify-end gap-3 pt-1 border-t border-slate-100 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setIsChangingEditBlock(false);
                        setEditingPointDraft({
                          id: selectedPoint.id,
                          label: selectedPoint.label,
                          notes: selectedPoint.notes || '',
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
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* 2. LISTAS DE CASAS RURALES Y "NO EN CASA" PENDIENTES */}
      <div className="max-w-3xl w-full mx-auto p-3.5 space-y-5">
        {showRuralSection && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                <Home className="w-4 h-4 text-blue-700" />
                Casas Rurales en {activeTerritory?.name} (
                {visitedRuralHouses.length}/{ruralHouses.length} visitadas)
              </h2>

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
                        : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                    }`}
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
                        : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-200'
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
                    Ruta personalizada: {selectedRuralRouteIds.length}/9 paradas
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
              <div className="bg-white rounded-xl border border-slate-200 p-3 text-center text-xs text-slate-500">
                No hay casas rurales registradas en este territorio. Toque
                cualquier punto del mapa satelital arriba para marcar una.
              </div>
            ) : displayedRuralHouses.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-3 text-center text-xs text-slate-500">
                No hay casas en esta vista. Cambia el filtro arriba.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {displayedRuralHouses.map((pt, idx) => {
                  const code =
                    pt.shortCode ||
                    `T${activeTerritory?.number ?? 1}-${pt.seqNumber ?? idx + 1}`;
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
                        mapRef.current?.setView([pt.lat, pt.lng], 17);
                      }}
                      className={`p-2.5 rounded-xl border-2 cursor-pointer shadow-2xs space-y-2 ${
                        isSelectingRuralRoute && isChecked
                          ? 'bg-indigo-50 border-indigo-500'
                          : isVisited
                          ? 'bg-emerald-50/70 border-emerald-300'
                          : isNotAtHome
                          ? 'bg-amber-50 border-amber-400'
                          : 'bg-white hover:bg-blue-50/40 border-slate-200'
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
                              <span className="px-2 py-0.5 rounded-md bg-slate-800 text-white font-black text-[11px]">
                                {code}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase ${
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
                            <div className="text-xs font-bold text-slate-900 mt-1">
                              {pt.label}
                            </div>
                            {(distanceLabel || lastAttempt?.timeOfDay) && (
                              <div className="flex items-center gap-1 text-[10px] font-bold text-slate-500 mt-0.5">
                                {distanceLabel && (
                                  <span className="text-blue-700">
                                    📍 {distanceLabel}
                                  </span>
                                )}
                                {distanceLabel && lastAttempt?.timeOfDay && (
                                  <span>·</span>
                                )}
                                {lastAttempt?.timeOfDay && (
                                  <span>Últ: {lastAttempt.timeOfDay}</span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <a
                          href={getGoogleMapsNavigationUrl(
                            pt.lat,
                            pt.lng,
                            'driving'
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="flex-1 py-1.5 px-2 rounded-lg bg-blue-700 text-white font-extrabold text-[11px] text-center"
                        >
                          Ir (Auto)
                        </a>
                        {isVisited ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onMarkHouseVisited(pt.id, 'pendiente');
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-700 text-white font-extrabold text-[11px] cursor-pointer"
                          >
                            Reabrir
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkHouseVisited(pt.id, 'atendido');
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-extrabold text-[11px] cursor-pointer"
                            >
                              ✓ Atendido
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkHouseVisited(pt.id, 'no_en_casa');
                              }}
                              className="px-2 py-1.5 rounded-lg bg-amber-500 text-white font-extrabold text-[11px] cursor-pointer"
                            >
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

        {!isRuralTerritory && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                <Home className="w-4 h-4 text-amber-600" />
                Casas "No en casa" en {activeTerritory?.name} (
                {pendingNotAtHome.length})
              </h2>

              {pendingNotAtHome.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !sortByDistance;
                      if (next && !userGps) {
                        startGpsTracking();
                      }
                      setSortByDistance(next);
                    }}
                    className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1 cursor-pointer transition ${
                      sortByDistance
                        ? 'bg-blue-700 text-white border-blue-800'
                        : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                    }`}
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
                    >
                      <Route className="w-3 h-3" />
                      <span>Ruta a pie</span>
                    </a>
                  )}
                </div>
              )}
            </div>

            {pendingNotAtHome.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-3 text-center text-xs text-slate-500">
                No hay casas "No en casa" pendientes en este territorio. Toque
                cualquier casa en el mapa satelital arriba para agregar una.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {displayedPendingNotAtHome.map((pt, idx) => {
              const code =
                pt.shortCode ||
                `${pt.blockCode || `T${activeTerritory?.number ?? 1}`}-${
                  pt.seqNumber ?? idx + 1
                }`;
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
                    mapRef.current?.setView([pt.lat, pt.lng], 17);
                  }}
                  className="p-2.5 rounded-xl bg-white hover:bg-amber-50 border border-slate-200 flex items-center justify-between gap-2 cursor-pointer shadow-2xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="shrink-0 px-2 py-1 rounded-lg bg-amber-500 text-white font-black text-xs">
                      {code}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">
                        {pt.label}
                      </div>
                      {(distanceLabel || lastAttempt?.timeOfDay) && (
                        <div className="flex items-center gap-1 text-[10px] font-bold text-slate-500">
                          {distanceLabel && (
                            <span className="text-blue-700">
                              {distanceLabel}
                            </span>
                          )}
                          {distanceLabel && lastAttempt?.timeOfDay && (
                            <span>·</span>
                          )}
                          {lastAttempt?.timeOfDay && (
                            <span>Últ: {lastAttempt.timeOfDay}</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={getGoogleMapsNavigationUrl(pt.lat, pt.lng)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="px-2 py-1 rounded-lg bg-blue-100 text-blue-900 font-extrabold text-[11px]"
                    >
                      Ir
                    </a>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onMarkHouseVisited(pt.id, 'atendido');
                      }}
                      className="px-2 py-1 rounded-lg bg-emerald-600 text-white font-extrabold text-[11px] cursor-pointer"
                    >
                      ✓
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
          </div>
        )}
      </div>

      {/* MODAL PARA GUARDAR EL "NO EN CASA" O CASA RURAL AL TOCAR EL MAPA */}
      {formDraft && (
        <div className="fixed inset-0 z-[2000] bg-slate-900/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveNotAtHome}
            className={`bg-white rounded-t-3xl sm:rounded-2xl max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl border-t-4 ${
              formDraft.category === 'casa_rural'
                ? 'border-blue-700'
                : 'border-amber-500'
            }`}
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`px-3 py-1.5 rounded-xl text-white font-black text-sm ${
                    formDraft.category === 'casa_rural'
                      ? 'bg-blue-700'
                      : 'bg-amber-500'
                  }`}
                >
                  #{formDraft.previewCode}
                </span>
                <div>
                  <span
                    className={`text-[11px] font-extrabold uppercase block ${
                      formDraft.category === 'casa_rural'
                        ? 'text-blue-800'
                        : 'text-amber-800'
                    }`}
                  >
                    {formDraft.category === 'casa_rural'
                      ? 'Nueva Casa Rural'
                      : 'Nuevo "No en Casa"'}
                  </span>
                  <div className="flex items-center gap-2 mt-0.5">
                    <h2 className="text-lg font-black text-slate-900 leading-tight">
                      {formDraft.blockCode
                        ? `Manzana ${formDraft.blockCode}`
                        : activeTerritory?.name}
                    </h2>
                    {territoryBlocks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setIsChangingBlock(!isChangingBlock)}
                        className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-blue-700 font-extrabold text-xs cursor-pointer border border-slate-300 transition"
                      >
                        {isChangingBlock ? 'Cerrar' : 'Cambiar'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setFormDraft(null);
                  setIsChangingBlock(false);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            {activeTerritory?.type === 'mixto' && (
              <div>
                <label className="block text-xs font-extrabold uppercase text-slate-600 mb-1.5">
                  Tipo de ubicación:
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setFormDraft({
                        ...formDraft,
                        category: 'no_en_casa',
                        initialStatus: 'no_en_casa',
                      })
                    }
                    className={`p-2 rounded-xl border-2 font-extrabold text-xs cursor-pointer ${
                      formDraft.category === 'no_en_casa'
                        ? 'bg-amber-500 text-white border-amber-600'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🏠 No en Casa
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setFormDraft({
                        ...formDraft,
                        category: 'casa_rural',
                        initialStatus: 'pendiente',
                      })
                    }
                    className={`p-2 rounded-xl border-2 font-extrabold text-xs cursor-pointer ${
                      formDraft.category === 'casa_rural'
                        ? 'bg-blue-700 text-white border-blue-800'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    🏡 Casa Rural
                  </button>
                </div>
              </div>
            )}

            {formDraft.category === 'casa_rural' && (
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
                        setFormDraft({
                          ...formDraft,
                          initialStatus: st.key,
                        })
                      }
                      className={`p-2 rounded-xl border-2 font-extrabold text-[11px] text-center cursor-pointer ${
                        formDraft.initialStatus === st.key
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

            {/* Selector de manzana solo visible al pulsar 'Cambiar' */}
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
                        setFormDraft({
                          ...formDraft,
                          blockId: b.id,
                          blockCode: b.code,
                          previewCode: computeNextShortCode(b.code),
                        });
                        setIsChangingBlock(false);
                      }}
                      className={`px-3 py-1 rounded-lg font-extrabold text-xs border cursor-pointer ${
                        formDraft.blockCode === b.code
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
              <label className="block text-xs font-extrabold uppercase text-slate-700 mb-1">
                Descripción de la casa:
              </label>
              <input
                type="text"
                autoFocus
                value={formDraft.description}
                onChange={(e) =>
                  setFormDraft({ ...formDraft, description: e.target.value })
                }
                placeholder="Ej. Portón blanco, reja negra, casa amarilla..."
                className="w-full px-3.5 py-3 rounded-xl border-2 border-slate-300 focus:border-amber-600 focus:outline-none font-bold text-base"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setFormDraft(null);
                  setIsChangingBlock(false);
                }}
                className="w-1/3 py-3 rounded-xl border-2 border-slate-300 font-bold text-slate-700 text-sm cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className={`w-2/3 py-3 rounded-xl text-white font-black text-sm shadow-md cursor-pointer ${
                  formDraft.category === 'casa_rural'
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

      {/* MODAL PARA EDITAR UN "NO EN CASA" EXISTENTE */}
      {editingPointDraft && (
        <div className="fixed inset-0 z-[2000] bg-slate-900/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveEditedPoint}
            className="bg-white rounded-t-3xl sm:rounded-2xl max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl border-t-4 border-blue-700"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <span className="text-[11px] font-extrabold uppercase text-blue-800 block">
                  Editar Casa "No en Casa"
                </span>
                <div className="flex items-center gap-2 mt-0.5">
                  <h2 className="text-lg font-black text-slate-900 leading-tight">
                    {editingPointDraft.blockCode
                      ? `Manzana ${editingPointDraft.blockCode}`
                      : activeTerritory?.name}
                  </h2>
                  {territoryBlocks.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setIsChangingEditBlock(!isChangingEditBlock)
                      }
                      className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-blue-700 font-extrabold text-xs cursor-pointer border border-slate-300 transition"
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
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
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
                      className={`px-3 py-1 rounded-lg font-extrabold text-xs border cursor-pointer ${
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
              <label className="block text-xs font-extrabold uppercase text-slate-700 mb-1">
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
                className="w-full px-3.5 py-3 rounded-xl border-2 border-slate-300 focus:border-blue-600 focus:outline-none font-bold text-base"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-extrabold uppercase text-slate-700 mb-1">
                Nota breve (opcional):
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

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setEditingPointDraft(null);
                  setIsChangingEditBlock(false);
                }}
                className="w-1/3 py-3 rounded-xl border-2 border-slate-300 font-bold text-slate-700 text-sm cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="w-2/3 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-black text-sm shadow-md cursor-pointer"
              >
                Guardar Cambios
              </button>
            </div>
          </form>
        </div>
      )}

      <HelpCenterModal
        isOpen={isHelpOpen}
        initialCategory="publicador"
        onClose={() => setIsHelpOpen(false)}
      />
    </div>
  );
};
