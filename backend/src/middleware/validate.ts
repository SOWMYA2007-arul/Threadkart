import type { RequestHandler } from 'express';
import type { z } from 'zod';

/**
 * Validates and normalises req.body with a zod schema (trimming, lower-casing emails…).
 * On failure the ZodError reaches the error handler and becomes a 400 VALIDATION_ERROR.
 */
export const validateBody =
  <T extends z.ZodType>(schema: T): RequestHandler =>
  (req, _res, next) => {
    req.body = schema.parse(req.body ?? {});
    next();
  };
