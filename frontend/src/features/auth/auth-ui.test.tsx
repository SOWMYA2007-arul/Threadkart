import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { scorePassword } from '../../components/ui/PasswordStrength';
import { AuthProvider } from './AuthProvider';
import { safeNext } from './guards';
import { LoginPage } from './pages/LoginPage';

describe('safeNext (open-redirect protection)', () => {
  it.each([
    ['/account', '/account'],
    ['/seller?tab=1', '/seller?tab=1'],
    ['//evil.com', null],
    ['https://evil.com', null],
    ['/\\evil.com', null],
    [null, null],
  ])('%s -> %s', (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });
});

describe('password strength hint', () => {
  it('scores length and variety', () => {
    expect(scorePassword('')).toBe(0);
    expect(scorePassword('Ab1!')).toBeLessThanOrEqual(1);
    expect(scorePassword('Weave2026loom!X')).toBe(4);
  });
});

describe('LoginPage', () => {
  it('shows shared-schema validation messages without calling the API', async () => {
    const router = createMemoryRouter([{ path: '/login', element: <LoginPage /> }], { initialEntries: ['/login'] });
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
  });
});
