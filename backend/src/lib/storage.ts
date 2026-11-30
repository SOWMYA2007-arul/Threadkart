/**
 * File storage with two drivers:
 *   cloudinary: product images (public CDN URLs) and verification documents ('authenticated'
 *               delivery type, served only through short-lived signed URLs)
 *   local     : development fallback. Public files under backend/uploads/public, served at
 *               /media/uploads. Private files under backend/uploads/private, never served
 *               statically, only streamed to admins through an authenticated endpoint.
 * Production refuses the local driver (container disks are not durable).
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { v2 as cloudinary } from 'cloudinary';
import { env } from '../config/env.js';
import { EXTENSION, type DetectedType } from './files.js';

export const UPLOAD_ROOT = resolve(import.meta.dirname, '../../uploads');
const PUBLIC_DIR = resolve(UPLOAD_ROOT, 'public');
const PRIVATE_DIR = resolve(UPLOAD_ROOT, 'private');
const KEY_RE = /^[a-z0-9-]+\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

export interface StoredPublic {
  url: string;
  key: string;
}

export interface Storage {
  readonly driver: 'local' | 'cloudinary';
  putPublic(buf: Buffer, type: DetectedType, folder: string): Promise<StoredPublic>;
  putPrivate(buf: Buffer, type: DetectedType, folder: string): Promise<{ key: string }>;
  /** Local: a stream to pipe. Cloudinary: a short-lived signed URL to redirect to. */
  readPrivate(key: string, type: DetectedType): Promise<{ stream: Readable } | { url: string }>;
  remove(key: string, visibility: 'public' | 'private'): Promise<void>;
}

class LocalStorage implements Storage {
  readonly driver = 'local' as const;
  private async write(dir: string, buf: Buffer, type: DetectedType, folder: string) {
    const key = `${folder}/${randomUUID()}.${EXTENSION[type]}`;
    const path = resolve(dir, key);
    mkdirSync(dirname(path), { recursive: true });
    await writeFile(path, buf, { mode: 0o640 });
    return key;
  }
  private safePath(dir: string, key: string) {
    if (!KEY_RE.test(key)) throw new Error('Invalid storage key'); // blocks ../ traversal
    return resolve(dir, key);
  }
  async putPublic(buf: Buffer, type: DetectedType, folder: string) {
    const key = await this.write(PUBLIC_DIR, buf, type, folder);
    return { key, url: `/media/uploads/${key}` };
  }
  async putPrivate(buf: Buffer, type: DetectedType, folder: string) {
    return { key: await this.write(PRIVATE_DIR, buf, type, folder) };
  }
  async readPrivate(key: string) {
    const path = this.safePath(PRIVATE_DIR, key);
    if (!existsSync(path)) throw new Error('File not found');
    return { stream: createReadStream(path) };
  }
  async remove(key: string, visibility: 'public' | 'private') {
    await unlink(this.safePath(visibility === 'public' ? PUBLIC_DIR : PRIVATE_DIR, key)).catch(() => undefined);
  }
}

class CloudinaryStorage implements Storage {
  readonly driver = 'cloudinary' as const;
  constructor() {
    cloudinary.config({ cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET, secure: true });
  }
  private upload(buf: Buffer, opts: Record<string, unknown>): Promise<{ public_id: string; secure_url: string }> {
    return new Promise((res, rej) => {
      const s = cloudinary.uploader.upload_stream(opts, (err, out) => (err || !out ? rej(err ?? new Error('Upload failed')) : res(out)));
      s.end(buf);
    });
  }
  async putPublic(buf: Buffer, _type: DetectedType, folder: string) {
    const out = await this.upload(buf, { folder: `threadkart/${folder}`, resource_type: 'image', overwrite: false });
    return { key: out.public_id, url: out.secure_url };
  }
  async putPrivate(buf: Buffer, type: DetectedType, folder: string) {
    const out = await this.upload(buf, { folder: `threadkart-private/${folder}`, type: 'authenticated', resource_type: type === 'application/pdf' ? 'raw' : 'image' });
    return { key: out.public_id };
  }
  async readPrivate(key: string, type: DetectedType) {
    const url = cloudinary.utils.private_download_url(key, type === 'application/pdf' ? '' : EXTENSION[type], {
      type: 'authenticated',
      resource_type: type === 'application/pdf' ? 'raw' : 'image',
      expires_at: Math.floor(Date.now() / 1000) + 300,
    });
    return { url };
  }
  async remove(key: string, visibility: 'public' | 'private') {
    await cloudinary.uploader.destroy(key, visibility === 'private' ? { type: 'authenticated' } : {}).catch(() => undefined);
  }
}

let storage: Storage | null = null;
export function getStorage(): Storage {
  storage ??= env.storageDriver === 'cloudinary' ? new CloudinaryStorage() : new LocalStorage();
  return storage;
}
