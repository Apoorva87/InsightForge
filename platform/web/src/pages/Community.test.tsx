import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp, type Direct } from '../test/mockApp';
import { gradedAnswers, stageFixtureLesson } from '../test/packageFixture';

// M3 slice 3: Community and My badges against the mock of builder's community.js.
async function openTopic(direct: Direct, title = 'Large Language Models: questions and ideas', lesson_id?: string) {
  const topic = await direct('POST', '/api/a/north/forum/topics',
    { title, body: 'What was the least obvious idea in this lesson for you?', ...(lesson_id ? { lesson_id } : {}) }, 'owner');
  return (topic.body as { id: string }).id;
}

describe('community', () => {
  it('tells a member that no discussion is open yet, and offers an admin the first topic', async () => {
    const sam = await renderApp('/a/north/community', 'sam');
    expect(await screen.findByText('Your academy hasn’t opened a discussion yet.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New topic' })).toBeNull();
    sam.unmount();
    await renderApp('/a/north/community', 'owner');
    expect(await screen.findByRole('link', { name: 'Create the first topic' })).toHaveAttribute('href', '/a/north/community/new');
    expect(screen.getByRole('link', { name: 'New topic' })).toBeInTheDocument();
  });

  it('lets an admin open a topic about a lesson', async () => {
    const { bodies } = await renderApp('/a/north/community/new', 'owner', {}, (direct) => stageFixtureLesson(direct, 'llm-briefly'));
    const form = await screen.findByRole('form', { name: 'New topic' });
    fireEvent.click(within(form).getByRole('button', { name: 'Open topic' }));
    expect(await within(form).findByText('Give the topic a title.')).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'When would a positive test be misleading?' } });
    fireEvent.change(within(form).getByLabelText('Opening post'), { target: { value: 'Post a question or explain one part in your own words.' } });
    await waitFor(() => expect(within(form).getByRole('option', { name: 'Large Language Models explained briefly' })).toBeInTheDocument());
    fireEvent.change(within(form).getByLabelText(/About a lesson/), { target: { value: 'llm-briefly' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Open topic' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'When would a positive test be misleading?' })).toBeInTheDocument();
    expect(bodies.find((b) => b.call === 'POST /api/a/north/forum/topics')!.body).toEqual({
      title: 'When would a positive test be misleading?', body: 'Post a question or explain one part in your own words.', lesson_id: 'llm-briefly' });
    const topics = screen.getByRole('navigation', { name: 'Topics' });
    expect(within(topics).getByRole('link', { name: /When would a positive test be misleading/ })).toHaveAttribute('aria-current', 'page');
    expect(within(topics).getByRole('link', { name: /When would/ })).toHaveTextContent('Lesson');
    expect(screen.getByRole('link', { name: 'Lesson: Large Language Models explained briefly' })).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view');
  });

  it('lets a member post and reply, naming the author and an excerpt, and keeps markup as text', async () => {
    let topicId = '';
    const { bodies } = await renderApp('/a/north/community', 'sam', {}, async (direct) => {
      topicId = await openTopic(direct);
      await direct('POST', `/api/a/north/forum/topics/${topicId}/posts`, { body: 'It picks a less likely word on purpose, at 01:07.' }, 'dana');
    });
    fireEvent.click(await screen.findByRole('link', { name: /Large Language Models: questions and ideas/ }));
    expect(await screen.findByText('What was the least obvious idea in this lesson for you?')).toBeInTheDocument();
    const composer = screen.getByRole('form', { name: 'Post to this topic' });
    expect(composer).toHaveTextContent('Posting in North Academy, under “Large Language Models: questions and ideas”.');
    fireEvent.change(within(composer).getByLabelText('Post to this topic'), { target: { value: '<img src=x onerror="alert(1)"> Why does it change each time?' } });
    fireEvent.click(within(composer).getByRole('button', { name: 'Post' }));
    const replies = await screen.findByRole('list', { name: 'Replies' });
    await waitFor(() => expect(replies).toHaveTextContent('<img src=x onerror="alert(1)"> Why does it change each time?'));
    expect(replies.querySelector('img')).toBeNull();

    fireEvent.click(within(replies).getByRole('button', { name: 'Reply to Dana' }));
    expect(screen.getByText(/Replying to/).closest('.em-replying')).toHaveTextContent('Replying to Dana: “It picks a less likely word on purpose, at 01:07.”');
    fireEvent.change(within(composer).getByLabelText('Post to this topic'), { target: { value: 'Thanks, that helps.' } });
    fireEvent.click(within(composer).getByRole('button', { name: 'Post reply' }));
    expect(await within(composer).findByText('Replied to Dana.')).toBeInTheDocument();
    const reply = bodies.filter((b) => b.call === `POST /api/a/north/forum/topics/${topicId}/posts`).at(-1)!.body as { parent_id: string };
    expect(reply.parent_id).toEqual(expect.any(String));
    await waitFor(() => expect(within(replies).getAllByRole('listitem').at(-1)).toHaveTextContent('Replying to Dana: “It picks a less likely word on purpose, at 01:07.”Thanks, that helps.'));
  });

  it('lets an admin hide a post with a reason that only admins see, and lock the topic', async () => {
    let topicId = '';
    await renderApp('/a/north/community', 'owner', {}, async (direct) => {
      topicId = await openTopic(direct);
      await direct('POST', `/api/a/north/forum/topics/${topicId}/posts`, { body: 'Buy cheap watches here.' }, 'sam');
    });
    fireEvent.click(await screen.findByRole('link', { name: /Large Language Models: questions/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hide the post by Sam' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hide the post by Sam?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide post' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Give a reason');
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'off topic' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide post' }));
    expect(await screen.findByText('Removed by an admin: off topic')).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('group', { name: 'Moderate this topic' })).getByRole('button', { name: 'Lock topic' }));
    expect(await screen.findByText('This topic is locked: no new posts for now.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Post to this topic' })).toBeNull();
    expect(within(screen.getByRole('navigation', { name: 'Topics' })).getByRole('link', { name: /Large Language Models/ })).toHaveTextContent('Locked');
    expect(screen.getByRole('button', { name: 'Reopen topic' })).toBeInTheDocument();
  });

  it('shows members that a post was removed, without the reason', async () => {
    await renderApp('/a/north/community', 'sam', {}, async (direct) => {
      const id = await openTopic(direct);
      const post = await direct('POST', `/api/a/north/forum/topics/${id}/posts`, { body: 'Spam.' }, 'dana');
      await direct('PATCH', `/api/a/north/forum/topics/${id}/posts/${(post.body as { id: string }).id}`, { hidden: true, reason: 'spam' }, 'owner');
    });
    fireEvent.click(await screen.findByRole('link', { name: /Large Language Models/ }));
    expect(await screen.findByText('Removed by an admin.')).toBeInTheDocument();
    expect(screen.queryByText(/spam/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Hide the post/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Moderate this topic' })).toBeNull();
  });

  it('lets an admin hide the opening post', async () => {
    await renderApp('/a/north/community', 'owner', {}, async (direct) => { await openTopic(direct); });
    fireEvent.click(await screen.findByRole('link', { name: /Large Language Models/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hide the opening post by Owner' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'removed' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide post' }));
    expect(await screen.findByText('Removed by an admin: removed')).toBeInTheDocument();
  });

  it('keeps the text, read-only, when the topic is closed while the member writes', async () => {
    let topicId = '';
    const { direct } = await renderApp('/a/north/community', 'sam', {}, async (setup) => {
      topicId = await openTopic(setup);
    });
    fireEvent.click(await screen.findByRole('link', { name: /Large Language Models/ }));
    const composer = await screen.findByRole('form', { name: 'Post to this topic' });
    fireEvent.change(within(composer).getByLabelText('Post to this topic'), { target: { value: 'A long thought I don’t want to lose.' } });
    await direct('PATCH', `/api/a/north/forum/topics/${topicId}`, { status: 'closed' }, 'owner');
    fireEvent.click(within(composer).getByRole('button', { name: 'Post' }));
    expect(await within(composer).findByRole('alert')).toHaveTextContent('This topic was closed to new posts while you were writing. Your text is still here');
    expect(await screen.findByText('This topic is closed. You can still read it.')).toBeInTheDocument();
    const text = within(screen.getByRole('form', { name: 'Post to this topic' })).getByLabelText('Post to this topic');
    expect(text).toHaveValue('A long thought I don’t want to lose.');
    expect(text).toHaveAttribute('readonly');
    expect(within(screen.getByRole('form', { name: 'Post to this topic' })).getByRole('button', { name: 'Post' })).toBeDisabled();
  });

  it('counts down when the member posts more than ten times a minute, keeping the text', async () => {
    let topicId = '';
    await renderApp('/a/north/community', 'sam', {}, async (setup) => {
      topicId = await openTopic(setup);
      for (let i = 0; i < 10; i += 1) await setup('POST', `/api/a/north/forum/topics/${topicId}/posts`, { body: `Note ${i + 1}` }, 'sam');
    });
    fireEvent.click(await screen.findByRole('link', { name: /Large Language Models/ }));
    const composer = await screen.findByRole('form', { name: 'Post to this topic' });
    fireEvent.change(within(composer).getByLabelText('Post to this topic'), { target: { value: 'One more thought.' } });
    fireEvent.click(within(composer).getByRole('button', { name: 'Post' }));
    expect(await within(composer).findByRole('alert')).toHaveTextContent('You’ve posted a lot in the last minute. Your text is still here.');
    expect(within(composer).getByRole('button', { name: /^Post again in \d+ s$/ })).toBeDisabled();
    expect(within(composer).getByLabelText('Post to this topic')).toHaveValue('One more thought.');
  });

  it('gives a member of another academy the same answer as a missing topic', async () => {
    let topicId = '';
    await renderApp('/a/north/community', 'pat', {}, async (direct) => {
      topicId = await openTopic(direct);
    });
    expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
    void topicId;
  });
});

describe('my badges', () => {
  it('shows a learner with none what to earn first', async () => {
    await renderApp('/a/north/badges', 'sam');
    expect(await screen.findByRole('heading', { level: 1, name: 'My badges' })).toBeInTheDocument();
    expect(screen.getByText(/No badges yet\. Pass a lesson’s graded quiz to earn/)).toBeInTheDocument();
    const toEarn = screen.getByRole('region', { name: 'Still to earn' });
    expect(within(toEarn).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('Only you can see your badges. Sharing a badge or joining a leaderboard isn’t available yet.')).toBeInTheDocument();
    expect(document.title).toBe('My badges · North Academy');
  });

  it('lists each award with its criterion, lesson and date after a perfect pass', async () => {
    await renderApp('/a/north/badges', 'sam', {}, async (direct) => {
      await stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' });
      const first = await direct('POST', '/api/a/north/lessons/llm-briefly/quiz/attempts', { revision: 1, answers: gradedAnswers(0) });
      expect((first.body as { awarded: Array<{ badge: string }> }).awarded.map((a) => a.badge)).toEqual(['first_lesson', 'perfect_score']);
    });
    const earned = await screen.findByRole('region', { name: 'Earned in North Academy' });
    const cards = within(earned).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    expect(earned).toHaveTextContent('First lessonPass your first graded lesson quiz.');
    expect(earned).toHaveTextContent('Perfect scoreAnswer every graded question in a lesson correctly.In Large Language Models explained briefly');
    expect(cards[0]).toHaveTextContent(/Earned \d{1,2} \w+ \d{4}/);
    expect(within(screen.getByRole('region', { name: 'Still to earn' })).getAllByRole('listitem')).toHaveLength(3);
  });

  it('is reachable from the library and the account menu', async () => {
    await renderApp('/a/north', 'sam');
    expect(await screen.findByRole('link', { name: 'My badges' })).toHaveAttribute('href', '/a/north/badges');
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(within(screen.getByRole('list', { name: 'Account' })).getByRole('link', { name: 'My badges' })).toHaveAttribute('href', '/a/north/badges');
  });
});
