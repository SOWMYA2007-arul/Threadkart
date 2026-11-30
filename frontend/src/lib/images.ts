/**
 * Cloudinary delivery URL for an image at a display width: resized (never upscaled), served as
 * WebP/AVIF when the browser supports it, with automatic quality. Without this, a product card
 * would download the seller's original upload (up to 5 MB).
 * Non-Cloudinary URLs (local development, sample swatches) are returned unchanged.
 */
const UPLOAD = '/image/upload/';

export function sizedImage(url: string, width: number): string {
  if (!url.startsWith('https://res.cloudinary.com/')) return url;
  const i = url.indexOf(UPLOAD);
  if (i < 0) return url;
  const rest = url.slice(i + UPLOAD.length);
  if (/^[a-z]{1,3}_[^/]*\//.test(rest)) return url; // already has a transformation
  return `${url.slice(0, i + UPLOAD.length)}f_auto,q_auto,c_limit,w_${Math.round(width)}/${rest}`;
}
