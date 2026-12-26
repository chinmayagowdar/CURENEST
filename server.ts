import dotenv from 'dotenv';
import express, { Request, Response, NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  handleAiAgent,
  handleAiAssistant,
  handleAuthCallback,
  handleEngineRun,
  handleGoogleFitAuthUrl,
  handleGoogleFitDisconnect,
  handleGoogleFitStatus,
  handleGoogleFitSync,
  handleHealth,
  handleOcrExtract,
  handleWhatsappSendAlert,
  handleWhatsappStatus,
} from './server/handlers.ts';

dotenv.config({ path: ['.env.development.local', '.env.local', '.env'], quiet: true });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.disable('x-powered-by');
// Required behind AI Studio Nginx proxy so Secure; SameSite=None cookies are emitted properly
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());

// Shared route bindings (identical logic runs in Vercel serverless /api/* functions)
app.get('/api/health', (req, res) => handleHealth(req, res));
app.post('/api/ai/assistant', (req, res) => {
  void handleAiAssistant(req, res);
});
app.post('/api/ai/agent', (req, res) => {
  void handleAiAgent(req, res);
});
app.post('/api/ocr/extract', (req, res) => {
  void handleOcrExtract(req, res);
});
app.post('/api/engine/run', (req, res) => {
  void handleEngineRun(req, res);
});
app.get('/api/whatsapp/status', (req, res) => handleWhatsappStatus(req, res));
app.post('/api/whatsapp/send-alert', (req, res) => {
  void handleWhatsappSendAlert(req, res);
});
app.get('/api/google-fit/status', (req, res) => {
  void handleGoogleFitStatus(req, res);
});
app.get('/api/google-fit/auth-url', (req, res) => {
  void handleGoogleFitAuthUrl(req, res);
});
app.get(['/auth/callback', '/auth/callback/'], (req, res) => {
  void handleAuthCallback(req, res);
});
app.post('/api/google-fit/sync', (req, res) => {
  void handleGoogleFitSync(req, res);
});
app.post('/api/google-fit/disconnect', (req, res) => {
  void handleGoogleFitDisconnect(req, res);
});

// Error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Server error:', err.message);
  res.status(500).json({ error: 'Internal server error' });
});

async function startServer() {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: process.env.DISABLE_HMR !== 'true' },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CureNest server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start CureNest server:', err);
  process.exit(1);
});
