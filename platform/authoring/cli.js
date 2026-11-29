import { parseArgs } from 'node:util';
import { checkBundle, makeBundle, readUtf8, writeBundle } from './bundle-files.js';
import { publishLocal } from './publish.js';

const [command, ...args] = process.argv.slice(2);
const strings = (names) => Object.fromEntries(names.map((name) => [name, { type: 'string' }]));
const bundleArgs = ['vtt', 'youtube', 'lesson-id', 'title', 'duration', 'out'];

function printBundle({ digest, cues, chapters }) {
  console.log(`Digest ${digest}\nCues ${cues.length}\nChapters ${chapters.length}`);
}

async function main() {
  switch (command) {
    case 'bundle': {
      const { values } = parseArgs({ args, options: strings([...bundleArgs, 'chapters', 'summary']) });
      const missing = bundleArgs.filter((name) => !values[name]);
      if (missing.length) throw new Error('Required options: ' + missing.map((name) => '--' + name).join(', '));

      const [captions, chapterFile, summary] = await Promise.all([
        readUtf8(values.vtt),
        values.chapters === undefined ? undefined : readUtf8(values.chapters),
        values.summary === undefined ? undefined : readUtf8(values.summary),
      ]);
      const { files, result } = makeBundle({
        captions, youtube: values.youtube, lessonId: values['lesson-id'], title: values.title,
        duration: Number(values.duration), chapterFile, summary,
      });
      await writeBundle(values.out, files);
      printBundle(result);
      return;
    }
    case 'check': {
      if (args.length !== 1) throw new Error('Usage: npm run bundle:check <dir>');
      const { result } = await checkBundle(args[0]);
      printBundle(result);
      return;
    }
    case 'publish': {
      const { values, positionals } = parseArgs({ args, options: strings(['academy', 'course', 'port']), allowPositionals: true });
      if (positionals.length !== 1 || !values.academy || !values.course) {
        throw new Error('Usage: npm run publish:local -- --academy <slug> --course <slug> [--port <port>] <dir>');
      }
      const port = values.port === undefined ? undefined : Number(values.port);
      const receipt = await publishLocal({ academy: values.academy, course: values.course, directory: positionals[0], port });
      console.log(JSON.stringify(receipt, null, 2));
      return;
    }
    default:
      throw new Error('Expected a bundle, check or publish command.');
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  for (const [field, message] of Object.entries(error.fields ?? {})) console.error(field + ': ' + message);
  process.exitCode = 1;
}
