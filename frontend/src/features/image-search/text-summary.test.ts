import { describe, expect, it } from 'vitest';
import type { ImageSearchText } from '@threadkart/shared';
import { describeText } from './text-summary';

const t = (over: Partial<ImageSearchText>): ImageSearchText => ({ applied: true, colours: [], patterns: [], excludeColours: [], excludePatterns: [], colourRelaxed: false, ...over });

describe('how the words added to a photo are described', () => {
  it('says nothing when no words were added', () => {
    expect(describeText(null)).toBeNull();
    expect(describeText(undefined)).toBeNull();
  });

  it('names the colour requirement, pattern and exclusions in plain words', () => {
    expect(describeText(t({ colours: ['BLUE'] }))).toBe('Showing only blue products.');
    expect(describeText(t({ colours: ['RED', 'PINK'], patterns: ['CHECKS'] }))).toBe('Showing only red or pink products, leaning towards checks.');
    expect(describeText(t({ excludeColours: ['BLACK'], excludePatterns: ['FLORAL'] }))).toBe('Showing no all-black products, no floral patterns.');
  });

  it('reads naturally when only a pattern was asked for', () => {
    expect(describeText(t({ patterns: ['STRIPES'] }))).toBe('Showing results leaning towards stripes.');
  });

  it('does not claim a colour filter that was relaxed', () => {
    expect(describeText(t({ colours: ['GOLD'], colourRelaxed: true }))).toBe('Your words were added to the photo to steer the matches.');
  });

  it('mentions free words that only steered the photo, and stays quiet when they could not be used', () => {
    expect(describeText(t({}))).toBe('Your words were added to the photo to steer the matches.');
    expect(describeText(t({ applied: false }))).toBeNull();
  });
});
