import { readFile, stat } from 'node:fs/promises';
import http, {
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import path from 'node:path';
import type { ReviewerService } from './reviewer-service.js';
import { HttpError } from './types.js';

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, 'Request body is too large.');
    }
    chunks.push(buf);
  }

  if (totalBytes === 0) {
    return undefined;
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return undefined;
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function serveStaticFile(
  res: ServerResponse,
  filePath: string,
  method: string,
  cacheControl: string,
): Promise<void> {
  const content = await readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': content.byteLength,
    'Cache-Control': cacheControl,
  });

  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(content);
}

async function handleStaticRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  clientDistDir: string,
): Promise<void> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const resolvedRoot = path.resolve(clientDistDir);
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const relativePath = decodedPath.replace(/^\/+/, '');
  const candidatePath = path.resolve(
    resolvedRoot,
    relativePath || 'index.html',
  );

  // Prevent path traversal outside clientDistDir
  if (
    candidatePath !== resolvedRoot &&
    !candidatePath.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (await isRegularFile(candidatePath)) {
    const isHashedAsset =
      relativePath.startsWith('assets/') || relativePath.startsWith('assets\\');
    const cacheControl = isHashedAsset
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    await serveStaticFile(res, candidatePath, method, cacheControl);
    return;
  }

  // SPA fallback to index.html for non-API routes
  const indexPath = path.join(resolvedRoot, 'index.html');
  if (await isRegularFile(indexPath)) {
    await serveStaticFile(res, indexPath, method, 'no-cache');
    return;
  }

  res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(
    'Reviewer UI build not found in dist/client. Run "pnpm --filter @day27/reviewer build" or start Vite dev server.',
  );
}

export interface CreateReviewerHttpServerOptions {
  clientDistDir?: string;
}

export type ReviewerRequestHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>;

export function createReviewerRequestHandler(
  service: ReviewerService,
  options: CreateReviewerHttpServerOptions = {},
): ReviewerRequestHandler {
  const clientDistDir = options.clientDistDir;

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (pathname.startsWith('/api')) {
        if (method === 'GET' && pathname === '/api/health') {
          sendJson(res, 200, service.getHealth());
          return;
        }

        if (method === 'GET' && pathname === '/api/programs') {
          const forceRefresh = url.searchParams.get('refresh') === 'true';
          const result = await service.listPrograms(forceRefresh);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/program') {
          const body = await readJsonBody(req);
          const result = service.selectProgram(body);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/scan') {
          const body = await readJsonBody(req);
          const resume =
            typeof body === 'object' &&
            body !== null &&
            (body as Record<string, unknown>).resume === true;
          sendJson(res, 200, service.startScan({ resume }));
          return;
        }

        if (method === 'POST' && pathname === '/api/scan/resume') {
          sendJson(res, 200, service.startScan({ resume: true }));
          return;
        }

        if (
          method === 'POST' &&
          (pathname === '/api/scan/pause' || pathname === '/api/scan/stop')
        ) {
          sendJson(res, 200, service.stopScan());
          return;
        }

        if (method === 'GET' && pathname === '/api/scan/status') {
          sendJson(res, 200, service.getScanStatus());
          return;
        }

        if (method === 'GET' && pathname === '/api/references') {
          sendJson(res, 200, service.listReferences());
          return;
        }

        const approveMatch = /^\/api\/references\/([^/]+)\/approve$/.exec(
          pathname,
        );
        if (method === 'POST' && approveMatch) {
          let id: string;
          try {
            id = decodeURIComponent(approveMatch[1]!);
          } catch {
            throw new HttpError(400, 'Invalid reference ID encoding.');
          }
          const body = await readJsonBody(req);
          const result = await service.approveReference(id, body);
          sendJson(res, 200, result);
          return;
        }

        const skipMatch = /^\/api\/references\/([^/]+)\/skip$/.exec(pathname);
        if (method === 'POST' && skipMatch) {
          let id: string;
          try {
            id = decodeURIComponent(skipMatch[1]!);
          } catch {
            throw new HttpError(400, 'Invalid reference ID encoding.');
          }
          const body = await readJsonBody(req);
          const result = await service.skipReference(id, body);
          sendJson(res, 200, result);
          return;
        }

        const refreshAppMatch = /^\/api\/applications\/([^/]+)\/refresh$/.exec(
          pathname,
        );
        if (method === 'POST' && refreshAppMatch) {
          const applicationId = Number(refreshAppMatch[1]!);
          if (!Number.isInteger(applicationId) || applicationId <= 0) {
            throw new HttpError(400, 'Invalid applicationId.');
          }
          const result = await service.refreshApplication(applicationId);
          sendJson(res, 200, result);
          return;
        }

        const reopenMatch = /^\/api\/references\/([^/]+)\/reopen$/.exec(pathname);
        if (method === 'POST' && reopenMatch) {
          let id: string;
          try {
            id = decodeURIComponent(reopenMatch[1]!);
          } catch {
            throw new HttpError(400, 'Invalid reference ID encoding.');
          }
          const result = await service.reopenReference(id);
          sendJson(res, 200, result);
          return;
        }

        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      if (!clientDistDir) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      await handleStaticRequest(req, res, pathname, clientDistDir);
    } catch (err: unknown) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Internal server error';
      sendJson(res, 500, { error: message });
    }
  };
}

export function createReviewerHttpServer(
  service: ReviewerService,
  options: CreateReviewerHttpServerOptions = {},
): Server {
  const handler = createReviewerRequestHandler(service, options);
  return http.createServer((req, res) => {
    void handler(req, res);
  });
}
