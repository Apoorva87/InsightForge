import { stableId } from '../server/bundles.js';
import { checkBundle } from './bundle-files.js';

export async function publishLocal({ directory, academy, course, port = 4176 }) {
  if (typeof academy !== 'string' || !stableId.test(academy) || typeof course !== 'string' || !stableId.test(course)) {
    throw new Error('Expected an academy slug and a course slug.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid loopback port.');
  const { files, result } = await checkBundle(directory);
  const base = 'http://127.0.0.1:' + port;

  async function post(step, path, body, cookie) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(`${step} returned HTTP ${response.status}. ${result.error ?? ''}`.trim());
      error.fields = result.fields;
      throw error;
    }
    return { response, result };
  }

  const { response: signIn } = await post('Dev sign-in', '/api/dev/sign-in', { identity: 'owner' });
  const cookie = signIn.headers.get('set-cookie')?.split(';')[0];
  if (!cookie?.startsWith('edumentor_v2_session=')) throw new Error('Dev sign-in did not return a session.');
  const { response: imported, result: draft } = await post('Import', `/api/a/${academy}/drafts`, files, cookie);
  if (draft.digest !== result.digest || draft.lesson_id !== result.manifest.lesson_id
    || draft.revision !== result.manifest.revision) throw new Error('Import receipt does not match the bundle.');

  try {
    const { result: published } = await post('Publish', `/api/a/${academy}/courses/${course}/publish`, {
      lesson_id: draft.lesson_id, revision: draft.revision,
    }, cookie);
    return {
      academy, course, digest: draft.digest, import_status: imported.status, lesson_id: draft.lesson_id,
      lesson_revision: published.lesson_revision, course_revision: published.course_revision,
    };
  } catch (error) {
    error.message += ` Import receipt: ${draft.lesson_id} revision ${draft.revision}, digest ${draft.digest}.`;
    throw error;
  }
}
