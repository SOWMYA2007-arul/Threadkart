import type { ImageSearchText } from '@threadkart/shared';

const word = (v: string) => v.charAt(0) + v.slice(1).toLowerCase();
const list = (vs: string[]) => vs.map((v) => word(v).toLowerCase()).join(' or ');

/** One plain sentence saying how the words added to a photo were used (Option 2B), or null if there were none. */
export function describeText(t: ImageSearchText | null | undefined): string | null {
  if (!t) return null;
  const parts: string[] = [];
  if (t.colours.length && !t.colourRelaxed) parts.push(`only ${list(t.colours)} products`);
  if (t.patterns.length) parts.push(`${parts.length ? '' : 'results '}leaning towards ${list(t.patterns)}`);
  if (t.excludeColours.length) parts.push(`no all-${list(t.excludeColours)} products`);
  if (t.excludePatterns.length) parts.push(`no ${list(t.excludePatterns)} patterns`);
  if (!parts.length) return t.applied ? 'Your words were added to the photo to steer the matches.' : null;
  return `Showing ${parts.join(', ')}.`;
}
