import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { readFileText } from '../components/FormErrors';
import { checkLocalAssets, checkPackage, durationWarning, leafSections, readFolder, readZip, sha256Hex, type PackageSource } from './package';
import { fixtureFolder, fixturePackage, fixtureZipEntries, folderFile } from '../test/packageFixture';

const mutate = (change: (p: ReturnType<typeof fixturePackage>) => void) => {
  const p = fixturePackage();
  change(p);
  return p;
};
const paths = (problems: Array<{ path: string }>) => problems.map((p) => p.path);

describe('checkPackage', () => {
  it('accepts the fixture, counts it like the server and warns about the overlapping sub-sections', () => {
    const check = checkPackage(fixturePackage());
    expect(check.errors).toEqual([]);
    expect(check.counts).toMatchObject({ cues: 110, topSections: 1, leafSections: 2, stills: 6, audio: false });
    expect(check.warnings).toEqual([{
      path: '/sections/0/subsections/1', code: 'section_overlap',
      message: '“How LLMs Predict the Next Word” (05:42–07:36) overlaps “How Large Language Models Work and Learn” (00:00–06:07) by 25 s. '
        + 'Learners can pick either; the viewer keeps their choice.',
    }]);
    expect(leafSections(check.pkg!.sections).map((s) => s.start)).toEqual([0, 342.36]);
  });

  it('rejects anything that is not an InsightForge package', () => {
    expect(checkPackage([]).errors).toEqual([{ path: '', message: 'lesson.json isn’t a JSON object.' }]);
    expect(paths(checkPackage({ schema: 'insightforge.lesson/2' }).errors)).toEqual(['/schema']);
  });

  it('reports every rule from decision 8 at once, each at its JSON Pointer', () => {
    const p = mutate((pkg) => {
      pkg.youtube_id = 'not-an-id';
      pkg.transcript[3].text = '  ';
      pkg.transcript[109].end = 600;
      pkg.sections[0].subsections[0].start = 367;
      pkg.sections[0].subsections[1].end = 470;
      pkg.sections[0].frames[0].asset = 'f'.repeat(64);
      pkg.assets[1].content_type = 'video/mp4';
      pkg.assets[2].bytes = 6 * 1024 * 1024;
    });
    const { errors, pkg } = checkPackage(p);
    expect(pkg).toBeNull();
    expect(paths(errors)).toEqual([
      '/youtube_id', '/assets/1/content_type', '/assets/2/bytes', '/transcript/3/text', '/transcript/109',
      '/sections/0/frames/0/asset', '/sections/0/subsections/0/end', '/sections/0/subsections/1',
    ]);
    expect(errors.find((e) => e.path === '/transcript/109')!.message).toBe('Transcript line 110 is at 10:00, after the video ends (07:58).');
    expect(errors.find((e) => e.path === '/sections/0/subsections/0/end')!.message)
      .toBe('“How Large Language Models Work and Learn” ends at 06:07, before it starts at 06:07.');
    expect(errors.find((e) => e.path === '/sections/0/subsections/1')!.message)
      .toBe('“How LLMs Predict the Next Word” (05:42–07:50) runs outside “How Large Language Models Work and Learn” (00:00–07:36).');
    expect(errors.find((e) => e.path === '/assets/1/content_type')!.message).toMatch(/is video\/mp4\. Pictures must be JPEG, PNG or WebP\./);
  });

  it('allows a child to run up to one second past its parent', () => {
    expect(checkPackage(mutate((pkg) => { pkg.sections[0].subsections[1].end = 457.9; })).errors).toEqual([]);
  });

  it('refuses packages that point at video', () => {
    const p = mutate((pkg) => {
      (pkg as unknown as Record<string, unknown>).video_path = '../video/source.mp4';
      (pkg.sections[0].subsections[0] as unknown as Record<string, unknown>).clip_path = 'clips/section_0000_00.mp4';
    });
    expect(paths(checkPackage(p).errors)).toEqual(['/video_path', '/sections/0/subsections/0/clip_path']);
  });

  it('accepts the optional fields Amendment 1 allows to be absent and an audio summary in the manifest', () => {
    const p = mutate((pkg) => {
      delete pkg.sections[0].frames[0].caption;
      pkg.assets.push({ sha256: 'a'.repeat(64), content_type: 'audio/mpeg', bytes: 1000, role: 'audio_summary' });
      pkg.audio_summary = 'a'.repeat(64);
    });
    expect(checkPackage(p).errors).toEqual([]);
    expect(checkPackage(p).counts).toMatchObject({ stills: 6, audio: true });
    expect(paths(checkPackage(mutate((pkg) => { pkg.audio_summary = 'b'.repeat(64); })).errors)).toEqual(['/audio_summary']);
  });

  it('counts lesson.json toward the 60 MB cap', () => {
    expect(paths(checkPackage(fixturePackage(), 61 * 1024 * 1024).errors)).toEqual(['/assets']);
  });
});

