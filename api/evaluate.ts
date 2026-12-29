import { evaluateAnswer } from '../lib/interviewService.js';

interface ServerlessRequest {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
}

interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  json: (data: unknown) => void;
}

function parseBody(raw: unknown): unknown {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return raw;
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const headerKey = req.headers?.['x-gemini-api-key'];
  const rawKey = Array.isArray(headerKey) ? headerKey[0] : headerKey;
  const apiKeyOverride = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : undefined;
  const result = await evaluateAnswer(parseBody(req.body), apiKeyOverride);
  res.status(result.status).json(result.body);
}
