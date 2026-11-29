// Copy for the admin draft preview (design handoff §4). The confirm sentence lives in lib/authoring.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "28 Nov 2026, 16:20" in the given time zone (the browser's by default). */
export function formatPublishedAt(iso: string, timeZone?: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${Number(parts.day)} ${MONTHS[Number(parts.month) - 1]} ${parts.year}, ${parts.hour}:${parts.minute}`;
}

export function publishFailure(revision: number, serverMessage: string | null): string[] {
  const lines = [`Couldn't publish. Revision ${revision} wasn't published, and learners still see what they saw before.`];
  if (serverMessage) lines.push(serverMessage);
  return lines;
}
