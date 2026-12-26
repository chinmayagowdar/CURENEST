import { handleAuthCallback } from '../../server/handlers.ts';
import type { NodeHttpRequest, NodeHttpResponse } from '../../server/httpAdapter.ts';

export default async function handler(req: NodeHttpRequest, res: NodeHttpResponse) {
  await handleAuthCallback(req, res);
}
