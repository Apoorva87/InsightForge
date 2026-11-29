/** Light, dark, or whatever the device says. The lesson viewer reads the same stored choice. */
export type Appearance = 'auto' | 'light' | 'dark';
export const APPEARANCE_KEY = 'if-appearance';
export const APPEARANCES: { id: Appearance; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

export function storedAppearance(): Appearance {
  try {
    const value = localStorage.getItem(APPEARANCE_KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch {
    return 'auto'; // storage blocked: follow the device
  }
}

/** Sets data-theme on <html>; tokens.css does the rest. "auto" removes it so the device decides. */
export function applyAppearance(choice: Appearance, root: HTMLElement = document.documentElement): void {
  if (choice === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
}

export function chooseAppearance(choice: Appearance): void {
  try {
    if (choice === 'auto') localStorage.removeItem(APPEARANCE_KEY);
    else localStorage.setItem(APPEARANCE_KEY, choice);
  } catch {
    // The choice still applies to this page.
  }
  applyAppearance(choice);
}
