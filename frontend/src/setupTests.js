import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

/**
 * Node 26+ defines a global `localStorage` that stays undefined unless
 * `--localstorage-file` is set, which shadows jsdom's Storage and breaks
 * any test that touches `localStorage` (Header claim name, map state, …).
 */
function memoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key) {
      return map.has(String(key)) ? map.get(String(key)) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
  };
}

if (typeof globalThis.localStorage?.getItem !== 'function') {
  const store = memoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: store,
    configurable: true,
    writable: true,
  });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', {
      value: store,
      configurable: true,
      writable: true,
    });
  }
}

// maplibre-gl registers a worker blob URL at import time.
if (typeof URL.createObjectURL !== 'function') {
  URL.createObjectURL = () => 'blob:mapcast-test';
}
if (typeof URL.revokeObjectURL !== 'function') {
  URL.revokeObjectURL = () => {};
}

if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false;
    },
  });
}

/** Minimal MapLibre stub so App/Territory imports don't need WebGL in jsdom. */
vi.mock('maplibre-gl', () => {
  class Map {
    constructor() {
      this._handlers = {};
      this.cooperativeGestures = {
        enable() {},
        disable() {},
        isEnabled() {
          return false;
        },
      };
    }
    addControl() {
      return this;
    }
    on(event, cb) {
      this._handlers[event] = cb;
      if (event === 'load') queueMicrotask(() => cb());
      return this;
    }
    once(event, cb) {
      return this.on(event, cb);
    }
    off() {
      return this;
    }
    remove() {}
    loaded() {
      return true;
    }
    isStyleLoaded() {
      return true;
    }
    getCanvas() {
      return { style: {} };
    }
    getCenter() {
      return { lat: 0, lng: 0 };
    }
    getZoom() {
      return 2;
    }
    getLayer() {
      return undefined;
    }
    getSource() {
      return undefined;
    }
    getStyle() {
      return { layers: [] };
    }
    addSource() {}
    addLayer() {}
    removeLayer() {}
    removeSource() {}
    setFeatureState() {}
    jumpTo() {}
    fitBounds() {}
  }

  class Marker {
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  }

  class Popup {
    setLngLat() {
      return this;
    }
    setHTML() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  }

  class AttributionControl {}
  class NavigationControl {}

  return {
    __esModule: true,
    default: {
      Map,
      Marker,
      Popup,
      AttributionControl,
      NavigationControl,
    },
    Map,
    Marker,
    Popup,
    AttributionControl,
    NavigationControl,
  };
});
