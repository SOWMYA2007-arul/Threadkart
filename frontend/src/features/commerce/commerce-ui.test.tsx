import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusTimeline, SummaryRows } from './components/Bits';
import { newIdempotencyKey } from './payment';

describe('checkout helpers', () => {
  it('creates unguessable, server-acceptable idempotency keys', () => {
    const a = newIdempotencyKey();
    expect(a).toMatch(/^[a-f0-9]{32}$/);
    expect(newIdempotencyKey()).not.toBe(a);
  });

  it('shows free shipping, discount and included GST', () => {
    render(<SummaryRows s={{ itemsTotal: 1075, taxIncluded: 51.19, shipping: 0, discount: 107.5, grandTotal: 967.5 }} coupon="WELCOME10" />);
    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(screen.getByText('Discount (WELCOME10)')).toBeInTheDocument();
    expect(screen.getByText('₹967.50')).toBeInTheDocument();
    expect(screen.getByText(/Includes ₹51.19 GST/)).toBeInTheDocument();
  });

  it('marks reached delivery steps from the status history', () => {
    render(<StatusTimeline status="SHIPPED" history={[{ status: 'CONFIRMED', at: '2026-11-20T05:00:00Z' }, { status: 'SHIPPED', at: '2026-11-21T05:00:00Z' }]} />);
    const steps = screen.getAllByRole('listitem');
    expect(steps).toHaveLength(4);
    expect(steps[2]).toHaveTextContent('Shipped');
    expect(steps[2]).toHaveTextContent('21 Nov');
    expect(steps[3]).not.toHaveTextContent('Nov');
  });

  it('hides the timeline for unpaid or cancelled orders', () => {
    const { container } = render(<StatusTimeline status="CANCELLED" history={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
