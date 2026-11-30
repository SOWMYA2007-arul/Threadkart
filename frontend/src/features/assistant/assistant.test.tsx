import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssistantFilters, AssistantReply, ProductCard } from '@threadkart/shared';
import { filterChips, ReplyText } from './Chat';

afterEach(cleanup);

const F = (o: Partial<AssistantFilters> = {}): AssistantFilters => ({
  materials: [], patterns: [], colours: [], usage: [], occasions: [], priceMin: null, priceMax: null, gsmMin: null, gsmMax: null, quantity: null, wholesale: false, sort: null, keywords: [], ...o,
});
const card = (id: string, name: string) => ({ id, slug: name.toLowerCase().replace(/ /g, '-'), name, colours: [{ name: 'Indigo', hex: '#2E3A87' }] }) as unknown as ProductCard;

function renderText(reply: Partial<AssistantReply>) {
  const full = { text: '', refs: {}, products: [], sources: [], searchEventId: 7, ...reply } as AssistantReply;
  const router = createMemoryRouter([{ path: '/', element: <ReplyText reply={full} /> }]);
  render(<RouterProvider router={router} />);
}

describe('assistant reply rendering', () => {
  it('links product refs to live products and drops refs it cannot resolve', () => {
    renderText({
      text: 'Try [P1] for kurtas [K1]. Also [P3].',
      refs: { P1: 'a' },
      products: [card('a', 'Indigo Dabu Cotton')],
      sources: [{ ref: 'K1', title: 'Fabrics for hot weather', excerpt: '…' }],
    });
    expect(screen.getByRole('link', { name: /Indigo Dabu Cotton/ })).toHaveAttribute('href', '/p/a/indigo-dabu-cotton');
    expect(screen.getByRole('button', { name: 'Source K1' })).toBeInTheDocument();
    expect(screen.queryByText('[P3]')).not.toBeInTheDocument();
  });

  it('summarises what was understood as readable chips', () => {
    expect(filterChips(F({ colours: ['RED'], materials: ['SILK'], usage: ['SAREE_BLOUSE'], priceMax: 800, gsmMax: 130, wholesale: true, sort: 'price_asc' }))).toEqual([
      'red', 'silk', 'for saree blouse', 'under ₹800', 'up to 130 GSM', 'wholesale', 'cheapest first',
    ]);
    expect(filterChips(F({ priceMin: 200, priceMax: 400, keywords: ['chanderi'], quantity: 50 }))).toEqual(['chanderi', '₹200–₹400', '50 m']);
  });
});

describe('saved conversations from older versions', () => {
  it('fills in missing fields instead of crashing (e.g. replies saved before "actions" existed)', async () => {
    const { normalizeReply, useConversation } = await import('./useConversation');
    const old = { intent: 'search', text: 'Here are some kurtis', products: [], sources: [], followUps: [] } as unknown as AssistantReply;
    expect(normalizeReply(old)).toMatchObject({ actions: [], relaxed: [], refs: {}, total: 0, searchUrl: null, notice: null });

    sessionStorage.setItem('tk_assistant_v2', JSON.stringify([{ id: '1', role: 'user', text: 'kurtis' }, { id: '2', role: 'assistant', reply: old }, { junk: true }]));
    const { renderHook } = await import('@testing-library/react');
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const qc = new QueryClient();
    const { result } = renderHook(() => useConversation(), { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> });
    const reply = result.current.messages.find((m) => m.role === 'assistant');
    expect(reply && 'reply' in reply ? reply.reply.actions : null).toEqual([]);
    expect(result.current.messages).toHaveLength(2); // the malformed entry is dropped
  });
});
