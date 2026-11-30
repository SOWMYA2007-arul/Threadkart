import type { CategoryNode } from '@threadkart/shared';

/**
 * Category bar. Ready-made clothing groups are shown directly (with quick links to the busiest
 * ethnic categories); every other top-level category is fabric sold by the metre and goes in the
 * "Fabrics" menu. New top-level categories created by admins land in Fabrics unless listed here.
 */
export const CLOTHING_GROUPS = ['womens-ethnic', 'womens-western', 'mens-wear', 'nightwear'];
export const QUICK_LINKS = ['sarees', 'lehenga-cholis'];

/** Shorter labels for the bar; full names are used on category pages. */
const SHORT_LABEL: Record<string, string> = {
  "Women's Ethnic Wear": 'Ethnic Wear',
  "Women's Western Wear": 'Western Wear',
  "Men's Wear": 'Men',
  'Lehenga Cholis': 'Lehengas',
  'Polyester & Blends': 'Blends',
  'Printed Fabrics': 'Prints',
  'Embroidered Fabrics': 'Embroidered',
};

export interface NavItem {
  slug: string;
  label: string;
}

export function buildNav(tree: CategoryNode[]): { clothing: NavItem[]; fabrics: NavItem[] } {
  const live = tree.filter((c) => c.productCount > 0);
  const label = (c: CategoryNode) => ({ slug: c.slug, label: SHORT_LABEL[c.name] ?? c.name });
  const clothing: NavItem[] = [];
  for (const slug of CLOTHING_GROUPS) {
    const group = live.find((c) => c.slug === slug);
    if (!group) continue;
    clothing.push(label(group));
    if (slug === 'womens-ethnic') {
      for (const q of QUICK_LINKS) {
        const child = group.children.find((c) => c.slug === q && c.productCount > 0);
        if (child) clothing.push(label(child));
      }
    }
  }
  const fabrics = live.filter((c) => !CLOTHING_GROUPS.includes(c.slug)).map(label);
  return { clothing, fabrics };
}

/** Shown while the category API loads (or if it's down). */
export const FALLBACK_NAV = {
  clothing: [
    { label: 'Ethnic Wear', slug: 'womens-ethnic' },
    { label: 'Sarees', slug: 'sarees' },
    { label: 'Lehengas', slug: 'lehenga-cholis' },
    { label: 'Western Wear', slug: 'womens-western' },
    { label: 'Men', slug: 'mens-wear' },
    { label: 'Nightwear', slug: 'nightwear' },
  ],
  fabrics: [
    { label: 'Cotton', slug: 'cotton' },
    { label: 'Silk', slug: 'silk' },
    { label: 'Linen', slug: 'linen' },
    { label: 'Saree Materials', slug: 'saree-materials' },
    { label: 'Dress Materials', slug: 'dress-materials' },
    { label: 'Shirting & Suiting', slug: 'shirting-suiting' },
    { label: 'Prints', slug: 'printed-fabrics' },
    { label: 'Embroidered', slug: 'embroidered-fabrics' },
    { label: 'Home Furnishing', slug: 'home-furnishing' },
  ],
};
