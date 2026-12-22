import { Router } from 'express';
import type pg from 'pg';

export function createHealthRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).json({
        status: 'ok',
        service: 'fams',
        database: 'connected',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'error',
        service: 'fams',
        database: 'unreachable',
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
