/** Commerce contracts: addresses, cart, checkout, payments, orders, reviews, notifications. */
import { z } from 'zod';
import { attributionSchema, type PriceUnit } from './catalogue.js';

export const INDIAN_STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir',
  'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
] as const;

export const addressSchema = z.object({
  label: z.string().trim().min(1).max(40).default('Home'),
  recipientName: z.string().trim().min(2, 'Enter the recipient’s name').max(120),
  phone: z.string().trim().regex(/^(\+91)?[6-9][0-9]{9}$/, 'Enter a valid 10-digit mobile number'),
  line1: z.string().trim().min(3, 'Enter house / building and street').max(200),
  line2: z.string().trim().max(200).optional().transform((v) => v || undefined),
  city: z.string().trim().min(2, 'Enter the city').max(80),
  state: z.enum(INDIAN_STATES, { error: 'Choose a state' }),
  postalCode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit PIN code'),
  isDefault: z.boolean().optional(),
});
export type AddressInput = z.input<typeof addressSchema>;
export interface Address extends Omit<z.output<typeof addressSchema>, 'isDefault' | 'line2'> {
  id: string;
  line2: string | null;
  isDefault: boolean;
}

// ---------------------------------------------------------------- cart

export const MAX_SWATCHES_PER_ORDER = 5;
/** Platform policy (shown to shoppers and quoted by the assistant). */
export const FREE_SHIPPING_THRESHOLD = 999;
export const STANDARD_SHIPPING = 79;
export const SWATCH_SHIPPING = 40;
export const RETURN_WINDOW_DAYS = 7;

export const cartAddSchema = z.object({
  variantId: z.uuid(),
  quantity: z.coerce.number().positive().max(10_000).optional(),
  swatch: z.boolean().optional().default(false),
  attribution: attributionSchema.optional(),
});

export const wishlistAddSchema = z.object({ productId: z.uuid(), attribution: attributionSchema.optional() });
export type WishlistAddInput = z.input<typeof wishlistAddSchema>;
export type CartAddInput = z.input<typeof cartAddSchema>;

export const cartUpdateSchema = z.object({ quantity: z.coerce.number().positive().max(10_000) });

export type CartIssueCode = 'UNAVAILABLE' | 'OUT_OF_STOCK' | 'INSUFFICIENT_STOCK' | 'BELOW_MOQ' | 'BAD_STEP' | 'SWATCH_UNAVAILABLE' | 'TOO_MANY_SWATCHES';

export interface CartLine {
  id: string;
  productId: string;
  productSlug: string;
  name: string;
  variantId: string;
  variantLabel: string;
  colourHex: string | null;
  image: string | null;
  priceUnit: PriceUnit;
  isSwatch: boolean;
  quantity: number;
  unitPrice: number;
  basePrice: number;
  lineTotal: number;
  moq: number;
  qtyStep: number;
  available: number;
  seller: { slug: string; name: string };
  nextTier: { minQuantity: number; unitPrice: number } | null;
  issue: { code: CartIssueCode; message: string } | null;
}

export interface MoneySummary {
  itemsTotal: number; // incl. GST
  taxIncluded: number; // GST portion inside itemsTotal
  shipping: number;
  discount: number;
  grandTotal: number;
}

export interface CartView {
  lines: CartLine[];
  groups: { seller: { slug: string; name: string; location: string | null }; lineIds: string[]; itemsTotal: number; shipping: number; freeShippingGap: number }[];
  summary: MoneySummary;
  coupon: { code: string; description: string | null; discount: number } | null;
  couponError: string | null;
  canCheckout: boolean;
  count: number;
}

// ---------------------------------------------------------------- checkout & payment

export const checkoutSchema = z.object({
  addressId: z.uuid({ error: 'Choose a delivery address' }),
  couponCode: z.string().trim().toUpperCase().max(40).optional().transform((v) => v || undefined),
  /** Client-generated key; resubmitting with the same key returns the same order. */
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
});
export type CheckoutInput = z.input<typeof checkoutSchema>;

export interface PaymentSession {
  provider: 'RAZORPAY' | 'MOCK';
  keyId: string;
  providerOrderId: string;
  amountPaise: number;
  currency: 'INR';
  expiresAt: string;
  prefill: { name: string; email: string; contact: string | null };
}

