/**
 * Fabric metre requirement calculator.
 *
 * Rule-based ESTIMATES drawn from common Indian tailoring allowances for an adult
 * "medium" size. Not AI. Every number below is a documented assumption, and the UI
 * always labels the result as an estimate to confirm with a tailor.
 *
 * Method
 *   1. Look up base metres for the garment at the narrowest standard width that is
 *      >= the fabric width (conservative: narrower fabric needs more length).
 *   2. Multiply by size factor and quantity.
 *   3. Add allowances: pattern matching (prints/stripes/checks) and shrinkage
 *      (natural fibres that are not pre-shrunk).
 *   4. Round UP to the seller's quantity step (e.g. 0.5 m).
 * Curtains and cushions are computed from dimensions instead of a lookup table.
 */

export type GarmentPreset =
  | 'KURTA'
  | 'SAREE_BLOUSE'
  | 'SALWAR'
  | 'DUPATTA'
  | 'LEHENGA_SKIRT'
  | 'SHIRT_FULL'
  | 'SHIRT_HALF'
  | 'TROUSER'
  | 'DRESS_MIDI';

/** metres needed at fabric widths of 36", 44" and 58"+ */
export const GARMENT_TABLE: Record<GarmentPreset, { label: string; m36: number; m44: number; m58: number }> = {
  KURTA: { label: 'Kurta (knee length)', m36: 2.75, m44: 2.5, m58: 2.0 },
  SAREE_BLOUSE: { label: 'Saree blouse', m36: 1.0, m44: 0.8, m58: 0.7 },
  SALWAR: { label: 'Salwar / churidar', m36: 2.75, m44: 2.5, m58: 2.0 },
  DUPATTA: { label: 'Dupatta', m36: 2.5, m44: 2.25, m58: 2.25 },
  LEHENGA_SKIRT: { label: 'Lehenga skirt', m36: 5.0, m44: 4.0, m58: 3.25 },
  SHIRT_FULL: { label: 'Shirt (full sleeve)', m36: 2.5, m44: 2.0, m58: 1.6 },
  SHIRT_HALF: { label: 'Shirt (half sleeve)', m36: 2.0, m44: 1.75, m58: 1.4 },
  TROUSER: { label: 'Trousers', m36: 2.5, m44: 2.25, m58: 1.25 },
  DRESS_MIDI: { label: 'Dress (midi)', m36: 3.25, m44: 2.75, m58: 2.25 },
};

export const SIZE_FACTOR = { S: 0.9, M: 1.0, L: 1.1, XL: 1.2, XXL: 1.3 } as const;
export type GarmentSize = keyof typeof SIZE_FACTOR;

export const PATTERN_MATCH_ALLOWANCE = 0.1; // +10% for prints, stripes, checks, directional designs
export const SHRINKAGE_ALLOWANCE = 0.05; // +5% for cotton/linen/silk that is not pre-shrunk
export const CURTAIN_FULLNESS = 2.0; // standard gathered curtains use 2x the window width
export const CURTAIN_HEM_ALLOWANCE_M = 0.3; // top heading + bottom hem per panel
export const SIDE_HEM_LOSS_IN = 4; // usable width lost to side hems per panel (inches)

export interface Allowances {
  patternMatch?: boolean;
  shrinkage?: boolean;
}

export interface MetreEstimate {
  metres: number; // final, rounded up to qtyStep
  rawMetres: number; // before rounding
  lines: { label: string; value: string }[]; // human-readable working
}

const roundUpTo = (value: number, step: number) => Math.ceil(value / step - 1e-9) * step;
const fmt = (n: number) => `${Number(n.toFixed(2))} m`;

export function widthBucket(widthInches: number): 36 | 44 | 58 {
  if (widthInches >= 58) return 58;
  if (widthInches >= 44) return 44;
  return 36;
}

function applyAllowances(base: number, a: Allowances, lines: MetreEstimate['lines']): number {
  let total = base;
  if (a.patternMatch) {
    total += base * PATTERN_MATCH_ALLOWANCE;
    lines.push({ label: 'Pattern matching (+10%)', value: fmt(base * PATTERN_MATCH_ALLOWANCE) });
  }
  if (a.shrinkage) {
    total += base * SHRINKAGE_ALLOWANCE;
    lines.push({ label: 'Shrinkage (+5%)', value: fmt(base * SHRINKAGE_ALLOWANCE) });
  }
  return total;
}

