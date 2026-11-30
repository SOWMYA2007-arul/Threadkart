import { describe, expect, it } from 'vitest';
import { detectSupport } from '../src/modules/ai/support.js';

describe('assistant: which questions are support questions', () => {
  it.each([
    ['When will my order arrive?', 'order_status'],
    ['when will my dress come', 'order_status'],
    ['where is my saree order', 'order_status'],
    ['Track my parcel', 'order_status'],
    ['mera order kab aayega', 'order_status'],
    ['status of TK-2026-002797', 'order_status'],
    ['my kurti has not arrived yet', 'order_status'],
    ['I want to cancel my order', 'cancel'],
    ['how do I return a kurti that doesn’t fit', 'return'],
    ['where is my refund', 'refund'],
    ['money was deducted but order failed', 'payment'],
    ['payment failed but amount debited', 'payment'],
    ['do you have cash on delivery?', 'cod'],
    ['any coupon codes?', 'coupons'],
    ['what are the shipping charges', 'shipping'],
    ['how many days for delivery to Kochi', 'shipping'],
    ['which size should I buy', 'sizes'],
    ['how can I sell my sarees here', 'sell'],
    ['I forgot my password', 'account'],
    ['can I search with a photo', 'photo_search'],
    ['how do I contact customer care', 'contact'],
    ['is threadkart genuine?', 'about'],
  ])('%s → %s', (q, topic) => {
    expect(detectSupport(q)).toBe(topic);
  });

  it.each(['red silk saree for a wedding under 5000', 'cotton kurti for summer', 'soft fabric for a baby frock', 'lehenga in pastel colours', 'show me georgette dupattas'])(
    'leaves shopping questions to product search: %s',
    (q) => expect(detectSupport(q)).toBeNull(),
  );
});
