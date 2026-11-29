import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyAppearance, chooseAppearance, storedAppearance } from './appearance';

describe('appearance', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    });
    document.documentElement.removeAttribute('data-theme');
  });

  it('follows the device until a choice is made', () => {
    expect(storedAppearance()).toBe('auto');
    applyAppearance('auto');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('remembers a choice and marks the page with it', () => {
    chooseAppearance('dark');
    expect(storedAppearance()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('going back to auto forgets the choice', () => {
    chooseAppearance('light');
    chooseAppearance('auto');
    expect(storedAppearance()).toBe('auto');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('ignores a stored value it does not know', () => {
    localStorage.setItem('if-appearance', 'sepia');
    expect(storedAppearance()).toBe('auto');
  });
});
