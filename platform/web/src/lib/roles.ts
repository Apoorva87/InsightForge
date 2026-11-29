/** Admins, publishers and educators author (work order; coordinator's answer 1 to Expert-coder). */
export const canAuthor = (roles: readonly string[]) => roles.some((r) => r === 'admin' || r === 'publisher' || r === 'educator');
/** Admins report on everyone; educators on their groups (rule 9). */
export const canReport = (roles: readonly string[]) => roles.some((r) => r === 'admin' || r === 'educator');
/** Admins upload and publish InsightForge lessons and manage members (Amendment 2 point 5; M3 slice 2). */
export const isAdmin = (roles: readonly string[]) => roles.includes('admin');

/** The academy roles builder's server accepts, most powerful first, with what each one may do. */
export const ROLES = [
  { id: 'admin', label: 'Admin', does: 'Uploads and publishes lessons, manages members, sees everyone’s progress.' },
  { id: 'publisher', label: 'Publisher', does: 'Builds and publishes courses and playlists.' },
  { id: 'educator', label: 'Educator', does: 'Builds courses and playlists and sees their groups’ progress.' },
  { id: 'learner', label: 'Learner', does: 'Opens the lessons shared with them.' },
] as const;
export type RoleId = (typeof ROLES)[number]['id'];

const rank = (role: string) => {
  const i = ROLES.findIndex((r) => r.id === role);
  return i === -1 ? ROLES.length : i;
};

/** Roles in rank order, as words: "Admin, publisher". The server grants them per academy. */
export function roleLabel(roles: readonly string[]): string {
  const sorted = [...roles].sort((a, b) => rank(a) - rank(b));
  const words = sorted.map((role) => ROLES.find((r) => r.id === role)?.label.toLowerCase() ?? role);
  if (!words.length) return '';
  return words[0].charAt(0).toUpperCase() + words.slice(0).join(', ').slice(1);
}
