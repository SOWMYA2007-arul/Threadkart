import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./AuthProvider', () => ({
  useAuth: () => ({ status: 'ready', user: { id: 'u1', role: 'CUSTOMER', fullName: 'Asha' } }),
  homeFor: () => '/account',
}));
const { GuestOnly } = await import('./guards');

const at = (url: string) => {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <GuestOnly><p>login form</p></GuestOnly> },
      { path: '/account', element: <p>account page</p> },
      { path: '/p/:id', element: <p>product page</p> },
    ],
    { initialEntries: [url] },
  );
  render(<RouterProvider router={router} />);
};

afterEach(cleanup);

describe('GuestOnly', () => {
  it('sends a user who just signed in back to ?next=', async () => {
    at('/login?next=%2Fp%2F123');
    expect(await screen.findByText('product page')).toBeInTheDocument();
  });

  it('ignores off-site ?next= values and falls back to the dashboard', async () => {
    at('/login?next=%2F%2Fevil.example');
    expect(await screen.findByText('account page')).toBeInTheDocument();
  });
});
