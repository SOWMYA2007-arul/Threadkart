import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatchesSection } from './components/Matches';

const card = (id: string, name: string) => ({
  id, slug: id, name, material: 'COTTON', pattern: 'SOLID', gsm: 60, priceUnit: 'METRE', priceMin: 120, priceMax: 120, mrpMax: null, moqMin: 1, available: 10, lowStock: false,
  hasTiers: false, retail: true, wholesale: false, colours: [], image: null, rating: 0, reviewCount: 0, publishedAt: '2026-01-01', category: { slug: 'cotton', name: 'Cotton' },
  seller: { slug: 's', name: 'Seller', location: null },
});

function renderWith(body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/', element: <MatchesSection productId="p1" colourHex="#2E3A87" colourName="Indigo" /> }]);
  const view = render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return { fetchMock, view };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('product matches', () => {
  it('shows coordinates with their role, suggested colour and expandable reasons', async () => {
    const { fetchMock } = renderWith({
      available: true, anchorColour: 'Indigo',
      complements: [{ product: card('d1', 'Mustard Mulmul'), role: 'as a dupatta', colour: 'Mustard', reasons: [{ code: 'colour_complementary', text: 'Mustard with your Indigo: opposite hues' }] }],
      similar: [{ product: card('s1', 'Indigo Cambric'), role: null, colour: null, reasons: [{ code: 'material', text: 'Same fibre: cotton' }] }],
    });
    expect(await screen.findByRole('heading', { name: /Pairs well with/ })).toBeInTheDocument();
    expect(screen.getByText(/matched to Indigo/)).toBeInTheDocument();
    expect(screen.getByText('As a dupatta in Mustard')).toBeInTheDocument();
    const toggle = screen.getAllByRole('button', { name: 'Why this matches' })[0]!;
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Mustard with your Indigo: opposite hues')).toBeVisible();
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('/products/p1/matches?colour=%232E3A87');
  });

  it('renders nothing when matching is unavailable', async () => {
    const { view, fetchMock } = renderWith({ available: false, similar: [], complements: [], anchorColour: null });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(view.container.querySelector('section')).toBeNull();
  });
});
