import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeBundle, readUtf8, writeBundle } from '../../../authoring/bundle-files.js';
import { publishLocal } from '../../../authoring/publish.js';

const inputs = (name) => readUtf8(new URL(name, import.meta.url));
const [captions, chapterFile, summary] = await Promise.all([
  inputs('labels.vtt'), inputs('chapters.json'), inputs('summary.md'),
]);
const { files } = makeBundle({
  captions, chapterFile, summary, youtube: 'M7lc1UVf-VE', duration: 1344,
  lessonId: 'live-playback-check', title: 'Live playback check',
});

const directory = await mkdtemp(join(tmpdir(), 'edumentor-live-'));
try {
  await writeBundle(directory, files);
  const receipt = await publishLocal({
    directory, academy: 'north', course: 'foundations', port: Number(process.argv[2]),
  });
  console.log(JSON.stringify(receipt));
} finally {
  await rm(directory, { recursive: true, force: true });
}
