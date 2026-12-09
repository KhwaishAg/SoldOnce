import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In development the dashboard talks to the API through nginx, like any other client.
const api = process.env.API_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': api,
      '/metrics': api,
      // The mock payment provider's test-mode controls, for the Chaos lab's mode switch.
      '/provider': {
        target: process.env.PROVIDER_URL ?? 'http://localhost:4000',
        rewrite: (p) => p.replace(/^\/provider/, ''),
      },
    },
  },
});
