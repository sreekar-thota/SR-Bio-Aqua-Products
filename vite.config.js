import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'url';
import path from 'path';
import { handleApiRequest } from './server/apiHandler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function srBioInvoiceApiPlugin() {
  const attach = (middlewares) => {
    middlewares.use(async (req, res, next) => {
      if (req.url && req.url.startsWith('/api/')) {
        const handled = await handleApiRequest(req, res);
        if (handled) return;
      }
      next();
    });
  };
  return {
    name: 'sr-bio-invoice-api',
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    }
  };
}

export default defineConfig({
  plugins: [react(), srBioInvoiceApiPlugin()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      react: path.resolve(__dirname, 'node_modules/react'),
      'react-dom': path.resolve(__dirname, 'node_modules/react-dom')
    }
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'motion/react', 'lucide-react']
  },
  server: {
    port: 5173,
    host: true
  }
});
