import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdminForecastOverview, ForecastRunInfo, SellerForecastList, SellerForecastRow } from '@threadkart/shared';
import { AdminForecastingPage } from './AdminForecastingPage';
import { SellerForecastsPage } from './SellerForecastsPage';

beforeAll(() => {
  // Recharts' ResponsiveContainer needs ResizeObserver, which jsdom lacks.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

const run: ForecastRunInfo = { id: 'r1', model: 'moving_average', modelLabel: '8-week average', usesSynthetic: true, finishedAt: '2026-11-20T10:00:00Z', horizonWeeks: 8, historyFrom: '2024-11-18', historyTo: '2026-11-15' };
const row = (o: Partial<SellerForecastRow>): SellerForecastRow => ({
  productId: 'p1', name: 'Banarasi Brocade', slug: 'b', unit: 'METRE', image: null, stock: 100, lastPeriod: 150, expected: 200, lower: 120, upper: 320, changePct: 33,
  stockoutProb: 0.9, stockoutWeek: '2026-12-21', risk: 'HIGH', weeksOfCover: 4, peakWeek: null, peakReason: null,
  topInsight: { kind: 'STOCKOUT', tone: 'warning', title: 'Likely to run out around the week of 21 Dec', text: '…' }, ...o,
});

function renderAt(path: string, element: React.ReactNode, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path, element }], { initialEntries: [path] });
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('seller forecasts', () => {
  it('labels demo forecasts and shows ranges and risk, not single promised numbers', async () => {
    const body: SellerForecastList = { run, reason: null, withoutForecast: 2, products: [row({}), row({ productId: 'p2', name: 'Cotton Mulmul', risk: 'LOW', stockoutProb: 0.05, stockoutWeek: null, topInsight: null })] };
    renderAt('/seller/forecasts', <SellerForecastsPage />, body);
    expect(await screen.findByText('Demo forecast: based on simulated sales history')).toBeInTheDocument();
    expect(screen.getByText(/not guarantees/)).toBeInTheDocument();
    expect(screen.getAllByText('likely 120–320')).toHaveLength(2);
    expect(screen.getByText('High · 90%')).toBeInTheDocument();
    expect(screen.getByText('Low · 5%')).toBeInTheDocument();
    expect(screen.getByText('Nothing unusual')).toBeInTheDocument();
    expect(screen.getByText(/assumes no new stock arrives/)).toBeInTheDocument();
  });

  it('explains how to get a first forecast', async () => {
    renderAt('/seller/forecasts', <SellerForecastsPage />, { run: null, reason: 'No forecast has been run yet.', withoutForecast: 3, products: [] });
    expect(await screen.findByText('No forecast yet')).toBeInTheDocument();
  });
});

describe('admin forecasting', () => {
  it('shows why the simpler model is in use', async () => {
    const o: AdminForecastOverview = {
      run, reason: null, source: 'SYNTHETIC', backtest: { from: '2026-05-04', to: '2026-11-15' }, selected: 'moving_average', selectedBy: 'lowest backtest WAPE (learned models need a 2% margin)', minGainPct: 2,
      models: [
        { name: 'xgboost', label: 'XGBoost (global)', wape: 0.555, mae: 19.8, rmse: 34.9, mase: 0.753, bias: 0.032, wapeByHorizon: Array(8).fill(0.55), baseline: false },
        { name: 'moving_average', label: '8-week average', wape: 0.566, mae: 20.2, rmse: 35.9, mase: 0.762, bias: 0.013, wapeByHorizon: Array(8).fill(0.56), baseline: true },
      ],
      intervals: { weeklyCoverage: 0.776, totalCoverage: 0.799, alpha: 0.8, sigma: 0.2, heldOut: 498 }, importance: [{ feature: 'stockout4', share: 0.1 }],
      risk: { high: 47, medium: 37, low: 82 }, categories: [], priceTrends: [],
    };
    renderAt('/admin/forecasting', <AdminForecastingPage />, o);
    expect(await screen.findByText('In use')).toBeInTheDocument();
    expect(screen.getByText(/was 1.9% better than the 8-week average, below the 2% needed/)).toBeInTheDocument();
    expect(screen.getByText('78%')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
  });
});
