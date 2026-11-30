/**
 * What to say under a product photo. Sample-catalogue images carry their origin in the alt text,
 * written by the seed script: "(illustration)" for the drawn images, "(photo by <name> on Pexels)" or
 * "(photo by <name> on Openverse, CC BY 2.0)" for photos fetched with `npm run photos:fetch`, and
 * "(AI-generated sample image)" for the StyleFindAI sample dresses (`npm run samples:stylefind`).
 * Real sellers' own photos get no note.
 */
export type ImageNote =
  | { kind: 'illustration' }
  | { kind: 'ai-sample' }
  | { kind: 'stock-photo'; photographer: string; source: 'Pexels' | 'Openverse'; license: string | null }
  | null;

export function imageNote(alt: string | null | undefined): ImageNote {
  if (!alt) return null;
  const photo = /\(photo by (.+?) on (Pexels|Openverse)(?:, ([^)]+))?\)\s*$/.exec(alt);
  if (photo) return { kind: 'stock-photo', photographer: photo[1]!, source: photo[2] as 'Pexels' | 'Openverse', license: photo[3] ?? null };
  if (/\(illustration\)\s*$/.test(alt)) return { kind: 'illustration' };
  if (/\(AI-generated sample image\)\s*$/.test(alt)) return { kind: 'ai-sample' };
  return null;
}
