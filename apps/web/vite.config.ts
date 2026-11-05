import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(() => {
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [react()],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      },
      // Multi-page app: `/` is the static marketing landing, `/app` is the
      // React console. Separate HTML documents so the landing loads with no
      // framework weight and can be indexed independently of the app.
      build: {
        rollupOptions: {
          input: {
            landing: path.resolve(__dirname, 'index.html'),
            app: path.resolve(__dirname, 'app/index.html'),
          },
        },
      }
    };
});
