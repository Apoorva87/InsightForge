import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InsightForgePackage, InsightForgeQuiz } from '../api/types';
import type { Direct } from './mockApp';

// The synthetic package in e2e/fixtures/if-lesson (scripts/build-package-fixture.mjs), as a folder picker returns it.
// Paths, not URLs: under jsdom, URL is jsdom's class, which node:fs doesn't accept.
const dir = join(dirname(fileURLToPath(import.meta.url)), '../../e2e/fixtures/if-lesson');

export const fixturePackage = (): InsightForgePackage => JSON.parse(readFileSync(join(dir, 'lesson.json'), 'utf8'));
/** The fixture's quiz.json: 3 practice questions, 8 graded (key c a d b c a d b), pass mark 75%. */
export const fixtureQuiz = (): InsightForgeQuiz => JSON.parse(readFileSync(join(dir, 'quiz.json'), 'utf8'));
export const GRADED_KEY = ['c', 'a', 'd', 'b', 'c', 'a', 'd', 'b'];
/** Graded answers with `wrong` of them wrong (the first ones). */
export const gradedAnswers = (wrong = 0) =>
  Object.fromEntries(GRADED_KEY.map((answer, i) => [`g${i + 1}`, i < wrong ? (answer === 'a' ? 'b' : 'a') : answer]));

/** A File with the webkitRelativePath a directory input sets. */
export function folderFile(path: string, bytes: BlobPart, type = ''): File {
  const file = new File([bytes], path.split('/').pop()!, { type });
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

/** The fixture folder's files, optionally with lesson.json or quiz.json replaced (false leaves quiz.json out) and some assets left out. */
export function fixtureFolder(options: { lesson?: unknown; quiz?: unknown; without?: string[]; root?: string } = {}): File[] {
  const root = options.root ?? 'if-lesson';
  const lesson = options.lesson === undefined ? readFileSync(join(dir, 'lesson.json'), 'utf8') : JSON.stringify(options.lesson);
  const quiz = options.quiz === undefined ? readFileSync(join(dir, 'quiz.json'), 'utf8')
    : options.quiz === false ? null : typeof options.quiz === 'string' ? options.quiz : JSON.stringify(options.quiz);
  const assets = readdirSync(join(dir, 'assets'))
    .filter((name) => !options.without?.some((sha) => name.startsWith(sha)))
    .map((name) => folderFile(`${root}/assets/${name}`, readFileSync(join(dir, 'assets', name)), 'image/png'));
  return [folderFile(`${root}/lesson.json`, lesson, 'application/json'),
    ...(quiz === null ? [] : [folderFile(`${root}/quiz.json`, quiz, 'application/json')]), ...assets];
}

/** The fixture as `insightforge package --zip` lays it out: lesson.json and assets/<sha256>.<ext> at the top. */
export function fixtureZipEntries(options: { quiz?: boolean } = {}): Record<string, Uint8Array> {
  return Object.fromEntries([
    ['lesson.json', new Uint8Array(readFileSync(join(dir, 'lesson.json')))],
    ...(options.quiz === false ? [] : [['quiz.json', new Uint8Array(readFileSync(join(dir, 'quiz.json')))]]),
    ...readdirSync(join(dir, 'assets')).map((name) => [`assets/${name}`, new Uint8Array(readFileSync(join(dir, 'assets', name)))]),
  ]);
}

/**
 * As the owner: uploads the fixture as `lessonId` (with its quiz unless `quiz: false`) and all its stills, and
 * publishes it. Optionally shares it with a group.
 */
export async function stageFixtureLesson(direct: Direct, lessonId = 'llm-briefly', share?: { group: string }, options: { quiz?: boolean } = {}) {
  const pkg = fixturePackage();
  await direct('POST', '/api/a/north/packages', { lesson_id: lessonId, package: pkg, ...(options.quiz === false ? {} : { quiz: fixtureQuiz() }) }, 'owner');
  for (const asset of pkg.assets) {
    const data = new Uint8Array(readFileSync(join(dir, 'assets', `${asset.sha256}.png`)));
    await direct('PUT', `/api/a/north/assets/${asset.sha256}`, undefined, 'owner', { type: 'image/png', data });
  }
  await direct('POST', `/api/a/north/lessons/${lessonId}/revisions/1/publish`, undefined, 'owner');
  if (!share) return;
  await direct('POST', '/api/a/north/playlists', { slug: 'llm', title: 'LLM' }, 'owner');
  await direct('PUT', '/api/a/north/playlists/llm/lessons', { lessons: [{ lesson_id: lessonId, required: true }] }, 'owner');
  await direct('POST', '/api/a/north/playlists/llm/publish', undefined, 'owner');
  await direct('PUT', '/api/a/north/playlists/llm/visibility', { everyone: false, group_ids: [share.group], learner_ids: [] }, 'owner');
}
