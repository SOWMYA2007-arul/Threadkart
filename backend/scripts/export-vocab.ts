/**
 * Writes ai-service/shopping_assistant/vocab.json: the catalogue vocabulary and the platform facts the
 * assistant may state. The Python service reads it, so the two codebases can't drift apart silently
 * (tests/vocab.test.ts fails if the file is stale).   Run: npm run export-vocab
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  COLOUR_FAMILIES, FREE_SHIPPING_THRESHOLD, MATERIALS, MAX_SWATCHES_PER_ORDER, OCCASION_TAGS, PATTERNS, RETURN_WINDOW_DAYS, SORTS, STANDARD_SHIPPING, SWATCH_SHIPPING, USAGE_TAGS, WEAVE_TYPES,
} from '@threadkart/shared';

export const VOCAB_PATH = resolve(import.meta.dirname, '../../ai-service/shopping_assistant/vocab.json');

export function buildVocab() {
  return {
    materials: MATERIALS,
    patterns: PATTERNS,
    colourFamilies: COLOUR_FAMILIES,
    usageTags: USAGE_TAGS,
    occasionTags: OCCASION_TAGS,
    weaveTypes: WEAVE_TYPES,
    sorts: SORTS,
    policy: {
      freeShippingThreshold: FREE_SHIPPING_THRESHOLD,
      standardShipping: STANDARD_SHIPPING,
      swatchShipping: SWATCH_SHIPPING,
      returnWindowDays: RETURN_WINDOW_DAYS,
      maxSwatchesPerOrder: MAX_SWATCHES_PER_ORDER,
    },
  };
}

export const serialise = () => `${JSON.stringify(buildVocab(), null, 2)}\n`;

if (process.argv[1]?.endsWith('export-vocab.ts')) {
  writeFileSync(VOCAB_PATH, serialise());
  console.log(`wrote ${VOCAB_PATH}`);
}
