import { RequestError } from './library.js';

export const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function validateQuiz(source, duration, sectionIds) {
  const problems = [];
  const seen = new Set();
  const issue = (path, message) => problems.push({ path, message });
  function object(value, path) {
    if (record(value)) return value;
    issue(path, 'Expected an object.');
    return {};
  }
  function list(value, path, min, max, read) {
    if (Array.isArray(value) && value.length >= min && value.length <= max) {
      return value.map((entry, index) => read(entry, path + '/' + index));
    }
    issue(path, `Expected an array of ${min} to ${max} items.`);
    return [];
  }
  function string(value, path, max) {
    if (typeof value === 'string' && value.length <= max && value.isWellFormed()
      && !value.includes('\0') && value.trim()) return value;
    issue(path, `Expected nonempty text up to ${max} characters.`);
  }
  function id(value, path, ids) {
    if (typeof value !== 'string' || !idPattern.test(value) || ids.has(value)) {
      issue(path, 'Expected a unique question or choice ID.');
    } else {
      ids.add(value);
    }
    return value;
  }
  function time(value, path) {
    if (!Number.isFinite(value) || value < 0 || value > duration) {
      issue(path, 'Expected a time within the video.');
    }
    return value;
  }
  const quiz = object(source, '/quiz');
  if (quiz.schema !== 'insightforge.quiz/1') issue('/quiz/schema', 'Expected insightforge.quiz/1.');
  const pass_percent = quiz.pass_percent === undefined ? 75 : quiz.pass_percent;
  if (!Number.isInteger(pass_percent) || pass_percent < 1 || pass_percent > 100) {
    issue('/quiz/pass_percent', 'Expected a whole percent from 1 to 100.');
  }
  function question(value, path, practice) {
    const q = object(value, path);
    const section_id = q.section_id;
    if (typeof section_id !== 'string' || !sectionIds.has(section_id)) {
      issue(path + '/section_id', 'Expected a section from this lesson.');
    }
    const choiceIds = new Set();
    const choices = list(q.choices, path + '/choices', 2, 6, (entry, choicePath) => {
      const choice = object(entry, choicePath);
      return { id: id(choice.id, choicePath + '/id', choiceIds),
        text: string(choice.text, choicePath + '/text', 300) };
    });
    if (!choiceIds.has(q.answer)) issue(path + '/answer', 'Expected a choice ID from this question.');
    const result = { id: id(q.id, path + '/id', seen), section_id, choices, answer: q.answer,
      prompt: string(q.prompt, path + '/prompt', 500),
      explanation: string(q.explanation, path + '/explanation', 1000),
      rewatch_seconds: time(q.rewatch_seconds, path + '/rewatch_seconds') };
    if (practice) result.at_seconds = time(q.at_seconds, path + '/at_seconds');
    return result;
  }
  const practice = list(quiz.practice, '/quiz/practice', 0, 12, (q, path) => question(q, path, true));
  const graded = list(quiz.graded, '/quiz/graded', 0, 20, (q, path) => question(q, path, false));
  if (problems.length) throw new RequestError(422, { error: 'Invalid InsightForge quiz.', problems });
  const key = Object.fromEntries(graded.map(({ id, answer, explanation, rewatch_seconds }) =>
    [id, { answer, explanation, rewatch_seconds }]));
  return { pass_percent, practice, key,
    graded: graded.map(({ id, section_id, prompt, choices }) => ({ id, section_id, prompt, choices })) };
}
