import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Google OAuth origins must match exactly; keep the port stable.
    strictPort: true,
  },
});
