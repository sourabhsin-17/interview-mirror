import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createCustomRole, evaluateAnswer } from './lib/interviewService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

const app = express();
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    hasServerKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
  });
});

app.post('/api/evaluate', async (req: Request, res: Response) => {
  const headerKey = req.header('x-gemini-api-key');
  const apiKeyOverride = headerKey?.trim() || undefined;
  const result = await evaluateAnswer(req.body, apiKeyOverride);
  res.status(result.status).json(result.body);
});

app.post('/api/custom-role', async (req: Request, res: Response) => {
  const headerKey = req.header('x-gemini-api-key');
  const apiKeyOverride = headerKey?.trim() || undefined;
  const result = await createCustomRole(req.body?.customRole, apiKeyOverride);
  res.status(result.status).json(result.body);
});

async function startServer() {
  const isDev = process.env.NODE_ENV === 'development';

  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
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
    console.log(`InterviewMirror server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
