import {
  handleGoogleFitAuthUrl,
  handleGoogleFitDisconnect,
  handleGoogleFitStatus,
  handleGoogleFitSync,
} from '../../server/handlers.ts';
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
    await handleGoogleFitStatus(req, res);
    return;
  }
  if (action === 'auth-url') {
    await handleGoogleFitAuthUrl(req, res);
    return;
  }
  if (action === 'sync') {
    await handleGoogleFitSync(req, res);
    return;
  }
  if (action === 'disconnect') {
    await handleGoogleFitDisconnect(req, res);
    return;
  }
  sendJson(res, 404, { error: 'Google Fit route not found.' });
}
