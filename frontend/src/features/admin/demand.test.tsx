import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DemandGroupRow, DemandOverview } from '@threadkart/shared';
import { AdminDemandPage } from './DemandPage';

const window_ = { from: '2026-10-19', to: '2026-11-15', weeks: 4, previousFrom: '2026-09-21', timezone: 'Asia/Kolkata' };
const rates = { searches: 120, searchers: 90, zeroResultPct: 5, unmetPct: 30, clickPct: 40, cartPct: 6, purchasePct: 3 };
const overview = (o: Partial<DemandOverview>): DemandOverview => ({
  k: 5, scope: 'ALL', window: window_, simulatedPct: 100, previous: null, byType: [{ type: 'KEYWORD', ...rates }],
  lastRun: { id: 1, status: 'OK', startedAt: '2026-11-20T10:00:00Z', finishedAt: '2026-11-20T10:00:01Z', method: { grouping: 'hybrid/char-ngram-tfidf' }, stats: {}, error: null },
  current: rates, ...o,
});
const group = (g: Partial<DemandGroupRow>): DemandGroupRow => ({
  id: 1, label: 'Bamboo', topQuery: 'bamboo fabric', searchers: 40, searches: 60, zeroResultPct: 20, unmetPct: 50, unmetSearchers: 20, clickPct: 30, cartPct: 2, purchasePct: 1,
  previousSearchers: null, changePct: null, trend: 'new', trendP: null, weekly: [{ week: '2026-11-09', searchers: 12 }, { week: '2026-11-02', searchers: null }],
  monthly: [], supply: { listings: 0, inStock: 0, lowStock: 0, sellers: 0 }, ...g,
});

function renderPage(url: string, data: Record<string, unknown>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).split('/admin/demand/')[1]!.split('?')[0]!;
    return new Response(JSON.stringify(data[path] ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/admin/demand', element: <AdminDemandPage /> }], { initialEntries: [url] });
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('demand intelligence page', () => {
  it('explains when real activity is below the threshold instead of showing numbers', async () => {
    const f = renderPage('/admin/demand', { overview: overview({ scope: 'REAL', simulatedPct: 0, current: null }), groups: { k: 5, window: window_, groups: [], hiddenGroups: 0 }, attributes: { categories: [] } });
    expect(await screen.findByText('Fewer than 5 people searched in this period')).toBeInTheDocument();
    expect(screen.queryByText(/Includes simulated data/)).not.toBeInTheDocument();
    expect(String((f.mock.calls[0] as unknown[])[0])).toContain('scope=REAL');
  });

  it('labels simulated data and keeps search, unmet and purchase demand apart', async () => {
    renderPage('/admin/demand?scope=ALL', {
      overview: overview({}),
      groups: { k: 5, window: window_, hiddenGroups: 2, groups: [group({}), group({ id: 2, label: 'Cotton', searchers: 120, unmetPct: 10, unmetSearchers: 12, trend: 'steady', changePct: 4, supply: { listings: 80, inStock: 78, lowStock: 2, sellers: 8 } })] },
      attributes: { k: 5, window: window_, materials: [], patterns: [], colours: [], categories: [{ category: 'Cotton', buyers: 11, purchases: 12, afterSearchPct: 60 }] },
    });
    expect(await screen.findByText('Includes simulated data')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Include simulated demo data' })).toBeChecked();
    const unmet = screen.getByRole('heading', { name: 'Unmet demand' }).closest('div')!;
    expect(await within(unmet).findByText('no listing')).toBeInTheDocument();
    expect(within(unmet).queryByText('Cotton')).not.toBeInTheDocument(); // 10% unmet, well supplied
    expect(screen.getByText(/A search is not a purchase intention/)).toBeInTheDocument();
    expect(screen.getByText(/spelling variants, not synonyms/)).toBeInTheDocument();
  });

  it('shows suggestions with the numbers behind them and how they were written', async () => {
    renderPage('/admin/demand?scope=ALL&tab=sourcing', {
      overview: overview({}),
      opportunities: {
        k: 5, scope: 'ALL', run: null,
        opportunities: [{
          id: 1, groupId: 1, label: 'Bamboo', kind: 'SOURCE_NEW', score: 0.77, summary: '40 shoppers searched for bamboo in the last 4 weeks.', summarySource: 'TEMPLATE', createdAt: '2026-11-20T10:00:00Z',
          evidence: { weeks: 4, searchers: 40, searches: 60, unmetSharePct: 53, zeroSharePct: 20, previousSearchers: 30, trend: 'rising', changePct: 33, trendP: 0.01, listings: 0, inStock: 0, lowStock: 0, sellers: 0, clickRatePct: 8, cartPerClickPct: 20, marketCartPerClickPct: 16, purchasedSearches: 1, topColours: [], topUses: [] },
        }],
      },
    });
    expect(await screen.findByRole('heading', { name: 'Bamboo' })).toBeInTheDocument();
    expect(screen.getAllByText('Source new').length).toBeGreaterThan(0);
    expect(screen.getByText('Written from a template using the numbers below.')).toBeInTheDocument();
    expect(screen.getByText('+33%')).toBeInTheDocument();
    expect(screen.getByText('0 / 0')).toBeInTheDocument();
  });
});
