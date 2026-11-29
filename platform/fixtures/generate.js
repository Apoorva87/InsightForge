import { writeFile } from 'node:fs/promises';
import { sha256 } from '../server/bundles.js';
import { fixtureYoutubeId } from './data.js';

const sections = [
  ['Choose a reference', [
    'Start by choosing one reference mark.',
    'Write down the units beside every reading.',
    'Use the same units for the next reading.',
    'Record the observation time separately.',
    'A missing observation leaves a gap.',
    'Leave that gap visible in the table.',
    'Keep the first reading in its original form.',
    'Check which direction counts as positive.',
    'Place the reference at the top of the page.',
    'Try explaining the reference to a classmate.',
  ]],
  ['Compare observations', [
    'Subtract the first reading from the second reading.',
    'A positive difference indicates an increase.',
    'A negative difference indicates a decrease.',
    'Zero means the two readings match.',
    'Compare the third reading with the second.',
    'Next compare the third reading with the first.',
    'The baseline changes the answer you report.',
    'Name the baseline in your explanation.',
    'Include the units after the difference.',
    'Check the subtraction against a number line.',
  ]],
  ['Explain the pattern', [
    'The largest reading gives a level.',
    'The largest difference gives a change.',
    'Circle the pair of readings with the largest change.',
    'Read both observation times aloud.',
    'A longer interval can allow a larger change.',
    'Divide the change by elapsed time to compare rates.',
    'Write the rate with its time unit.',
    'Mark any interval that lacks a reading.',
    'Decide which comparison your evidence supports.',
    'Check that a classmate can repeat your reasoning.',
  ]],
  ['Review your reasoning', [
    'State the reference and the units.',
    'Point to the observations you compared.',
    'Show the subtraction on a separate line.',
    'Explain the direction of change in one sentence.',
    'Name any gap that affects your conclusion.',
    'Recalculate when the baseline changes.',
    'Look for a sign error before submitting.',
    'Keep the change and the final level separate.',
    'Summarize the pattern in your own words.',
    'Finish by noting what you would measure next.',
  ]],
];

for (const [academy, example] of [['north', 'river gauge'], ['west', 'rain tank']]) {
  const cues = [];
  const chapters = [];
  for (const [heading, lines] of sections) {
    chapters.push({ id: 'chapter-' + (chapters.length + 1), heading, first_cue_id: 'cue-' + (cues.length + 1) });
    for (const [index, line] of lines.entries()) {
      const start = cues.length * 8;
      cues.push({ id: 'cue-' + (cues.length + 1), start_s: start, end_s: start + 6,
        text: index === 0 ? `For the ${example}: ${line}` : line });
    }
  }
  const assets = {
    'transcript.json': JSON.stringify(cues, null, 2) + '\n',
    'chapters.json': JSON.stringify(chapters, null, 2) + '\n',
    'summary.md': `# Reading a ${example}\n\nChoose a baseline, compare observations, and explain how the evidence supports your answer.\n`,
  };
  const manifest = {
    schema_version: 1, lesson_id: 'comparing-observations', title: 'Comparing observations', language: 'en',
    youtube_id: fixtureYoutubeId, duration_s: 320, revision: 1,
    assets: Object.entries(assets).map(([filename, content]) => ({ filename, sha256: sha256(content) })),
  };
  const files = { ...assets, 'manifest.json': JSON.stringify(manifest, null, 2) + '\n' };
  await Promise.all(Object.entries(files).map(([filename, content]) =>
    writeFile(new URL(`./bundles/${academy}/${filename}`, import.meta.url), content)));
}
