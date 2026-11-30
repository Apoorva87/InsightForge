# InsightForge platform overview

InsightForge helps people turn video lessons into structured, reviewable learning. It has two related experiences.

## Local video knowledge extractor

The Python application takes a YouTube URL and can produce structured notes, a transcript, scene and topic frames, optional section clips, and an optional audio summary. It can use a local Ollama or LM Studio model, or an explicitly configured API provider. The command line workflow is for people who want to process material on their own machine.

## Learning academy

The academy organizes lessons into courses and playlists. Learners browse video tiles, stream lessons from YouTube, read timestamped transcripts or original timed study guides, complete practice and graded questions, and track their own progress and badges. Authors can prepare, review, and publish structured lesson packages.

The academy streams lesson video from YouTube. It stores lesson text, assessments, progress, and only the image or audio assets explicitly included in lesson packages. It does not download or retain the streamed lesson video.

## Learner flow

1. Find a course or playlist and open a lesson.
2. Watch the video and follow its transcript or study guide.
3. Practice with questions, then complete the graded assessment.
4. Review course progress and personal achievements.

## Authoring flow

1. Prepare a lesson from a YouTube source.
2. Review its sections, timed text, questions, and any attached assets.
3. Validate the package and publish it into a course or playlist.

## Product principles

- Keep streamed video at its source.
- Give learners clear, ordered paths through related lessons.
- Make learning checks and progress understandable.
- Keep lesson packages inspectable and portable.
- Support local-first processing for creators who want it.

See [the architecture guide](ARCHITECTURE.md), [the lesson package specification](LESSON_PACKAGE_SPEC.md), and [the platform guide](../platform/README.md) for implementation details.
