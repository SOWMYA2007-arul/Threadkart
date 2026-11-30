import { useState } from 'react';
import { BadgeCheck, Star } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { Alert, Card } from '../../../components/ui/Feedback';
import { toast } from '../../../components/ui/Toaster';
import { cn } from '../../../lib/cn';
import { useReviewEligibility, useReviews, useSubmitReview } from '../api';

export function Stars({ value, size = 'size-4' }: { value: number; size?: string }) {
  return (
    <span className="inline-flex" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} className={cn(size, i <= Math.round(value) ? 'fill-haldi-500 text-haldi-500' : 'text-line')} aria-hidden="true" />)}
    </span>
  );
}

function ReviewForm({ productId }: { productId: string }) {
  const submit = useSubmitReview(productId);
  const [rating, setRating] = useState(0);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  return (
    <form
      className="space-y-3 rounded-xl bg-cream p-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit.mutate({ rating, title, body }, { onSuccess: (r) => toast.success(r.message), onError: (err) => toast.error((err as Error).message) });
      }}
    >
      <p className="font-semibold">Review this fabric</p>
      <div role="radiogroup" aria-label="Rating" className="flex gap-1">
        {[1, 2, 3, 4, 5].map((i) => (
          <button key={i} type="button" role="radio" aria-checked={rating === i} aria-label={`${i} star${i > 1 ? 's' : ''}`} onClick={() => setRating(i)}>
            <Star className={cn('size-7', i <= rating ? 'fill-haldi-500 text-haldi-500' : 'text-line hover:text-haldi-400')} />
          </button>
        ))}
      </div>
      <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Headline (optional)" className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm" />
      <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={3000} rows={3} placeholder="How did it feel, drape and wash? (optional)" className="w-full rounded-lg border border-line bg-white p-3 text-sm" />
      <Button type="submit" size="sm" disabled={!rating} loading={submit.isPending}>Submit review</Button>
    </form>
  );
}

export function ReviewsSection({ productId }: { productId: string }) {
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(1);
  const { data } = useReviews(productId, sort, page);
  const { data: canReview } = useReviewEligibility(productId);

  return (
    <section id="reviews" className="scroll-mt-40">
      <h2 className="text-2xl font-semibold">Reviews</h2>
      <Card className="mt-4 p-5">
        {data && data.total > 0 ? (
          <div className="flex flex-wrap items-center gap-6">
            <div>
              <p className="font-display text-4xl font-semibold">{data.average.toFixed(1)}</p>
              <Stars value={data.average} />
              <p className="text-sm text-muted">{data.total} verified review{data.total === 1 ? '' : 's'}</p>
            </div>
            <ul className="min-w-48 flex-1 space-y-1">
              {([5, 4, 3, 2, 1] as const).map((r) => (
                <li key={r} className="flex items-center gap-2 text-xs">
                  <span className="w-3">{r}</span>
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-cream-200"><span className="block h-full bg-haldi-500" style={{ width: `${(data.distribution[r] / data.total) * 100}%` }} /></span>
                  <span className="w-6 text-right text-muted">{data.distribution[r]}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-muted">No reviews yet. Only customers who received this fabric can review it.</p>
        )}
        {canReview && <div className="mt-5"><ReviewForm productId={productId} /></div>}
      </Card>
      {data && data.items.length > 0 && (
        <>
          <div className="mt-4 flex justify-end">
            <select value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }} className="h-9 rounded-lg border border-line bg-white px-2 text-sm" aria-label="Sort reviews">
              <option value="newest">Newest</option><option value="highest">Highest rated</option><option value="lowest">Lowest rated</option>
            </select>
          </div>
          <ul className="mt-2 divide-y divide-line">
            {data.items.map((r) => (
              <li key={r.id} className="py-4">
                <div className="flex items-center gap-2"><Stars value={r.rating} />{r.title && <span className="font-semibold">{r.title}</span>}</div>
                {r.body && <p className="mt-1 text-sm">{r.body}</p>}
                <p className="mt-1 flex items-center gap-1 text-xs text-muted">{r.authorName} · {new Date(r.createdAt).toLocaleDateString('en-IN')} · <BadgeCheck className="size-3.5 text-leaf-600" /> Verified purchase</p>
              </li>
            ))}
          </ul>
          {data.pageCount > 1 && (
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button size="sm" variant="secondary" disabled={page >= data.pageCount} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </>
      )}
      {!data && <Alert tone="info">Loading reviews…</Alert>}
    </section>
  );
}
