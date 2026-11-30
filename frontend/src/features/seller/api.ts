import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { OrderStatus, PriceUnit, ProductInputParsed, SellerAnalytics, SellerStatus } from '@threadkart/shared';
import { api } from '../../lib/api';

export type ProductStatus = 'DRAFT' | 'PENDING_REVIEW' | 'ACTIVE' | 'REJECTED' | 'ARCHIVED';

export interface SellerMe {
  id: string;
  businessName: string;
  slug: string;
  sellerType: string;
  gstin: string | null;
  status: SellerStatus;
  description: string | null;
  displayLocation: string | null;
  rejectionReason: string | null;
  createdAt: string;
  productCount: number;
  documents: { id: string; documentType: string; fileName: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED'; notes: string | null; createdAt: string }[];
}

export interface SellerProductRow {
  id: string;
  name: string;
  slug: string;
  status: ProductStatus;
  priceUnit: PriceUnit;
  updatedAt: string;
  rejectionReason: string | null;
  category: string;
  image: string | null;
  priceMin: number | null;
  variants: number;
  available: number;
}

export interface EditableProduct {
  id: string;
  slug: string;
  status: ProductStatus;
  rejectionReason: string | null;
  submittedAt: string | null;
  publishedAt: string | null;
  seller: { name: string; slug: string };
  input: Omit<ProductInputParsed, 'variants'> & { variants: (ProductInputParsed['variants'][number] & { id: string })[] };
  stock: Record<string, { sku: string; onHand: number; reserved: number }>;
  images: { id: string; url: string; alt: string | null; variantId: string | null; isPrimary: boolean; width: number | null; height: number | null }[];
}

export interface InventoryRow {
  variantId: string;
  sku: string;
  colourName: string | null;
  sizeLabel: string | null;
  colourHex: string | null;
  isActive: boolean;
  productId: string;
  productName: string;
  productStatus: ProductStatus;
  priceUnit: PriceUnit;
  onHand: number;
  reserved: number;
  available: number;
  threshold: number;
  isLow: boolean;
}

export interface SellerOrderRow {
  id: string;
  status: OrderStatus;
  createdAt: string;
  orderNumber: string;
  placedAt: string;
  customerFirstName: string;
  city: string;
  itemCount: number;
  total: number;
  openReturns: number;
}

export interface SellerOrderDetail {
  id: string;
  status: OrderStatus;
  orderNumber: string;
  placedAt: string;
  invoiceNumber: string | null;
  shippingAddress: { recipientName: string; phone: string; line1: string; line2?: string; landmark?: string; city: string; state: string; postalCode: string };
  subtotal: number;
  taxTotal: number;
  shipping: number;
  items: { id: string; productId: string | null; productName: string; variantLabel: string | null; sku: string; isSwatch: boolean; priceUnit: PriceUnit; unitPrice: number; quantity: number; lineTotal: number; image: string | null }[];
  history: { status: OrderStatus; at: string; note: string | null }[];
  shipment: { carrier: string; trackingNumber: string; trackingUrl: string | null; status: string; estimatedDelivery: string | null; shippedAt: string | null; deliveredAt: string | null } | null;
  returns: { id: string; orderItemId: string; quantity: number; reason: string; status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'REFUNDED'; sellerNote: string | null; refundAmount: number | null; createdAt: string }[];
  nextActions: OrderStatus[];
}

export const PRODUCT_STATUS_UI: Record<ProductStatus, { label: string; tone: 'neutral' | 'neel' | 'haldi' | 'leaf' | 'madder' }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  PENDING_REVIEW: { label: 'In review', tone: 'haldi' },
  ACTIVE: { label: 'Live', tone: 'leaf' },
  REJECTED: { label: 'Changes needed', tone: 'madder' },
  ARCHIVED: { label: 'Archived', tone: 'neutral' },
};

export const useSellerMe = () => useQuery({ queryKey: ['seller', 'me'], queryFn: () => api<{ seller: SellerMe }>('/seller/me').then((r) => r.seller) });

export const useSellerAnalytics = (days: number) =>
  useQuery({ queryKey: ['seller', 'analytics', days], queryFn: () => api<SellerAnalytics>(`/seller/analytics?days=${days}`), placeholderData: keepPreviousData });

export const useSellerProducts = (status: ProductStatus | null, q: string) =>
  useQuery({
    queryKey: ['seller', 'products', status, q],
    queryFn: () => api<{ items: SellerProductRow[]; counts: Partial<Record<ProductStatus, number>> }>(`/seller/products?${new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}) })}`),
    placeholderData: keepPreviousData,
  });

export const useEditableProduct = (id: string | undefined) =>
  useQuery({ queryKey: ['seller', 'product', id], queryFn: () => api<{ product: EditableProduct }>(`/seller/products/${id}`).then((r) => r.product), enabled: Boolean(id) });

export const useInventory = (lowOnly: boolean, q: string) =>
  useQuery({
    queryKey: ['seller', 'inventory', lowOnly, q],
    queryFn: () => api<{ items: InventoryRow[] }>(`/seller/inventory?${new URLSearchParams({ ...(lowOnly ? { low: 'true' } : {}), ...(q ? { q } : {}) })}`).then((r) => r.items),
    placeholderData: keepPreviousData,
  });

export const useSellerOrders = (status: OrderStatus | null, page: number) =>
  useQuery({
    queryKey: ['seller', 'orders', status, page],
    queryFn: () => api<{ items: SellerOrderRow[]; total: number; page: number; pageCount: number }>(`/seller/orders?${new URLSearchParams({ page: String(page), ...(status ? { status } : {}) })}`),
    placeholderData: keepPreviousData,
  });

export const useSellerOrder = (id: string | undefined) =>
  useQuery({ queryKey: ['seller', 'order', id], queryFn: () => api<{ order: SellerOrderDetail }>(`/seller/orders/${id}`).then((r) => r.order), enabled: Boolean(id) });
