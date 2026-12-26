import { handleHealth } from '../server/handlers.ts';
import type { NodeHttpRequest, NodeHttpResponse } from '../server/httpAdapter.ts';

export default function handler(req: NodeHttpRequest, res: NodeHttpResponse) {
  handleHealth(req, res);
}
