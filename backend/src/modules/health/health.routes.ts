import { Router } from 'express';
import { pool } from '../../db/pool.js';

export function healthRouter(): Router {
  const r = Router();
  r.get('/', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok', db: 'ok', time: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'unreachable', time: new Date().toISOString() });
    }
  });
  return r;
}
