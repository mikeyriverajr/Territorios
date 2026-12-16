declare module 'leaflet-rotate';

declare module 'leaflet' {
  interface MapOptions {
    rotate?: boolean;
    bearing?: number;
    touchRotate?: boolean;
    rotateControl?: boolean | Record<string, unknown>;
    shiftKeyRotate?: boolean;
  }

  interface Map {
    getBearing(): number;
    setBearing(theta: number): void;
  }

  interface MarkerOptions {
    rotateWithView?: boolean;
    rotation?: number;
  }
}

export {};