describe('count caps (Amendment 2)', () => {
  it('caps cues, sections in total and frames per section', () => {
    const many = mutate((pkg) => {
      pkg.transcript = Array.from({ length: 20_001 }, (_, i) => ({ start: i / 100, end: i / 100 + 0.01, text: 'x' }));
      pkg.sections[0].subsections[0].frames = Array.from({ length: 101 }, () => ({ ...pkg.sections[0].frames[0] }));
      const leaf = pkg.sections[0].subsections[1];
      pkg.sections.push(...Array.from({ length: 498 }, () => ({ ...leaf, subsections: [] })));
    });
    expect(checkPackage(many).errors.filter((e) => /limit/.test(e.message))).toEqual([
      { path: '/transcript', message: 'The transcript has 20001 lines; the limit is 20,000.' },
      { path: '/sections/0/subsections/0/frames', message: '“How Large Language Models Work and Learn” has 101 pictures; the limit is 100 per section.' },
      { path: '/sections', message: 'The lesson has 501 sections; the limit is 500.' },
    ]);
  });
});

describe('durationWarning', () => {
  it('warns only beyond two seconds', () => {
    expect(durationWarning(fixturePackage(), 479.9)).toBeNull();
    expect(durationWarning(fixturePackage(), 600)).toMatchObject({ code: 'duration_mismatch', path: '/duration_seconds',
      message: 'YouTube says the video is 10:00, but the package says 07:58. The video may have changed since InsightForge prepared it.' });
  });
});

describe('readFolder', () => {
  it('finds lesson.json and the assets, and notes video files it will never upload', () => {
    const result = readFolder([...fixtureFolder(), folderFile('if-lesson/video/source.mp4', 'x')]);
    if ('error' in result) throw new Error(result.error);
    expect(result.source).toMatchObject({ name: 'if-lesson', kind: 'folder', videos: ['video/source.mp4'] });
    expect(result.source.assets.size).toBe(6);
  });

  it('explains a folder without lesson.json and a folder holding several lessons', () => {
    expect(readFolder([folderFile('output/notes.md', '#')])).toEqual({ error: expect.stringMatching(/no lesson\.json/) });
    expect(readFolder([...fixtureFolder({ root: 'packages/llm' }), ...fixtureFolder({ root: 'packages/donut' })]))
      .toEqual({ error: 'This folder holds more than one lesson. Choose the folder of one lesson.' });
  });
});

