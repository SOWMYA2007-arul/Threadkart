import { describe, expect, it } from 'vitest';
import { sizedImage } from './images';

describe('sizedImage', () => {
  const original = 'https://res.cloudinary.com/demo/image/upload/v1731000000/threadkart/products/abc.jpg';
  it('asks Cloudinary for a resized, auto-format, auto-quality version', () => {
    expect(sizedImage(original, 480)).toBe('https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,c_limit,w_480/v1731000000/threadkart/products/abc.jpg');
  });
  it('leaves URLs that already carry a transformation alone', () => {
    const t = sizedImage(original, 480);
    expect(sizedImage(t, 160)).toBe(t);
  });
  it('leaves local and sample images unchanged', () => {
    expect(sizedImage('/media/seed/linen-ivory.jpg', 480)).toBe('/media/seed/linen-ivory.jpg');
    expect(sizedImage('https://example.com/image/upload/x.jpg', 480)).toBe('https://example.com/image/upload/x.jpg');
  });
});