export function estimateGarment(opts: {
  garment: GarmentPreset;
  widthInches: number;
  size?: GarmentSize;
  quantity?: number;
  qtyStep?: number;
  allowances?: Allowances;
}): MetreEstimate {
  const { garment, widthInches, size = 'M', quantity = 1, qtyStep = 0.5, allowances = {} } = opts;
  if (!(widthInches > 0)) throw new Error('Fabric width must be positive');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 500) throw new Error('Quantity must be 1–500');
  const row = GARMENT_TABLE[garment];
  const bucket = widthBucket(widthInches);
  const perPiece = bucket === 58 ? row.m58 : bucket === 44 ? row.m44 : row.m36;
  const lines: MetreEstimate['lines'] = [
    { label: `${row.label} at ${bucket}"${bucket === 58 ? '+' : ''} width`, value: fmt(perPiece) },
  ];
  let base = perPiece * SIZE_FACTOR[size];
  if (size !== 'M') lines.push({ label: `Size ${size} (×${SIZE_FACTOR[size]})`, value: fmt(base) });
  base *= quantity;
  if (quantity > 1) lines.push({ label: `× ${quantity} pieces`, value: fmt(base) });
  const raw = applyAllowances(base, allowances, lines);
  const metres = roundUpTo(raw, qtyStep);
  lines.push({ label: `Rounded up to ${qtyStep} m steps`, value: fmt(metres) });
  return { metres, rawMetres: raw, lines };
}

export function estimateCurtains(opts: {
  windowWidthCm: number;
  dropCm: number;
  widthInches: number;
  windows?: number;
  qtyStep?: number;
  allowances?: Allowances;
}): MetreEstimate & { panels: number } {
  const { windowWidthCm, dropCm, widthInches, windows = 1, qtyStep = 0.5, allowances = {} } = opts;
  if (!(windowWidthCm > 0 && dropCm > 0 && widthInches > SIDE_HEM_LOSS_IN)) throw new Error('Enter window width, drop and fabric width');
  const usableWidthCm = (widthInches - SIDE_HEM_LOSS_IN) * 2.54;
  const panelsPerWindow = Math.max(2, Math.ceil((windowWidthCm * CURTAIN_FULLNESS) / usableWidthCm));
  const panels = panelsPerWindow * windows;
  const cutLength = dropCm / 100 + CURTAIN_HEM_ALLOWANCE_M;
  const base = panels * cutLength;
  const lines: MetreEstimate['lines'] = [
    { label: `${panelsPerWindow} panels per window (2× fullness)`, value: `${panels} panels` },
    { label: `Cut length per panel (drop + ${CURTAIN_HEM_ALLOWANCE_M * 100} cm hems)`, value: fmt(cutLength) },
    { label: 'Fabric before allowances', value: fmt(base) },
  ];
  const raw = applyAllowances(base, allowances, lines);
  const metres = roundUpTo(raw, qtyStep);
  lines.push({ label: `Rounded up to ${qtyStep} m steps`, value: fmt(metres) });
  return { metres, rawMetres: raw, lines, panels };
}

/** Cushion covers: front + back + 2 cm seam allowance on each side, nested across the fabric width. */
export function estimateCushions(opts: { sizeCm: number; count: number; widthInches: number; qtyStep?: number }): MetreEstimate {
  const { sizeCm, count, widthInches, qtyStep = 0.5 } = opts;
  if (!(sizeCm > 0 && count >= 1 && widthInches > 0)) throw new Error('Enter cushion size, count and fabric width');
  const pieceCm = sizeCm + 4;
  const perRow = Math.floor((widthInches * 2.54) / pieceCm);
  if (perRow < 1) throw new Error('Fabric is narrower than one cushion panel');
  const rows = Math.ceil((count * 2) / perRow);
  const raw = (rows * pieceCm) / 100;
  const metres = roundUpTo(raw, qtyStep);
  return {
    metres,
    rawMetres: raw,
    lines: [
      { label: `${count * 2} panels of ${pieceCm} cm (incl. seams)`, value: `${perRow} across the width` },
      { label: `${rows} rows`, value: fmt(raw) },
      { label: `Rounded up to ${qtyStep} m steps`, value: fmt(metres) },
    ],
  };
}
