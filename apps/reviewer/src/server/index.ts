import { loadServerConfig } from './env.js';
import { createReviewerHttpServer } from './http.js';
import { ReviewerService } from './reviewer-service.js';

export { ReviewerDb } from './db.js';
export { loadServerConfig } from './env.js';
export {
  createReviewerHttpServer,
  createReviewerRequestHandler,
  type ReviewerRequestHandler,
} from './http.js';
export { ReviewerService, type ApplyClientLike } from './reviewer-service.js';
export * from './extract.js';
export * from './types.js';

function startCliServer(): void {
  const config = loadServerConfig();
  const service = new ReviewerService({ config });
  const server = createReviewerHttpServer(service, {
    clientDistDir: config.clientDistDir,
  });

  server.listen(config.port, config.host, () => {
    const modeLabel = config.mockMode ? 'MOCK' : 'LIVE';
    console.log(
      `[reviewer] Listening on http://${config.host}:${config.port} (${modeLabel} | ${config.resolvedModel.provider}/${config.resolvedModel.modelId} | program: "${config.programName}")`,
    );
  });

  const shutdown = () => {
    server.close(() => {
      service.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Start the server only when executed directly as the CLI entrypoint
const isMain =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('/index.js') ||
    process.argv[1].endsWith('/index.ts') ||
    process.argv[1].endsWith('\\index.js') ||
    process.argv[1].endsWith('\\index.ts'));

if (isMain) {
  startCliServer();
}
