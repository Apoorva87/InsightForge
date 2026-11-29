/** Admins, publishers and educators author (work order; coordinator's answer 1 to Expert-coder). */
export const canAuthor = (roles: readonly string[]) => roles.some((r) => r === 'admin' || r === 'publisher' || r === 'educator');
/** Admins report on everyone; educators on their groups (rule 9). */
export const canReport = (roles: readonly string[]) => roles.some((r) => r === 'admin' || r === 'educator');
