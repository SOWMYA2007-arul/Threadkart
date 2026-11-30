import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageCount: number;
}

/** GET an admin list endpoint with query params; empty values are dropped. */
export function useAdminList<T>(path: string, params: Record<string, string | number | null | undefined>) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
  return useQuery({ queryKey: ['admin', path, qs.toString()], queryFn: () => api<Paged<T>>(`/admin${path}?${qs}`), placeholderData: keepPreviousData });
}

export interface AdminOverview {
  users: { customers: number; sellers: number; admins: number };
  pendingSellerApprovals: number;
  queues: { sellers: number; products: number; reviews: number; disputes: number };
  activeProducts: number;
  last30Days: { gmv: number; orders: number; today: number; refunds: number };
  daily: { date: string; gmv: number; orders: number }[];
}

export interface SellerRow {
  id: string; businessName: string; slug: string; sellerType: string; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  gstin: string | null; displayLocation: string | null; createdAt: string; isSample: boolean; email: string; emailVerified: boolean; documents: number; activeProducts: number;
}

export interface SellerDetail {
  id: string; businessName: string; slug: string; sellerType: string; status: SellerRow['status']; gstin: string | null; description: string | null;
  displayLocation: string | null; rejectionReason: string | null; createdAt: string; approvedAt: string | null; isSample: boolean;
  owner: { name: string; email: string; phone: string | null; emailVerified: boolean };
  documents: { id: string; documentType: string; fileName: string | null; contentType: string | null; status: string; createdAt: string }[];
  productCounts: Record<string, number>;
}

export interface UserRow {
  id: string; email: string; fullName: string; role: 'CUSTOMER' | 'SELLER' | 'ADMIN'; status: 'ACTIVE' | 'SUSPENDED' | 'DELETED' | 'PENDING_VERIFICATION';
  emailVerified: boolean; createdAt: string; lastLoginAt: string | null; suspendedReason: string | null; orders: number;
}

export interface ModerationRow {
  id: string; name: string; status: string; submittedAt: string | null; publishedAt: string | null; rejectionReason: string | null;
  seller: string; sellerSlug: string; category: string; image: string | null; images: number;
}

export interface ReviewRow { id: string; rating: number; title: string | null; body: string; status: string; createdAt: string; productId: string; product: string; author: string }

export interface CategoryRow { id: string; slug: string; name: string; description: string | null; taxRate: number; sortOrder: number; isActive: boolean; parentSlug: string | null; products: number }

export interface AdminOrderRow { id: string; orderNumber: string; status: import('@threadkart/shared').OrderStatus; placedAt: string; grandTotal: number; customer: string; sellers: number; paymentStatus: string | null }

export interface DisputeRow { id: string; subject: string; description: string; status: 'OPEN' | 'IN_REVIEW' | 'RESOLVED' | 'CLOSED'; resolution: string | null; createdAt: string; orderId: string; orderNumber: string; customer: string; seller: string | null }

export interface AuditRow { id: string; action: string; entityType: string; entityId: string | null; actorRole: string | null; actor: string | null; before: unknown; after: unknown; ip: string | null; createdAt: string }
