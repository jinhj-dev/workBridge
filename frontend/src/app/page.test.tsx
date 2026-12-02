import { describe, expect, it, vi } from 'vitest';
import Home from './page';

const navigation = vi.hoisted(() => ({ redirect: vi.fn() }));
vi.mock('next/navigation', () => navigation);

describe('トップページ', () => {
  it('shouldRedirectToLoginPage', () => {
    Home();

    expect(navigation.redirect).toHaveBeenCalledWith('/login');
  });
});
