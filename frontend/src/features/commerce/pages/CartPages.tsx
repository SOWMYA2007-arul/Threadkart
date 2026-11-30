import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Heart, Lock, Minus, Plus, Scissors, ShoppingBag, Tag, Trash2, Truck } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { deliveryWindow, formatDeliveryWindow, parseLocation, type CartLine, type CheckoutResponse } from '@threadkart/shared';
import { Button, ButtonLink } from '../../../components/ui/Button';
import { Alert, Card, EmptyState } from '../../../components/ui/Feedback';
import { PageLoader } from '../../../components/ui/Spinner';
import { toast } from '../../../components/ui/Toaster';
import { api, ApiError } from '../../../lib/api';
import { formatINR, formatQty, perUnit, productPath } from '../../../lib/format';
import { useAuth } from '../../auth/AuthProvider';
import { ProductGrid } from '../../catalogue/components/ProductCard';
import { AddressBook } from '../components/AddressBook';
import { SummaryRows } from '../components/Bits';
import { useAddresses, useCart, useCartMutations, useWishlist } from '../api';
import { newIdempotencyKey } from '../payment';
import { usePayFlow } from '../usePayFlow';
import { sizedImage } from '../../../lib/images';

const COUPON_KEY = 'tk-coupon';
const readCoupon = () => {
  try {
    return sessionStorage.getItem(COUPON_KEY) ?? '';
  } catch {
    return '';
  }
};
const saveCoupon = (c: string) => {
  try {
    if (c) sessionStorage.setItem(COUPON_KEY, c);
    else sessionStorage.removeItem(COUPON_KEY);
  } catch {
    /* ignore */
  }
};

function LineRow({ line }: { line: CartLine }) {
  const { update, remove } = useCartMutations();
  const step = line.qtyStep;
  const setQty = (q: number) => update.mutate({ id: line.id, quantity: Math.max(line.moq, Math.round(q / step) * step) }, { onError: (e) => toast.error((e as Error).message) });
  return (
    <li className="flex gap-4 py-4">
      <Link to={productPath({ id: line.productId, slug: line.productSlug })} className="size-20 shrink-0 overflow-hidden rounded-lg bg-cream-200 sm:size-24">
        {line.image && <img src={sizedImage(line.image, 200)} alt="" className="size-full object-cover" />}
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link to={productPath({ id: line.productId, slug: line.productSlug })} className="font-semibold hover:text-neel-800">{line.name}</Link>
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
              {line.isSwatch && <Scissors className="size-3.5" />}
              {line.colourHex && <span className="size-3 rounded-full ring-1 ring-black/15" style={{ background: line.colourHex }} />}
              {line.variantLabel}
            </p>
          </div>
          <p className="shrink-0 font-bold tabular-nums">{formatINR(line.lineTotal)}</p>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {line.isSwatch ? (
            <span className="text-sm text-muted">Swatch · {formatINR(line.unitPrice)}</span>
          ) : (
            <>
              <div className="inline-flex h-9 items-center rounded-lg border border-line bg-white">
                <button onClick={() => setQty(line.quantity - step)} disabled={line.quantity <= line.moq || update.isPending} className="flex h-full w-9 items-center justify-center disabled:text-line" aria-label="Decrease quantity"><Minus className="size-3.5" /></button>
                <span className="min-w-14 text-center text-sm font-semibold tabular-nums" aria-live="polite">{formatQty(line.quantity, line.priceUnit)}</span>
                <button onClick={() => setQty(line.quantity + step)} disabled={update.isPending} className="flex h-full w-9 items-center justify-center" aria-label="Increase quantity"><Plus className="size-3.5" /></button>
              </div>
              <span className="text-sm text-muted">
                {formatINR(line.unitPrice)}{perUnit(line.priceUnit)}
                {line.unitPrice < line.basePrice && <span className="ml-1 text-leaf-700">bulk price</span>}
              </span>
            </>
          )}
          <button onClick={() => remove.mutate(line.id)} className="ml-auto flex items-center gap-1 text-sm text-muted hover:text-madder-700"><Trash2 className="size-4" /> Remove</button>
        </div>
        {line.nextTier && !line.issue && (
          <p className="mt-1.5 text-xs text-leaf-700">Add {formatQty(line.nextTier.minQuantity - line.quantity, line.priceUnit)} more to pay {formatINR(line.nextTier.unitPrice)}{perUnit(line.priceUnit)}</p>
        )}
        {line.issue && <p className="mt-1.5 flex items-center gap-1 text-sm font-semibold text-madder-700"><AlertTriangle className="size-4" /> {line.issue.message}</p>}
      </div>
    </li>
  );
}

