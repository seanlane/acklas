import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react({ jsxRuntime: 'automatic' })],
  // Agent/tool writes sometimes skip FSEvents; polling keeps HMR honest locally.
  // strictPort: staging snapshot CORS allowlists :5173 only — a fallback port
  // looks like an empty map (no scores → near-invisible fog fills).
  server: {
    strictPort: true,
    watch: {
      usePolling: true,
      interval: 400,
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Only split heavy/independent libs. Do NOT put react in its own chunk
        // while dumping react-using packages into a separate `vendor` chunk —
        // that classic manualChunks bug yields:
        //   TypeError: can't access property "createContext" of undefined
        // (vendor evaluates before react is initialized / circular interop).
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined;
          }
          // Do not force-chunk maplibre: a shared map-vendor chunk can pull
          // maplibre CSS into the entry. Lazy mapStyles imports keep it on
          // Main/Territory/User routes only.
          if (id.includes('/@turf/')) {
            return 'turf-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
