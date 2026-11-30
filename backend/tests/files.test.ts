import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectType, imageSize, stripMetadata } from '../src/lib/files.js';

const fx = (f: string) => readFileSync(resolve(import.meta.dirname, 'fixtures', f));

describe('upload safety helpers', () => {
  it('detects real types from magic bytes, not names', () => {
    expect(detectType(fx('fabric-with-gps.jpg'))).toBe('image/jpeg');
    expect(detectType(fx('fabric.png'))).toBe('image/png');
    expect(detectType(fx('document.pdf'))).toBe('application/pdf');
    expect(detectType(fx('fake-image.jpg'))).toBeNull(); // HTML named .jpg
  });

  it('reads image dimensions from headers', () => {
    expect(imageSize(fx('fabric-with-gps.jpg'), 'image/jpeg')).toEqual({ width: 420, height: 420 });
    expect(imageSize(fx('too-small.png'), 'image/png')).toEqual({ width: 120, height: 120 });
  });

  it('strips EXIF (incl. GPS) from JPEG and text chunks from PNG without breaking the image', () => {
    const jpg = fx('fabric-with-gps.jpg');
    expect(jpg.includes(Buffer.from('Exif'))).toBe(true);
    const cleanJpg = stripMetadata(jpg, 'image/jpeg');
    expect(cleanJpg.includes(Buffer.from('Exif'))).toBe(false);
    expect(cleanJpg.includes(Buffer.from('PhoneMaker'))).toBe(false);
    expect(detectType(cleanJpg)).toBe('image/jpeg');
    expect(imageSize(cleanJpg, 'image/jpeg')).toEqual({ width: 420, height: 420 });

    const png = fx('fabric.png');
    const cleanPng = stripMetadata(png, 'image/png');
    expect(png.includes(Buffer.from('secret-location-data'))).toBe(true);
    expect(cleanPng.includes(Buffer.from('secret-location-data'))).toBe(false);
    expect(imageSize(cleanPng, 'image/png')).toEqual({ width: 420, height: 420 });
  });
});