export interface CheckoutResponse {
  orderId: string;
  orderNumber: string;
  grandTotal: number;
  payment: PaymentSession;
}

export const verifyPaymentSchema = z.object({
  orderId: z.uuid(),
  razorpayOrderId: z.string().min(5).max(64),
  razorpayPaymentId: z.string().min(5).max(64),
  razorpaySignature: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid signature'),
});
export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;

export const paymentFailedSchema = z.object({
  orderId: z.uuid(),
  reason: z.string().trim().max(300).optional(),
  razorpayPaymentId: z.string().max(64).optional(),
});

// ---------------------------------------------------------------- orders

export type OrderStatus = 'PENDING' | 'CONFIRMED' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED' | 'RETURN_REQUESTED' | 'RETURNED' | 'REFUNDED';
export type PaymentStatus = 'CREATED' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED';

export const cancelOrderSchema = z.object({
  sellerOrderId: z.uuid().optional(),
  reason: z.string().trim().min(3, 'Tell us why you are cancelling').max(300),
});

export const returnRequestSchema = z.object({
  orderItemId: z.uuid(),
  quantity: z.coerce.number().positive(),
  reason: z.string().trim().min(10, 'Please describe the problem (at least 10 characters)').max(1000),
});

export interface OrderSummary {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  placedAt: string;
  grandTotal: number;
  itemCount: number;
  images: string[];
  sellerCount: number;
  /** Latest promised (or courier) delivery date while the order is on its way; null otherwise. */
  arrivingBy: string | null;
}

export interface OrderItemView {
  id: string;
  productId: string | null;
  productSlug: string | null;
  productName: string;
  variantLabel: string | null;
  sku: string;
  image: string | null;
  isSwatch: boolean;
  priceUnit: PriceUnit;
  unitPrice: number;
  quantity: number;
  taxRate: number;
  lineSubtotal: number;
  lineTax: number;
  lineTotal: number;
  canReview: boolean;
  canReturn: boolean;
}

export interface SellerOrderView {
  id: string;
  status: OrderStatus;
  seller: { slug: string; name: string; location: string | null; gstin: string | null };
  invoiceNumber: string | null;
  invoicedAt: string | null;
  subtotal: number;
  taxTotal: number;
  shipping: number;
  discount: number;
  total: number;
  items: OrderItemView[];
  history: { status: OrderStatus; at: string; note: string | null }[];
  shipment: { carrier: string | null; trackingNumber: string | null; trackingUrl: string | null; status: string; estimatedDelivery: string | null } | null;
  /** The window promised at checkout ("arrives between"), replaced by the courier's date once shipped. */
  deliveryEstimate: { earliest: string; latest: string } | null;
  canCancel: boolean;
}

export interface OrderDetail {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  placedAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  reservationExpiresAt: string | null;
  shippingAddress: Omit<Address, 'id' | 'isDefault'>;
  summary: MoneySummary & { subtotalExTax: number };
  coupon: string | null;
  payment: { status: PaymentStatus; method: string | null; provider: string; paidAt: string | null } | null;
  refunds: { amount: number; status: string; reason: string; createdAt: string }[];
  returns: { id: string; orderItemId: string; quantity: number; status: string; reason: string; createdAt: string }[];
  sellerOrders: SellerOrderView[];
  canPay: boolean;
}

// ---------------------------------------------------------------- reviews

export const reviewSchema = z.object({
  rating: z.coerce.number().int().min(1, 'Choose a rating').max(5),
  title: z.string().trim().max(120).optional().transform((v) => v || undefined),
  body: z.string().trim().max(3000).optional().transform((v) => v || undefined),
});
export type ReviewInput = z.input<typeof reviewSchema>;

export interface ReviewView {
  id: string;
  rating: number;
  title: string | null;
  body: string | null;
  authorName: string; // first name + initial only
  createdAt: string;
  verifiedPurchase: true;
}

export interface ReviewListResponse {
  items: ReviewView[];
  total: number;
  average: number;
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
  page: number;
  pageCount: number;
}

// ---------------------------------------------------------------- notifications

export interface NotificationView {
  id: number;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}
