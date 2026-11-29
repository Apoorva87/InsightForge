// Fails if any component or style outside tokens.css uses a raw colour literal.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const root = new URL('../src/', import.meta.url).pathname;
const RAW = [
  /#[0-9a-fA-F]{3,8}\b/g,
  /\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(/g,
  /\b(?:white|black|red|green|blue|gray|grey|silver|orange|yellow|purple|teal|navy)\b(?=\s*[;})!,])/g,
];

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'fixtures' && entry.name !== 'test') yield* files(path);
    } else if (/\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && entry.name !== 'tokens.css') {
      yield path;
    }
  }
}

const problems = [];
let checked = 0;
for await (const path of files(root)) {
  checked += 1;
  const lines = (await readFile(path, 'utf8')).split('\n');
  lines.forEach((line, i) => {
    for (const pattern of RAW) {
      for (const match of line.matchAll(pattern)) problems.push(`${relative(root, path)}:${i + 1}: ${match[0]}`);
    }
  });
}
if (problems.length) {
  console.error(`Raw colour literals outside tokens.css:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`check-tokens: ${checked} files, no raw colour literals outside tokens.css`);
