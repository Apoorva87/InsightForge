# Author a local lesson bundle

Use a WebVTT file you already have for a video you own or have permission to publish. The converter works from local files. The publisher contacts the development API on `127.0.0.1:4176`.

## Worked example

From `v2/`, build and check a bundle using the synthetic captions:

```sh
npm run bundle -- \
  --vtt authoring/fixtures/features.vtt \
  --youtube M1Fixture01 \
  --lesson-id reading-captions \
  --title 'Reading captions' \
  --duration 10 \
  --out ./.caption-bundle.local
npm run bundle:check ./.caption-bundle.local
```

Both commands print the same SHA-256 digest, four cues and one chapter. For playback, substitute your real 11-character YouTube ID, its duration in seconds, and your matching WebVTT file. The output directory must be new or empty. The bundle contains `manifest.json`, `transcript.json`, `chapters.json` and `summary.md`.

The converter preserves cue times and line breaks and strips WebVTT formatting. Overlapping or out-of-bounds cues are reported before files are written. An existing bundle-compatible cue ID is kept. A missing ID gets a stable `cue-N`, skipping IDs already in use. Other WebVTT identifiers get deterministic `vtt-…` IDs.

Auto-generated rolling captions often contain overlapping cues. The converter reports those overlaps with the affected cue fields. Export edited or uploaded captions for the bundle.

Optionally pass `--chapters chapters.json` and `--summary summary.md`. Chapters are an array of objects such as `{"id":"comparison","heading":"Compare readings","first_cue_id":"intro"}`. Refer to IDs in the generated transcript. With no chapter file, the converter uses the lesson title and the first cue. The generated manifest uses English and lesson revision 1.

Start `npm run dev:api` in a separate terminal from `v2/`, then publish the checked directory:

```sh
npm run publish:local -- --academy north --course foundations ./.caption-bundle.local
```

The receipt includes the bundle digest, lesson revision and course revision. Repeating it with the same bundle returns the existing import and keeps the publication revision. If publishing fails after import, the error includes the saved draft receipt.

For the playback check on the prepublished dev fixtures, sign in as `owner` to open the new lesson. Existing learners stay on their assigned course revision. To test as an enrolled learner, publish your lesson first in a fresh local database using `DEV_AUTH=1 npm start`. That command seeds enrollment and course records.
