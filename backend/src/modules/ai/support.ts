/**
 * Customer-support answers for the assistant: "when will my order arrive?", "how do I return this?",
 * "which coupons can I use?", "how do I sell here?".
 *
 * These are answered from the database and the platform's own rules, not by the language model:
 * the answer must be exactly right (dates, tracking numbers, refund amounts), and a customer's orders
 * are personal data that is never sent to an LLM. Questions about a customer's own orders need them to
 * be signed in; only their own orders are ever read.
 */
import {
  FREE_SHIPPING_THRESHOLD,
  formatDeliveryWindow,
  RETURN_WINDOW_DAYS,
  STANDARD_SHIPPING,
  SWATCH_SHIPPING,
  type AssistantAction,
} from '@threadkart/shared';
import { pool } from '../../db/pool.js';

export type SupportTopic =
  | 'order_status' | 'cancel' | 'return' | 'refund' | 'payment'
  | 'shipping' | 'coupons' | 'sizes' | 'sell' | 'account' | 'contact' | 'about' | 'photo_search' | 'cod';

export interface SupportAnswer {
  topic: SupportTopic;
  text: string;
  actions: AssistantAction[];
  followUps: string[];
}

const MINE = String.raw`(my|mine|meri|mera|mere|i)`;
/** First match wins, so more specific topics come first. */
const RULES: [SupportTopic, RegExp][] = [
  ['refund', new RegExp(String.raw`\brefund|money back|paisa wapas|amount (not )?(credited|received)`, 'i')],
  ['return', /\b(return|exchange|send (it )?back|wrong size|doesn.?t fit|replace(ment)?)\b/i],
  ['cancel', /\bcancel/i],
  ['payment', /\b(payment|paid|pay|upi|card|deducted|debited|transaction)\b.*\b(fail|failed|declined|pending|stuck|deducted|debited|not (go|went)|issue|problem|error)|\b(money|amount) (was |got )?(deducted|debited)/i],
  ['order_status', new RegExp(String.raw`\b(track|tracking|where('?s| is) ${MINE}|order status|status of ${MINE}|delivery (date|status)|when (will|would|do|does|can) (${MINE}|it|they|the)\b.*\b(arrive|come|reach|deliver|get|ship)|kab (aayega|aayegi|milega|milegi|tak)|${MINE} (order|parcel|package|dress|saree|kurti|lehenga|delivery|shipment)\b.*\b(arrive|come|reach|deliver|late|delay|status|where|when)|not (yet )?(arrived|delivered|received)|TK-\d{4}-\d{6})`, 'i')],
  ['cod', /\b(cod|cash on delivery|pay on delivery)\b/i],
  ['coupons', /\b(coupon|promo|discount code|offer code|voucher)s?\b/i],
  ['shipping', /\b(shipping|delivery) (charge|charges|fee|cost|time|days)|\bfree (shipping|delivery)|how (long|many days)\b.*\b(deliver|delivery|ship|arrive)|do you (ship|deliver)/i],
  ['sizes', /\b(size chart|size guide|which size|what size|my size|sizing|measurements?)\b/i],
  ['sell', /\b(sell|become a seller|seller account|list my (products|fabric|sarees)|open a shop|vendor)\b/i],
  ['account', /\b(password|log ?in|sign ?in|account|email (not )?verif|verify (my )?email|otp)\b/i],
  ['photo_search', /\b(photo|image|picture|camera)\b.*\b(search|find|upload)|\b(search|find)\b.*\b(by|with|from) (a )?(photo|image|picture)/i],
  ['contact', /\b(contact|customer care|support team|helpline|talk to (a )?(human|person|agent)|complain|complaint)\b/i],
  ['about', /\b(what is threadkart|about threadkart|who (are|runs) you|is (this|threadkart) (safe|genuine|real|legit))\b/i],
];

export function detectSupport(message: string): SupportTopic | null {
  for (const [topic, re] of RULES) if (re.test(message)) return topic;
  return null;
}

