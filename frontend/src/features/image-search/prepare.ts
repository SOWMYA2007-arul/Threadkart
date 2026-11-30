/**
 * Prepares a photo for search on the shopper's device:
 *  - applies the EXIF orientation, then crops to the selected box,
 *  - downsizes to at most 1024 px (phone photos are 3–12 MB; the model needs ~224 px),
 *  - re-encodes as JPEG, which drops all metadata (GPS, camera) before upload.
 * Safari can decode HEIC here, so iPhone photos work there too.
 */
export interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MAX_SIDE = 1024;

export function targetSize(w: number, h: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

export function cropPixels(box: CropBox, w: number, h: number) {
  const sx = Math.round(box.x * w);
  const sy = Math.round(box.y * h);
  return { sx, sy, sw: Math.max(1, Math.min(w - sx, Math.round(box.w * w))), sh: Math.max(1, Math.min(h - sy, Math.round(box.h * h))) };
}

export async function prepareImage(file: Blob, box: CropBox): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const { sx, sy, sw, sh } = cropPixels(box, bitmap.width, bitmap.height);
    const { width, height } = targetSize(sw, sh);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; // transparent PNGs: composite on white like the server does
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process the photo'))), 'image/jpeg', 0.9));
  } finally {
    bitmap.close();
  }
}
