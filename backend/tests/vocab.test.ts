import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { serialise, VOCAB_PATH } from '../scripts/export-vocab.js';

describe('AI service vocabulary', () => {
  it('ai-service/shopping_assistant/vocab.json matches the shared constants (run `npm run export-vocab`)', () => {
    expect(readFileSync(VOCAB_PATH, 'utf8')).toBe(serialise());
  });
});