export function CartPage() {
  const [coupon, setCoupon] = useState(readCoupon);
  const [couponInput, setCouponInput] = useState(coupon);
  const { data: cart, isPending, error } = useCart(coupon || undefined);
  const navigate = useNavigate();
  useEffect(() => {
    document.title = 'Your cart · ThreadKart';
  }, []);

  if (isPending) return <PageLoader />;
  if (error) return <div className="mx-auto max-w-3xl p-6"><Alert tone="error">{(error as Error).message}</Alert></div>;
  if (!cart || cart.lines.length === 0) {
    return <EmptyState icon={<ShoppingBag className="size-6" />} title="Your cart is empty" action={<ButtonLink to="/collections">Discover fabrics</ButtonLink>}>Add fabric by the metre, or order swatches to feel it first.</EmptyState>;
  }
  const byId = new Map(cart.lines.map((l) => [l.id, l]));
  const applyCoupon = (code: string) => {
    const c = code.trim().toUpperCase();
    setCoupon(c);
    saveCoupon(c);
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <h1 className="text-3xl font-semibold sm:text-4xl">Your cart</h1>
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          {cart.groups.map((g) => (
            <Card key={g.seller.slug} className="px-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3">
                <p className="text-sm">Sold by <span className="font-semibold">{g.seller.name}</span></p>
                <p className="flex items-center gap-1.5 text-xs text-muted">
                  <Truck className="size-4" />
                  {g.shipping === 0 ? <span className="text-leaf-700">Free shipping</span> : <>Shipping {formatINR(g.shipping)}{g.freeShippingGap > 0 && ` · add ${formatINR(g.freeShippingGap)} for free shipping`}</>}
                </p>
              </div>
              <ul className="divide-y divide-line">{g.lineIds.map((id) => <LineRow key={id} line={byId.get(id)!} />)}</ul>
            </Card>
          ))}
        </div>
        <aside className="space-y-4 lg:sticky lg:top-40 lg:self-start">
          <Card className="p-5">
            <h2 className="font-sans text-lg font-bold">Order summary</h2>
            <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); applyCoupon(couponInput); }}>
              <label htmlFor="coupon" className="sr-only">Coupon code</label>
              <div className="relative flex-1">
                <Tag className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
                <input id="coupon" value={couponInput} onChange={(e) => setCouponInput(e.target.value)} placeholder="Coupon code" className="h-10 w-full rounded-lg border border-line pr-3 pl-9 text-sm uppercase focus:border-neel-400 focus:outline-none" />
              </div>
              <Button type="submit" variant="secondary" size="sm" className="h-10">Apply</Button>
            </form>
            {cart.coupon && <p className="mt-2 text-sm text-leaf-700">{cart.coupon.code} applied. <button className="underline" onClick={() => { applyCoupon(''); setCouponInput(''); }}>Remove</button></p>}
            {cart.couponError && <p className="mt-2 text-sm text-madder-700">{cart.couponError}</p>}
            <p className="mt-2 text-xs text-muted">Try WELCOME10 on orders above ₹500.</p>
            <div className="mt-5"><SummaryRows s={cart.summary} coupon={cart.coupon?.code} /></div>
            {!cart.canCheckout && <Alert tone="warning" className="mt-4">Fix the highlighted items to continue.</Alert>}
            <Button size="lg" className="mt-5 w-full" disabled={!cart.canCheckout} onClick={() => navigate('/checkout')} icon={<Lock className="size-4" />}>Checkout</Button>
          </Card>
          <p className="text-center text-xs text-muted">Prices include GST. Fabric is cut to order.</p>
        </aside>
      </div>
    </div>
  );
}

