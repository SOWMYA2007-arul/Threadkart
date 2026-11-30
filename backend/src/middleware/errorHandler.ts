import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorBody } from '@threadkart/shared';
import { AppError } from '../lib/errors.js';

export const notFoundHandler: RequestHandler = (req, res) => {
  const body: ApiErrorBody = {
    error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}`, requestId: String(req.id) },
  };
  res.status(404).json(body);
};

/**
 * Single place that turns errors into responses.
 * Expected errors keep their message; unexpected ones are logged with the request id
 * and the client only sees a generic message (no stack traces or SQL in responses).
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const requestId = String(req.id);
  let status = 500;
  let body: ApiErrorBody = {
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again.', requestId },
  };

  if (err instanceof AppError) {
    status = err.status;
    body = { error: { code: err.code, message: err.message, details: err.details, requestId } };
  } else if (err instanceof ZodError) {
    status = 400;
    body = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Please check the highlighted fields',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        requestId,
      },
    };
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    body = { error: { code: 'VALIDATION_ERROR', message: 'Malformed JSON body', requestId } };
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    body = { error: { code: 'VALIDATION_ERROR', message: 'Request body too large', requestId } };
  } else {
    req.log.error({ err }, 'unhandled error');
  }

  if (status >= 500 && err instanceof AppError) req.log.error({ err }, 'server error');
  res.status(status).json(body);
};
