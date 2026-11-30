import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Chips, compactINR, Pager } from '../dashboard/kit';
import { ProductEditorPage } from './ProductsPages';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function renderEditor() {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith('/seller/me')) return json({ seller: { id: 's1', status: 'APPROVED', businessName: 'Rao Weaves', documents: [], productCount: 0 } });
    if (url.endsWith('/categories')) return json({ categories: [{ slug: 'cotton', name: 'Cotton', children: [{ slug: 'cotton-cambric', name: 'Cambric', children: [] }] }] });
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/seller/products/:id', element: <ProductEditorPage /> }], { initialEntries: ['/seller/products/new'] });
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('seller product editor', () => {
  it('validates textile rules on the client before calling the API', async () => {
    const fetchMock = renderEditor();
    await screen.findByRole('option', { name: 'Cambric' });
    fireEvent.change(screen.getByLabelText('Fibre 1 percentage'), { target: { value: '60' } });
    expect(screen.getByText('Total 60%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Please fix the highlighted fields.')).toBeInTheDocument();
    expect(screen.getByText(/Composition must add up to 100%/)).toBeInTheDocument();
    expect(screen.getByText('Use at least 5 characters')).toBeInTheDocument();
    expect(screen.getByText('Name the colour')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u, init]) => String(u).endsWith('/seller/products') && init?.method === 'POST')).toBe(false);
  });

  it('asks to save before photos can be added', async () => {
    renderEditor();
    expect(await screen.findByText(/Save the draft first, then add up to 8 photos/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit for review' })).not.toBeInTheDocument();
  });
});

describe('dashboard kit', () => {
  it('chips expose pressed state and an "All" reset', async () => {
    const onChange = vi.fn();
    render(<Chips options={[{ value: 'A', label: 'Alpha' }]} value="A" onChange={onChange} counts={{ A: 3 }} />);
    expect(screen.getByRole('button', { name: /Alpha/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('formats axis money compactly without duplicate ticks', () => {
    expect([750, 1500, 2000, 25000, 120000, 1500000].map(compactINR)).toEqual(['₹750', '₹1.5k', '₹2k', '₹25k', '₹1.2L', '₹15L']);
  });

  it('pager hides for a single page and bounds navigation', () => {
    const { container, rerender } = render(<Pager page={1} pageCount={1} onPage={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<Pager page={1} pageCount={3} onPage={() => {}} />);
    expect(screen.getByLabelText('Previous page')).toBeDisabled();
    expect(screen.getByLabelText('Next page')).toBeEnabled();
  });
});
