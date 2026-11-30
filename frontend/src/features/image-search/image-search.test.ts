import { describe, expect, it } from 'vitest';
import { cropPixels, MAX_SIDE, targetSize } from './prepare';

describe('photo preparation', () => {
  it('downsizes large phone photos to the max side, keeping aspect ratio', () => {
    expect(targetSize(4032, 3024)).toEqual({ width: MAX_SIDE, height: 768 });
    expect(targetSize(3024, 4032)).toEqual({ width: 768, height: MAX_SIDE });
    expect(targetSize(640, 480)).toEqual({ width: 640, height: 480 }); // never upscales
  });

  it('converts a fractional crop box to pixels inside the image', () => {
    expect(cropPixels({ x: 0.25, y: 0.5, w: 0.5, h: 0.5 }, 400, 200)).toEqual({ sx: 100, sy: 100, sw: 200, sh: 100 });
    expect(cropPixels({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, 100, 100)).toEqual({ sx: 90, sy: 90, sw: 10, sh: 10 });
  });
});
