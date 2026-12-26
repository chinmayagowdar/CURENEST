import { handleWhatsappSendAlert, handleWhatsappStatus } from '../../server/handlers.ts';
import {
  type NodeHttpRequest,
  type NodeHttpResponse,
  readQueryParam,
  sendJson,
} from '../../server/httpAdapter.ts';

function resolveAction(req: NodeHttpRequest): string {
  const fromQuery = readQueryParam(req, 'action');
  if (fromQuery) return fromQuery;
  const pathname = (req.url || '').split('?')[0];
  const parts = pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export default async function handler(req: NodeHttpRequest, res: NodeHttpResponse) {
  const action = resolveAction(req);
  if (action === 'status') {
    handleWhatsappStatus(req, res);
    return;
  }
  if (action === 'send-alert') {
    await handleWhatsappSendAlert(req, res);
    return;
  }
  sendJson(res, 404, { error: 'WhatsApp route not found.' });
}