const ORDER_NO = /\bTK-\d{4}-\d{6}\b/i;
const fmtDay = (d: string) => formatDeliveryWindow(d, d);
const day = (v: Date | string | null) => (v ? new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');
const inr = (n: number) => `₹${Number(n).toLocaleString('en-IN')}`;
const SIGN_IN: AssistantAction = { label: 'Sign in', to: '/login?next=/assistant' };

interface SellerOrderRow {
  order_id: string; order_number: string; placed_at: Date; order_status: string;
  status: string; seller: string; seller_location: string | null; items: string;
  eta_from: string | null; eta_to: string | null; carrier: string | null; tracking: string | null; courier_eta: string | null;
  shipped_at: Date | null; delivered_at: Date | null;
}

/** The customer's recent seller orders (their own only), newest first. */
async function recentSellerOrders(userId: string, orderNumber?: string): Promise<SellerOrderRow[]> {
  const { rows } = await pool.query<SellerOrderRow>(
    `SELECT o.id AS order_id, o.order_number, o.placed_at, o.status AS order_status, so.status, s.business_name AS seller, s.display_location AS seller_location,
            (SELECT string_agg(oi.product_name, ', ' ORDER BY oi.product_name) FROM order_items oi WHERE oi.seller_order_id = so.id) AS items,
            to_char(so.delivery_eta_from, 'YYYY-MM-DD') AS eta_from, to_char(so.delivery_eta_to, 'YYYY-MM-DD') AS eta_to,
            sh.carrier, sh.tracking_number AS tracking, to_char(sh.estimated_delivery, 'YYYY-MM-DD') AS courier_eta, sh.shipped_at, sh.delivered_at
       FROM orders o JOIN seller_orders so ON so.order_id = o.id JOIN sellers s ON s.id = so.seller_id
       LEFT JOIN LATERAL (SELECT * FROM shipments WHERE seller_order_id = so.id ORDER BY created_at DESC LIMIT 1) sh ON true
      WHERE o.user_id = $1 AND ($2::text IS NULL OR o.order_number = upper($2))
      ORDER BY o.placed_at DESC, so.created_at LIMIT 12`,
    [userId, orderNumber ?? null],
  );
  return rows;
}

const ACTIVE = ['CONFIRMED', 'PROCESSING', 'SHIPPED'];

/** One line about where a seller's part of an order is. */
function whereIsIt(r: SellerOrderRow): string {
  const what = r.items.length > 60 ? `${r.items.slice(0, 57)}…` : r.items;
  const eta = r.courier_eta ? fmtDay(r.courier_eta) : r.eta_from && r.eta_to ? formatDeliveryWindow(r.eta_from, r.eta_to) : null;
  switch (r.status) {
    case 'PENDING': return `• ${what}: waiting for payment. Complete the payment to confirm it.`;
    case 'CONFIRMED': return `• ${what} from ${r.seller}: confirmed; the seller will pack it soon.${eta ? ` Expected ${eta}.` : ''}`;
    case 'PROCESSING': return `• ${what} from ${r.seller}: being packed now.${eta ? ` Expected ${eta}.` : ''}`;
    case 'SHIPPED': return `• ${what} from ${r.seller}: on the way${r.carrier ? ` with ${r.carrier}` : ''}${r.tracking ? ` (tracking ${r.tracking})` : ''}.${eta ? ` Expected ${eta}.` : ''}`;
    case 'DELIVERED': return `• ${what} from ${r.seller}: delivered${r.delivered_at ? ` on ${day(r.delivered_at)}` : ''}.`;
    case 'CANCELLED': return `• ${what} from ${r.seller}: cancelled.`;
    case 'RETURN_REQUESTED': return `• ${what} from ${r.seller}: return requested; the seller is reviewing it.`;
    case 'RETURNED': return `• ${what} from ${r.seller}: returned.`;
    default: return `• ${what} from ${r.seller}: ${r.status.toLowerCase().replace(/_/g, ' ')}.`;
  }
}

function groupByOrder(rows: SellerOrderRow[]) {
  const m = new Map<string, SellerOrderRow[]>();
  for (const r of rows) m.set(r.order_id, [...(m.get(r.order_id) ?? []), r]);
  return [...m.values()];
}

async function orderStatus(userId: string, message: string): Promise<Omit<SupportAnswer, 'topic'>> {
  const number = ORDER_NO.exec(message)?.[0];
  const rows = await recentSellerOrders(userId, number);
  if (!rows.length) {
    return number
      ? { text: `I couldn't find an order ${number.toUpperCase()} on your account. Check the number in your confirmation email, or see all your orders.`, actions: [{ label: 'My orders', to: '/account/orders' }], followUps: [] }
      : { text: 'You haven’t placed any orders yet. When you do, I can tell you where each one is and when it will arrive.', actions: [{ label: 'Start shopping', to: '/collections' }], followUps: ['Show me cotton kurtis under ₹1000'] };
  }
  const orders = groupByOrder(rows);
  const onTheWay = number ? orders : orders.filter((parts) => parts.some((p) => ACTIVE.includes(p.status)));
  if (!onTheWay.length) {
    const last = orders[0]!;
    return {
      text: `Nothing is on the way right now. Your last order, ${last[0]!.order_number} (placed ${day(last[0]!.placed_at)}):\n${last.map(whereIsIt).join('\n')}`,
      actions: [{ label: `Open ${last[0]!.order_number}`, to: `/account/orders/${last[0]!.order_id}` }],
      followUps: ['How do returns work?'],
    };
  }
  const blocks = onTheWay.slice(0, 3).map((parts) => `${parts[0]!.order_number} (placed ${day(parts[0]!.placed_at)}):\n${parts.map(whereIsIt).join('\n')}`);
  const intro = onTheWay.length === 1 ? 'Here’s your order on the way:' : `You have ${onTheWay.length} orders on the way:`;
  return {
    text: `${intro}\n\n${blocks.join('\n\n')}\n\nDates are estimates from the seller’s city to your address; once a parcel ships, the courier’s date replaces it.`,
    actions: onTheWay.slice(0, 3).map((parts) => ({ label: `Open ${parts[0]!.order_number}`, to: `/account/orders/${parts[0]!.order_id}` })),
    followUps: ['Can I cancel an order?', 'How do returns work?'],
  };
}

async function cancelHelp(userId: string): Promise<Omit<SupportAnswer, 'topic'>> {
  const rows = (await recentSellerOrders(userId)).filter((r) => ['CONFIRMED', 'PROCESSING'].includes(r.status));
  const policy = 'You can cancel any item until the seller ships it: open the order and tap Cancel. The refund goes back to your original payment method, usually within 5–7 working days. Once shipped, you can return it after delivery instead.';
  if (!rows.length) return { text: `${policy}\n\nNone of your orders can be cancelled right now (they’ve shipped, been delivered, or were already cancelled).`, actions: [{ label: 'My orders', to: '/account/orders' }], followUps: ['How do returns work?'] };
  const orders = groupByOrder(rows);
  return {
    text: `${policy}\n\nThese can still be cancelled:\n${orders.map((p) => `${p[0]!.order_number}: ${p.map((r) => r.items).join(', ')}`).join('\n')}`,
    actions: orders.slice(0, 3).map((p) => ({ label: `Open ${p[0]!.order_number}`, to: `/account/orders/${p[0]!.order_id}` })),
    followUps: [],
  };
}

async function returnHelp(userId: string | null): Promise<Omit<SupportAnswer, 'topic'>> {
  const policy = `Returns: within ${RETURN_WINDOW_DAYS} days of delivery, for unused items with tags (swatches and custom-stitched pieces can’t be returned). Open the order, tap Return on the item and give a reason. The seller approves it, the courier collects it, and you’re refunded once it arrives back.`;
  if (!userId) return { text: `${policy}\n\nSign in and I’ll tell you which of your items can still be returned.`, actions: [SIGN_IN], followUps: [] };
  const { rows } = await pool.query<{ order_id: string; order_number: string; items: string; until: Date }>(
    `SELECT o.id AS order_id, o.order_number, string_agg(DISTINCT oi.product_name, ', ') AS items, max(h.created_at) + make_interval(days => $2) AS until
       FROM orders o JOIN seller_orders so ON so.order_id = o.id JOIN order_items oi ON oi.seller_order_id = so.id
       JOIN order_status_history h ON h.seller_order_id = so.id AND h.to_status = 'DELIVERED'
      WHERE o.user_id = $1 AND so.status = 'DELIVERED' AND NOT oi.is_swatch
      GROUP BY o.id HAVING max(h.created_at) > now() - make_interval(days => $2) ORDER BY until LIMIT 5`,
    [userId, RETURN_WINDOW_DAYS],
  );
  if (!rows.length) return { text: `${policy}\n\nNone of your delivered items are inside the ${RETURN_WINDOW_DAYS}-day return window right now.`, actions: [{ label: 'My orders', to: '/account/orders' }], followUps: [] };
  return {
    text: `${policy}\n\nYou can still return:\n${rows.map((r) => `${r.order_number}: ${r.items} (until ${day(r.until)})`).join('\n')}`,
    actions: rows.slice(0, 3).map((r) => ({ label: `Return from ${r.order_number}`, to: `/account/orders/${r.order_id}` })),
    followUps: ['Where is my refund?'],
  };
}

async function refundHelp(userId: string | null): Promise<Omit<SupportAnswer, 'topic'>> {
  const policy = 'Refunds go back to the original payment method (UPI, card or net banking), usually within 5–7 working days after the seller receives a return or an item is cancelled.';
  if (!userId) return { text: `${policy}\n\nSign in and I’ll check your refunds.`, actions: [SIGN_IN], followUps: [] };
  const { rows } = await pool.query<{ order_id: string; order_number: string; amount: number; status: string; created_at: Date }>(
    `SELECT o.id AS order_id, o.order_number, r.amount::float8 AS amount, r.status, r.created_at
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
      WHERE o.user_id = $1 ORDER BY r.created_at DESC LIMIT 5`,
    [userId],
  );
  if (!rows.length) return { text: `${policy}\n\nYou don’t have any refunds yet.`, actions: [{ label: 'My orders', to: '/account/orders' }], followUps: ['How do returns work?'] };
  const label = (s: string) => ({ PENDING: 'being processed', PROCESSED: 'sent to your bank', SUCCEEDED: 'completed', FAILED: 'failed (our team will retry)' })[s] ?? s.toLowerCase();
  return {
    text: `${policy}\n\nYour refunds:\n${rows.map((r) => `• ${inr(r.amount)} for ${r.order_number} (${day(r.created_at)}): ${label(r.status)}`).join('\n')}`,
    actions: [{ label: `Open ${rows[0]!.order_number}`, to: `/account/orders/${rows[0]!.order_id}` }],
    followUps: [],
  };
}

async function paymentHelp(userId: string | null): Promise<Omit<SupportAnswer, 'topic'>> {
  const policy = 'If a payment fails, your order stays reserved for 15 minutes so you can try again from the order page. If money left your account but the order isn’t confirmed, the bank reverses it automatically, usually within 5–7 working days. You are never charged twice for one order.';
  if (!userId) return { text: policy, actions: [SIGN_IN], followUps: [] };
  const { rows } = await pool.query<{ id: string; order_number: string; status: string }>(
    `SELECT id, order_number, status FROM orders WHERE user_id = $1 AND status = 'PENDING' AND placed_at > now() - interval '2 days' ORDER BY placed_at DESC LIMIT 3`,
    [userId],
  );
  return {
    text: rows.length ? `${policy}\n\nWaiting for payment: ${rows.map((r) => r.order_number).join(', ')}.` : policy,
    actions: rows.map((r) => ({ label: `Pay for ${r.order_number}`, to: `/account/orders/${r.id}` })),
    followUps: [],
  };
}

async function coupons(): Promise<Omit<SupportAnswer, 'topic'>> {
  const { rows } = await pool.query<{ code: string; description: string }>(
    `SELECT code, description FROM coupons WHERE is_active AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())
       AND (usage_limit IS NULL OR used_count < usage_limit) ORDER BY code`,
  ).catch(() => ({ rows: [] as { code: string; description: string }[] }));
  if (!rows.length) return { text: 'There are no coupons running right now. Wholesale tiers lower the price automatically when you buy more.', actions: [], followUps: [] };
  return {
    text: `Coupons you can use now (enter the code in your cart):\n${rows.map((c) => `• ${c.code}: ${c.description}`).join('\n')}\n\nEach coupon can be used once per account. Wholesale tier prices apply automatically on top.`,
    actions: [{ label: 'Go to cart', to: '/cart' }],
    followUps: [],
  };
}

const STATIC: Partial<Record<SupportTopic, Omit<SupportAnswer, 'topic'>>> = {
  shipping: {
    text: `Shipping: free on orders of ₹${FREE_SHIPPING_THRESHOLD} or more from a seller; otherwise ₹${STANDARD_SHIPPING} per seller (swatch-only orders ₹${SWATCH_SHIPPING}).\n\nDelivery time depends on distance: sellers pack in 1–2 working days, then it’s usually 1–2 days in the same city, 2–4 days within a region, 4–6 days across India and up to 8 days to the North-East, J&K and the islands. Couriers deliver Monday to Saturday. Each product page shows the expected date for your address, and your order page keeps it updated.`,
    actions: [], followUps: ['Where is my order?'],
  },
  cod: {
    text: 'Cash on delivery isn’t available. You can pay securely by UPI, debit or credit card, or net banking. Card details are handled by the payment gateway and never stored by ThreadKart.',
    actions: [], followUps: [],
  },
  sizes: {
    text: 'Ready-made clothes list their sizes on the product page (XS–XXL for most kurtis, dresses and tops; 34–42 for blouses). Pick your usual size; reviews often say whether a piece runs small or large. If it doesn’t fit, unworn items can be exchanged or returned within 7 days of delivery. Sarees, dupattas and fabric by the metre are free-size; the metre calculator on fabric pages tells you how much to buy for a kurta, blouse or lehenga.',
    actions: [], followUps: ['How do returns work?'],
  },
  sell: {
    text: 'To sell on ThreadKart: tap “Sell on ThreadKart”, create a business account, then upload your GST certificate, PAN and bank proof. Our team reviews them (usually 1–2 working days). Once approved, add listings with photos, prices, sizes and stock; each new listing is checked before it goes live. You then get orders, packing slips, low-stock alerts, sales analytics and demand forecasts in your seller dashboard.',
    actions: [{ label: 'Become a seller', to: '/sell' }], followUps: [],
  },
  account: {
    text: 'Change your password any time under Profile & password (in the account menu at the top right). Forgot it? Use “Forgot password” on the sign-in page and we’ll email you a reset link (valid 30 minutes). To place orders you need to verify your email: the link is in your welcome email, and you can resend it from Profile & password.',
    actions: [{ label: 'Profile & password', to: '/account' }, { label: 'Forgot password', to: '/forgot-password' }], followUps: [],
  },
  photo_search: {
    text: 'Tap the camera icon in the search bar and upload a photo: a saree or kurti you love, an Instagram screenshot, or a close-up of a fabric. We show similar products in stock. Cropping to just the outfit or fabric gives better matches.',
    actions: [{ label: 'Search by photo', to: '/image-search' }], followUps: [],
  },
  contact: {
    text: 'For an order problem, the fastest way is the “Need help?” box on the order page: it goes to the seller and our support team with your order details attached. You can also raise a dispute there if a parcel arrived damaged or something is missing. For anything else, use the contact page.',
    actions: [{ label: 'My orders', to: '/account/orders' }, { label: 'Contact', to: '/help/contact' }], followUps: [],
  },
  about: {
    text: 'ThreadKart is a marketplace for Indian clothing and fabric: sarees, lehengas, suits, kurtis and more, plus fabric by the metre, sold directly by weavers, small brands and wholesalers. Every seller’s business documents are checked before they can sell, payments go through a secure gateway, and you can return unused items within 7 days. (This is a student portfolio project with fictional sample sellers, not a live store.)',
    actions: [], followUps: ['How long does delivery take?'],
  },
};

const NEEDS_SIGN_IN: SupportTopic[] = ['order_status', 'cancel'];

/** Answers a support question. `userId` is set only for a signed-in customer. */
export async function answerSupport(topic: SupportTopic, message: string, userId: string | null): Promise<SupportAnswer> {
  if (!userId && NEEDS_SIGN_IN.includes(topic)) {
    return {
      topic,
      text: topic === 'cancel'
        ? 'You can cancel any item until the seller ships it. Sign in and I’ll show you which of your orders can still be cancelled.'
        : 'Sign in and I’ll look up your orders: where each parcel is, the courier and tracking number, and the expected delivery date.',
      actions: [SIGN_IN],
      followUps: ['How long does delivery take?'],
    };
  }
  const out =
    topic === 'order_status' ? await orderStatus(userId!, message)
    : topic === 'cancel' ? await cancelHelp(userId!)
    : topic === 'return' ? await returnHelp(userId)
    : topic === 'refund' ? await refundHelp(userId)
    : topic === 'payment' ? await paymentHelp(userId)
    : topic === 'coupons' ? await coupons()
    : STATIC[topic]!;
  return { topic, ...out };
}
