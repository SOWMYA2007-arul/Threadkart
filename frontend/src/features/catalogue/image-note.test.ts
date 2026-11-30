import { describe, expect, it } from 'vitest';
import { imageNote } from './image-note';

describe('imageNote', () => {
  it('recognises stock photos and names the photographer', () => {
    expect(imageNote('Rani pink saree in Pink (photo by Priya Sharma on Pexels)')).toEqual({ kind: 'stock-photo', photographer: 'Priya Sharma', source: 'Pexels', license: null });
    expect(imageNote('Kurti in Red (photo by Anil K on Openverse, CC BY-SA 2.0)')).toEqual({ kind: 'stock-photo', photographer: 'Anil K', source: 'Openverse', license: 'CC BY-SA 2.0' });
  });
  it('recognises the drawn sample images', () => {
    expect(imageNote('Banarasi saree in Rani Pink (illustration)')).toEqual({ kind: 'illustration' });
  });
  it('recognises the AI-generated sample dresses', () => {
    expect(imageNote('Burgundy Polka Dot Skater Dress (AI-generated sample image)')).toEqual({ kind: 'ai-sample' });
  });
  it('says nothing about a seller’s own photos', () => {
    expect(imageNote('Front view of the kurti')).toBeNull();
    expect(imageNote(null)).toBeNull();
  });
});
