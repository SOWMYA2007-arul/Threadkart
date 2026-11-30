import multer from 'multer';
import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { detectType, imageSize, stripMetadata, type DetectedType } from '../lib/files.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Single file, held in memory (≤ 5 MB), field name "file". */
export const singleFile: RequestHandler = (req, res, next) => {
  multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10 } }).single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      return next(new AppError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'VALIDATION_ERROR', err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 5 MB.' : 'Upload one file in the "file" field.'));
    }
    next(err as Error | undefined);
  });
};

export interface CheckedUpload {
  buffer: Buffer;
  type: DetectedType;
  width: number | null;
  height: number | null;
  originalName: string;
}

/**
 * Validates the uploaded bytes: real type by magic bytes (the client's MIME type is ignored),
 * allowed types, sane image dimensions, then strips metadata.
 */
export function checkUpload(file: Express.Multer.File | undefined, allowed: DetectedType[], opts: { minSide?: number } = {}): CheckedUpload {
  if (!file?.buffer?.length) throw new AppError(400, 'VALIDATION_ERROR', 'Choose a file to upload.');
  const type = detectType(file.buffer);
  if (!type || !allowed.includes(type)) {
    throw new AppError(415, 'VALIDATION_ERROR', `Unsupported file. Allowed: ${allowed.map((t) => t.split('/')[1]!.toUpperCase()).join(', ')}.`);
  }
  let width: number | null = null;
  let height: number | null = null;
  if (type.startsWith('image/')) {
    const size = imageSize(file.buffer, type);
    if (!size) throw new AppError(415, 'VALIDATION_ERROR', 'The image appears to be damaged.');
    if (size.width > 10_000 || size.height > 10_000) throw new AppError(400, 'VALIDATION_ERROR', 'Image dimensions are too large.');
    if (opts.minSide && Math.min(size.width, size.height) < opts.minSide) {
      throw new AppError(400, 'VALIDATION_ERROR', `Use an image at least ${opts.minSide}×${opts.minSide} pixels so shoppers can see the weave.`);
    }
    ({ width, height } = size);
  }
  return { buffer: stripMetadata(file.buffer, type), type, width, height, originalName: file.originalname.slice(0, 200) };
}
