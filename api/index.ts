import { app } from '../server.ts';

/**
 * Vercel serverless function entrypoint forwarding `/api/*` requests
 * to the shared Express application instance.
 */
export default app;
