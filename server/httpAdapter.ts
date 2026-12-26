import type { IncomingMessage, ServerResponse } from 'node:http';

export type NodeHttpRequest = IncomingMessage & {
  body?: unknown;
  query?: Record<string, unknown>;
  cookies?: Record<string, string>;
  ip?: string;
};

export type NodeHttpResponse = ServerResponse;

export interface CookieSerializeOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'strict' | 'lax' | 'none';
  path?: string;
  maxAgeMs?: number;
}

export function parseCookies(req: NodeHttpRequest): Record<string, string> {
  if (req.cookies && typeof req.cookies === 'object') {
    return req.cookies;
  }
  const out: Record<string, string> = {};
  const header = req.headers.cookie;
  if (!header) return out;

  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function serializeCookie(
  name: string,
  value: string,
  opts: CookieSerializeOptions
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path || '/'}`);
  if (typeof opts.maxAgeMs === 'number') {
    const maxAgeSec = Math.max(0, Math.floor(opts.maxAgeMs / 1000));
    parts.push(`Max-Age=${maxAgeSec}`);
    if (maxAgeSec === 0) {
      parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    }
  }
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  if (opts.secure !== false) parts.push('Secure');
  if (opts.sameSite) {
    const label =
      opts.sameSite === 'none'
        ? 'None'
        : opts.sameSite === 'strict'
        ? 'Strict'
        : 'Lax';
    parts.push(`SameSite=${label}`);
  }
  return parts.join('; ');
}

export function appendSetCookie(
  res: NodeHttpResponse,
  name: string,
  value: string,
  opts: CookieSerializeOptions
): void {
  const serialized = serializeCookie(name, value, opts);
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', serialized);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, serialized]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), serialized]);
  }
}

export function clearCookie(
  res: NodeHttpResponse,
  name: string,
  opts: Omit<CookieSerializeOptions, 'maxAgeMs'>
): void {
  appendSetCookie(res, name, '', { ...opts, maxAgeMs: 0 });
}

export function readQueryParam(req: NodeHttpRequest, key: string): string | undefined {
  if (req.query && key in req.query) {
    const v = req.query[key];
    if (typeof v === 'string') return v;
    if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const v = parsed.searchParams.get(key);
      if (v !== null) return v;
    } catch {
      // Ignore malformed URL
    }
  }
  return undefined;
}

export async function readJsonBody(
  req: NodeHttpRequest,
  maxBytes = 15 * 1024 * 1024
): Promise<unknown> {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      return req.body.trim() ? JSON.parse(req.body) : {};
    }
    if (Buffer.isBuffer(req.body)) {
      const text = req.body.toString('utf8').trim();
      return text ? JSON.parse(text) : {};
    }
    return req.body;
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        reject(new Error('Request payload exceeds maximum allowed size.'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

export function sendJson(res: NodeHttpResponse, status: number, payload: unknown): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export function sendHtml(res: NodeHttpResponse, status: number, html: string): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(html);
}

export function getHeaderString(
  req: NodeHttpRequest,
  name: string
): string | undefined {
  const raw = req.headers[name.toLowerCase()];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw[0];
  return undefined;
}
