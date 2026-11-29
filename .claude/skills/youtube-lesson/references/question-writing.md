# Writing questions that hold up

A learner who answers a practice question wrongly cannot continue until they answer it correctly,
and the graded quiz decides a badge. A question with a wrong key, or with two defensible answers,
is therefore worse than no question. These are the faults to avoid; none of them can be caught by
a script.

## Only what the video says

Use only what the transcript states. No outside knowledge, even when you know it to be true, and
nothing about the presenter, the channel, sponsors or other videos. Test: could someone who watched
carefully, and knows nothing else, get it right? If the answer needs something the video only
hints at, pick a different fact.

Set `evidence_cue` to the line where the answer is first given, not where the topic is introduced.
The learner is sent back to that line after a wrong answer.

## One correct choice, three plausible wrong ones

- Exactly one choice is correct, and exactly three are wrong.
- Each wrong choice should be something a person who did not watch might believe. A common
  misconception the video corrects is ideal. An absurd choice just makes the question easier.
- No wrong choice may be partly right. If you find yourself thinking "well, in a sense…", rewrite it.
- Never use "all of the above", "none of the above" or "both A and B". The choices are shuffled,
  and these make more than one answer defensible. The check rejects them.

## No give-aways

- Keep the four choices similar in length and grammatical form. The correct one is very often the
  longest and most qualified; trim it or lengthen the others.
- Do not repeat a distinctive word from the prompt only in the correct choice.
- Avoid absolute words ("always", "never") only in wrong choices.
- Write the correct answer in your own words rather than copying the transcript line, so the
  question tests understanding and not recognition.

## Ask about ideas, not trivia

Prefer what something means, why a step works or what follows from it, over numbers, names and
dates said in passing. A good practice question checks the one idea the section just explained.
A good graded question may connect two sections.

Practice and graded questions must not repeat each other. Graded questions should, between them,
draw on every major part of the lesson.

## Wording

- A prompt is one clear question, at most 500 characters. A choice is at most 300.
- The explanation is one or two plain sentences saying why the correct choice is right. It is
  shown after answering, so it should teach, not just restate the key.
- Write formulas in LaTeX between single dollar signs: `$e^{i\pi} = -1$`. No other markup.
- If the transcript is automatic captions, use the correct spelling of a term, not the caption's
  mishearing.