describe('checkLocalAssets', () => {
  const folderOf = (files: File[]) => (readFolder(files) as { source: PackageSource }).source;

  it('hashes each file and leaves absent ones to the server', async () => {
    const pkg = fixturePackage();
    const missing = pkg.assets[0].sha256;
    expect(await checkLocalAssets(pkg, folderOf(fixtureFolder({ without: [missing] })))).toEqual({ errors: [], absent: [missing] });
  });

  it('catches a damaged file whose content no longer matches its name', async () => {
    const pkg = fixturePackage();
    const sha = pkg.assets[0].sha256;
    const files = fixtureFolder({ without: [sha] });
    files.push(folderFile(`if-lesson/assets/${sha}.png`, new Uint8Array(pkg.assets[0].bytes), 'image/png'));
    const { errors } = await checkLocalAssets(pkg, folderOf(files));
    expect(errors).toEqual([{ path: '/assets/0/sha256', message: `Picture ${sha.slice(0, 12)} doesn’t match its name. The file may be damaged; export the package again.` }]);
  });

  it('computes sha256 like the exporter', async () => {
    expect(await sha256Hex(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('readZip (Amendment 2, decision 7)', () => {
  const zipFile = (entries: Record<string, Uint8Array>, name = 'assets.zip') => new File([zipSync(entries, { level: 6 })], name);

  it('unpacks lesson.json and the assets of the exporter’s layout', async () => {
    const result = await readZip(zipFile(fixtureZipEntries()));
    if ('error' in result) throw new Error(result.error);
    expect(result.source).toMatchObject({ name: 'assets.zip', kind: 'zip', videos: [] });
    expect(result.source.assets.size).toBe(6);
    const pkg = JSON.parse(await readFileText(result.source.lesson));
    expect(checkPackage(pkg).errors).toEqual([]);
    expect(await checkLocalAssets(pkg, result.source)).toEqual({ errors: [], absent: [] });
  });

  it('accepts an explicit assets/ directory entry', async () => {
    expect(await readZip(zipFile({ ...fixtureZipEntries(), 'assets/': new Uint8Array() }))).toHaveProperty('source');
  });

  it('rejects any other entry or path, naming them', async () => {
    const result = await readZip(zipFile({ ...fixtureZipEntries(), 'notes.md': new Uint8Array([35]), '../evil.png': new Uint8Array([1]),
      'llm/lesson.json': new Uint8Array([123]), 'assets/abc.png': new Uint8Array([1]), 'video/source.mp4': new Uint8Array([0]) }));
    expect(result).toEqual({ error: 'The zip holds entries a lesson can’t have: notes.md, ../evil.png, llm/lesson.json, assets/abc.png and 1 more. '
      + 'A lesson zip holds only lesson.json and assets/<sha256>.<jpg|png|webp|mp3>, as `insightforge package --zip` writes it.' });
  });

  it('explains a zip of the folder rather than of its contents', async () => {
    const nested = Object.fromEntries(Object.entries(fixtureZipEntries()).map(([name, data]) => [`llm/${name}`, data]));
    expect(await readZip(zipFile({ 'llm/': new Uint8Array(), ...nested }))).toEqual({ error:
      'Everything in this zip is inside a folder called llm/. Zip the files inside that folder instead, or choose the folder itself under Lesson folder.' });
  });

  it('needs lesson.json at the top', async () => {
    const { 'lesson.json': _, ...assets } = fixtureZipEntries();
    expect(await readZip(zipFile(assets))).toEqual({ error: 'The zip has no lesson.json at its top level.' });
  });

  it('checks uncompressed sizes before unpacking anything', async () => {
    // 6 MB of zeros compresses to a few KB: the cap applies to what it would unpack to.
    const bomb = `assets/${'a'.repeat(64)}.png`;
    expect(await readZip(zipFile({ ...fixtureZipEntries(), [bomb]: new Uint8Array(6 * 1024 * 1024) })))
      .toEqual({ error: `${bomb} unpacks to more than 5 MB, the limit for one asset.` });
    const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`assets/${String(i).padStart(64, '0')}.png`, new Uint8Array(5 * 1024 * 1024)]));
    expect(await readZip(zipFile({ ...fixtureZipEntries(), ...many }))).toEqual({ error: expect.stringMatching(/^The zip unpacks to 65\.\d MB; the limit is 60 MB\.$/) });
  });

  it('explains a file that isn’t a zip', async () => {
    expect(await readZip(new File(['not a zip'], 'lesson.zip'))).toEqual({ error: 'This file isn’t a zip archive, or it’s damaged.' });
  });
});