export function CheckoutPage() {
  const { user } = useAuth();
  const [coupon] = useState(readCoupon); // fixed for this checkout visit so the summary can't change mid-payment
  const { data: cart, isPending } = useCart(coupon || undefined);
  const { data: addresses } = useAddresses();
  const [addressId, setAddressId] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKey = useMemo(newIdempotencyKey, []); // one key per checkout visit
  const flow = usePayFlow();

  useEffect(() => {
    if (!addressId && addresses?.length) setAddressId((addresses.find((a) => a.isDefault) ?? addresses[0]!).id);
  }, [addresses, addressId]);
  useEffect(() => {
    document.title = 'Checkout · ThreadKart';
  }, []);

  if (isPending) return <PageLoader />;
  if (!cart?.lines.length) return <EmptyState icon={<ShoppingBag className="size-6" />} title="Nothing to check out" action={<ButtonLink to="/cart">Back to cart</ButtonLink>} />;

  const place = async () => {
    if (!addressId) return setError('Choose a delivery address.');
    setError(null);
    setPlacing(true);
    try {
      const res = await api<CheckoutResponse>('/checkout', { method: 'POST', body: { addressId, couponCode: cart.coupon?.code, idempotencyKey } });
      const paid = await flow.pay(res.orderId, res.orderNumber, res.payment);
      if (paid) saveCoupon('');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') setError('Please verify your email first. We sent a link when you signed up; you can resend it from My account.');
      else if (err instanceof ApiError && err.details.length) setError(`${err.message} ${err.details.map((d) => d.message).join(' ')}`);
      else setError((err as Error).message);
    } finally {
      setPlacing(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="text-3xl font-semibold sm:text-4xl">Checkout</h1>
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <section>
            <h2 className="font-sans text-lg font-bold">1. Delivery address</h2>
            <div className="mt-3"><AddressBook selectedId={addressId} onSelect={setAddressId} /></div>
          </section>
          <section>
            <h2 className="font-sans text-lg font-bold">2. Review items</h2>
            <div className="mt-3 space-y-3">
              {cart.groups.map((g) => {
                const to = addresses?.find((x) => x.id === addressId);
                const w = to ? deliveryWindow(parseLocation(g.seller.location), { city: to.city, state: to.state }) : null;
                return (
                  <Card key={g.seller.slug} className="px-5">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3 text-sm">
                      <p>From <span className="font-semibold">{g.seller.name}</span>{g.seller.location && <span className="text-muted"> · {g.seller.location}</span>}</p>
                      {w && <p className="flex items-center gap-1.5 font-semibold text-leaf-700"><Truck className="size-4" /> Arrives {formatDeliveryWindow(w.earliest, w.latest)}</p>}
                    </div>
                    <div className="divide-y divide-line">
                      {cart.lines.filter((l) => g.lineIds.includes(l.id)).map((l) => (
                        <div key={l.id} className="flex items-center gap-3 py-3 text-sm">
                          {l.image && <img src={l.image} alt="" className="size-12 rounded object-cover" />}
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-semibold">{l.name}</p>
                            <p className="text-muted">{l.variantLabel} · {l.isSwatch ? 'Swatch' : formatQty(l.quantity, l.priceUnit)}</p>
                          </div>
                          <p className="font-semibold tabular-nums">{formatINR(l.lineTotal)}</p>
                        </div>
                      ))}
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>
        </div>
        <aside className="lg:sticky lg:top-40 lg:self-start">
          <Card className="p-5">
            <h2 className="font-sans text-lg font-bold">3. Pay</h2>
            <div className="mt-4"><SummaryRows s={cart.summary} coupon={cart.coupon?.code} /></div>
            {error && <Alert tone="error" className="mt-4">{error}</Alert>}
            {!user?.emailVerified && <Alert tone="warning" className="mt-4">Verify your email to place an order. <Link to="/account" className="font-semibold underline">My account</Link></Alert>}
            <Button size="lg" className="mt-5 w-full" loading={placing || flow.busy} disabled={!cart.canCheckout || !addressId} onClick={place} icon={<Lock className="size-4" />}>
              Place order & pay {formatINR(cart.summary.grandTotal)}
            </Button>
            <p className="mt-3 text-xs text-muted">Your items are held for 15 minutes while you pay. Card details are handled by the payment gateway and never stored by ThreadKart.</p>
          </Card>
        </aside>
      </div>
      {flow.element}
    </div>
  );
}

export function WishlistPage() {
  const { data, isPending } = useWishlist();
  useEffect(() => {
    document.title = 'Wishlist · ThreadKart';
  }, []);
  if (isPending) return <PageLoader />;
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <h1 className="text-3xl font-semibold sm:text-4xl">Wishlist</h1>
      {data?.items.length ? (
        <div className="mt-6"><ProductGrid products={data.items} /></div>
      ) : (
        <EmptyState icon={<Heart className="size-6" />} title="Nothing saved yet" action={<ButtonLink to="/collections">Discover fabrics</ButtonLink>}>Tap the heart on any fabric to save it for later.</EmptyState>
      )}
    </div>
  );
}

