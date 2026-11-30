import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Address,
  AddressInput,
  CartAddInput,
  CartView,
  NotificationView,
  OrderDetail,
  OrderSummary,
  ProductCard,
  ReviewInput,
  ReviewListResponse,
} from '@threadkart/shared';
import { api } from '../../lib/api';
import { attributionFor } from '../catalogue/api';
import { useAuth } from '../auth/AuthProvider';

/** Cart/wishlist exist only for signed-in customers. */
export function useIsCustomer() {
  const { user } = useAuth();
  return user?.role === 'CUSTOMER';
}

export function useCart(coupon?: string) {
  const enabled = useIsCustomer();
  return useQuery({
    queryKey: ['cart', coupon ?? ''],
    queryFn: () => api<CartView>(`/cart${coupon ? `?coupon=${encodeURIComponent(coupon)}` : ''}`),
    enabled,
  });
}

export function useCartMutations() {
  const qc = useQueryClient();
  const onSuccess = (cart: CartView) => {
    qc.setQueryData(['cart', ''], cart);
    void qc.invalidateQueries({ queryKey: ['cart'] });
  };
  return {
    add: useMutation({ mutationFn: (input: CartAddInput) => api<CartView>('/cart/items', { method: 'POST', body: input }), onSuccess }),
    update: useMutation({ mutationFn: ({ id, quantity }: { id: string; quantity: number }) => api<CartView>(`/cart/items/${id}`, { method: 'PATCH', body: { quantity } }), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => api<CartView>(`/cart/items/${id}`, { method: 'DELETE' }), onSuccess }),
  };
}

export function useWishlist() {
  const enabled = useIsCustomer();
  return useQuery({ queryKey: ['wishlist'], queryFn: () => api<{ productIds: string[]; items: ProductCard[] }>('/wishlist'), enabled });
}

export function useWishlistToggle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ productId, saved }: { productId: string; saved: boolean }) =>
      saved ? api(`/wishlist/items/${productId}`, { method: 'DELETE' }) : api('/wishlist/items', { method: 'POST', body: { productId, attribution: attributionFor(productId) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wishlist'] }),
  });
}

export function useAddresses() {
  const enabled = useIsCustomer();
  return useQuery({ queryKey: ['addresses'], queryFn: () => api<{ addresses: Address[] }>('/users/me/addresses').then((r) => r.addresses), enabled });
}

export function useAddressMutations() {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: ['addresses'] });
  return {
    create: useMutation({ mutationFn: (a: AddressInput) => api<{ address: Address }>('/users/me/addresses', { method: 'POST', body: a }).then((r) => r.address), onSuccess }),
    update: useMutation({ mutationFn: ({ id, ...a }: AddressInput & { id: string }) => api<{ address: Address }>(`/users/me/addresses/${id}`, { method: 'PUT', body: a }), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => api(`/users/me/addresses/${id}`, { method: 'DELETE' }), onSuccess }),
  };
}

export function useOrders(page = 1) {
  return useQuery({ queryKey: ['orders', page], queryFn: () => api<{ items: OrderSummary[]; total: number; page: number; pageCount: number }>(`/orders?page=${page}`) });
}

export function useOrder(id: string | undefined) {
  return useQuery({ queryKey: ['order', id], queryFn: () => api<{ order: OrderDetail }>(`/orders/${id}`).then((r) => r.order), enabled: Boolean(id) });
}

export function useNotifications() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ items: NotificationView[]; unread: number }>('/notifications'),
    enabled: Boolean(user),
    refetchInterval: 60_000,
  });
}

export function useReviews(productId: string, sort: string, page: number) {
  return useQuery({ queryKey: ['reviews', productId, sort, page], queryFn: () => api<ReviewListResponse>(`/products/${productId}/reviews?sort=${sort}&page=${page}`) });
}

export function useReviewEligibility(productId: string) {
  const enabled = useIsCustomer();
  return useQuery({
    queryKey: ['review-eligibility', productId],
    queryFn: () => api<{ canReview: boolean }>(`/products/${productId}/reviews/eligibility`).then((r) => r.canReview),
    enabled,
  });
}

export function useSubmitReview(productId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (r: ReviewInput) => api<{ status: string; message: string }>(`/products/${productId}/reviews`, { method: 'POST', body: r }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['reviews', productId] });
      void qc.invalidateQueries({ queryKey: ['review-eligibility', productId] });
      void qc.invalidateQueries({ queryKey: ['product', productId] });
    },
  });
}
