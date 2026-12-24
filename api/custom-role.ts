import { createCustomRole } from '../lib/interviewService.js';

interface ServerlessRequest {
  method?: string;
  body?: { customRole?: unknown };
}

interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  json: (data: unknown) => void;
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const result = await createCustomRole(req.body?.customRole);
  res.status(result.status).json(result.body);
}
