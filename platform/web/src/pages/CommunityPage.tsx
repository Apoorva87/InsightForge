import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, keys, paths, problemOf, StaleResponseError, write, type AcademyScope } from '../api/client';
import type { AuthoringIndex, ForumPost, ForumTopic, ForumTopicPage, LibraryItem, TopicStatus } from '../api/types';
import { useScopedQuery } from '../api/useScopedQuery';
import { useCrumbs } from '../app/AcademyShell';
import { useApp } from '../app/AppContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { excerpt, length, MAX_POST, MAX_REASON, MAX_TITLE, when } from '../lib/community';
import { isAdmin } from '../lib/roles';
import { UnavailablePage } from './UnavailablePage';

/** Refetch the open topic this often while the page is visible (plan: "refresh … periodically while open"). */
const REFRESH_MS = 30_000;
const STATUS_TEXT: Record<TopicStatus, string> = { open: 'Open', locked: 'Locked', closed: 'Closed' };

/**
 * /a/:academy/community[/new|/:topic] (M3 slice 3; plan "Community chat"; mockup "community"): admin-opened topics on
 * the left, the chosen topic on the right. Any active member posts and replies; admins open, lock or close topics and
 * hide posts with a reason. Everything is plain text, rendered as text. The server is the authority on every rule.
 */
export function CommunityPage({ mode = 'topic' }: { mode?: 'topic' | 'new' }) {
  const { academy: slug = '', topic: topicId } = useParams();
  const { scope, session } = useApp();
  const academy = session.status === 'ok' ? session.academies.find((a) => a.slug === slug) ?? null : null;
  const admin = !!academy && isAdmin(academy.roles);
  const [token, setToken] = useState(0);
  const topics = useScopedQuery<{ topics: ForumTopic[] }>(scope, keys.forumTopics(slug), paths.forumTopics(slug), token);
  const [kept, setKept] = useState<{ slug: string; topics: ForumTopic[] } | null>(null);
  useCrumbs({});
  useEffect(() => {
    document.title = `Community · ${academy?.name ?? 'InsightForge'}`;
  }, [academy?.name]);
  useEffect(() => {
    if (topics.status === 'ok') setKept({ slug, topics: topics.data.topics });
  }, [topics, slug]);
  const reloadTopics = useCallback(() => {
    scope.invalidate(keys.forumTopics(slug));
    setToken((t) => t + 1);
  }, [scope, slug]);

  if (topics.status === 'unavailable') return <UnavailablePage homeHref={`/a/${encodeURIComponent(slug)}`} />;
  const list = kept?.slug === slug ? kept.topics : null;
  const base = `/a/${encodeURIComponent(slug)}/community`;

  return (
    <main className="em-page em-community" aria-busy={!list || undefined}>
      <section className="em-card em-topics" aria-labelledby="community-title">
        <div className="em-topics-head">
          <div>
            <p className="em-kicker">{academy?.name}</p>
            <h1 id="community-title" className="em-card-title">Community</h1>
          </div>
          {admin && <Link className="em-button em-button-primary" to={`${base}/new`}>New topic</Link>}
        </div>
        {topics.status === 'error' && !list && <p role="alert" className="em-topics-empty">Couldn’t load the topics. Reload the page to try again.</p>}
        {list && list.length === 0 && (
          <div className="em-topics-empty">
            {admin
              ? <><p>No one can post until a topic is open.</p><Link to={`${base}/new`}>Create the first topic</Link></>
              : <p>Your academy hasn’t opened a discussion yet.</p>}
          </div>
        )}
        {list && list.length > 0 && (
          <nav aria-label="Topics">
            <ul className="em-topic-list">
              {list.map((t) => (
                <li key={t.id}>
                  <Link className="em-topic-link" to={`${base}/${encodeURIComponent(t.id)}`} aria-current={t.id === topicId ? 'page' : undefined}>
                    {(t.lesson_id || t.status !== 'open') && (
                      <span className="em-pill-row">
                        {t.lesson_id && <span className="em-pill" data-tone="accent">Lesson</span>}
                        {t.status !== 'open' && <span className="em-pill">{STATUS_TEXT[t.status]}</span>}
                      </span>
                    )}
                    <span className="em-topic-title">{t.title}</span>
                    <span className="em-topic-meta em-tnum">
                      {t.post_count} {t.post_count === 1 ? 'post' : 'posts'} · opened by {t.author_name ?? 'an admin'} {when(t.created_at)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </section>
      <div className="em-card em-topic-pane">
        {mode === 'new' ? (
          admin ? <NewTopic slug={slug} academyName={academy?.name ?? ''} onCreated={reloadTopics} />
            : <p className="em-muted em-topic-placeholder">Only academy admins open topics.</p>
        ) : topicId ? (
          <TopicView key={topicId} slug={slug} topicId={topicId} admin={admin} academyName={academy?.name ?? ''} onChanged={reloadTopics} />
        ) : (
          <p className="em-muted em-topic-placeholder">{list?.length ? 'Choose a topic to read it and join in.' : ''}</p>
        )}
      </div>
    </main>
  );
}

type Load = { status: 'loading' } | { status: 'unavailable' } | { status: 'error' }
  | { status: 'ok'; topic: ForumTopic; opening: ForumPost | null; replies: ForumPost[]; nextBefore: string | null; earlierLoaded: boolean };

function mergeReplies(older: ForumPost[], newer: ForumPost[]): ForumPost[] {
  const byId = new Map<string, ForumPost>();
  for (const p of [...older, ...newer]) byId.set(p.id, p);
  return [...byId.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
}

async function fetchPage(scope: AcademyScope, slug: string, topicId: string, before?: string): Promise<ForumTopicPage> {
  const key = before ? [...keys.forumTopic(slug, topicId), 'before', before] as const : keys.forumTopic(slug, topicId);
  scope.invalidate(key);
  return scope.get<ForumTopicPage>(key, paths.forumTopic(slug, topicId, before));
}

function TopicView({ slug, topicId, admin, academyName, onChanged }: {
  slug: string; topicId: string; admin: boolean; academyName: string; onChanged: () => void;
}) {
  const { scope } = useApp();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [status, setStatus] = useState('');
  const [hiding, setHiding] = useState<ForumPost | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string[] | null>(null);
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [replyToId, setReplyToId] = useState<string | null>(null);
  // The unsent text lives here, so it survives the topic closing under the writer (409) and stays copyable.
  const [draft, setDraft] = useState('');
  const live = useRef(true);
  const refreshVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    try {
      const page = await fetchPage(scope, slug, topicId);
      if (!live.current || version !== refreshVersion.current) return;
      // builder: the opening post is always posts[0]; the rest are the newest replies, oldest first.
      const [opening = null, ...newest] = page.posts;
      setLoad({
          status: 'ok', topic: page.topic, opening, earlierLoaded: false,
          // Discard older pages on refresh: their moderation state may have changed on the server.
          replies: newest,
          nextBefore: page.next_before ?? null,
      });
    } catch (error) {
      if (!live.current || version !== refreshVersion.current || error instanceof StaleResponseError) return;
      setLoad(error instanceof ApiError && error.unavailable ? { status: 'unavailable' } : { status: 'error' });
    }
  }, [scope, slug, topicId]);

  useEffect(() => {
    live.current = true;
    refresh();
    // Plan: refresh the active topic when it regains focus and periodically while open.
    const visible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(visible, REFRESH_MS);
    return () => {
      live.current = false;
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
      window.clearInterval(timer);
    };
  }, [refresh]);

  // Lesson titles for a topic's lesson link: the caller's library, and for admins every lesson (an admin may open a
  // topic about a lesson that isn't shared yet).
  useEffect(() => {
    let on = true;
    scope.get<LibraryItem[]>(keys.library(slug), paths.packages(slug)).then((items) => on && setLibrary((prev) => [...items, ...prev]), () => undefined);
    if (admin) {
      scope.get<AuthoringIndex>(keys.authoring(slug), paths.authoring(slug))
        .then((index) => on && setLibrary((prev) => [...prev, ...index.lessons.map((l) => ({ lesson_id: l.lesson_id, title: l.title }) as LibraryItem)]), () => undefined);
    }
    return () => {
      on = false;
    };
  }, [scope, slug, admin]);

  if (load.status === 'unavailable') {
    return <div className="em-topic-placeholder"><h2 className="em-card-title">This topic isn’t available.</h2><p className="em-muted">It may have been removed, or it belongs to another academy.</p></div>;
  }
  if (load.status === 'error') return <p role="alert" className="em-topic-placeholder">Couldn’t load this topic. Reload the page to try again.</p>;
  if (load.status === 'loading') return <div aria-busy="true" className="em-topic-placeholder" />;

  const { topic, opening, replies, nextBefore } = load;
  const lessonTitle = topic.lesson_id ? library.find((l) => l.lesson_id === topic.lesson_id)?.title ?? null : null;
  const byId = new Map(replies.map((p) => [p.id, p]));
  if (opening) byId.set(opening.id, opening);
  const selectedReply = replyToId ? byId.get(replyToId) : undefined;
  const replyTo = selectedReply && !selectedReply.hidden ? selectedReply : null;
  const replyUnavailable = replyToId !== null && !replyTo;

  const loadEarlier = async () => {
    if (!nextBefore) return;
    const version = refreshVersion.current;
    try {
      const page = await fetchPage(scope, slug, topicId, nextBefore);
      if (!live.current || version !== refreshVersion.current) return;
      const older = page.posts.slice(1); // posts[0] is the opening post again
      setLoad((prev) => (prev.status === 'ok'
        ? { ...prev, replies: mergeReplies(older, prev.replies), nextBefore: page.next_before ?? null, earlierLoaded: true } : prev));
    } catch (error) {
      if (live.current && version === refreshVersion.current && !(error instanceof StaleResponseError)) setStatus('Couldn’t load earlier posts. Try again.');
    }
  };

  const setTopicStatus = async (next: TopicStatus) => {
    setStatus('');
    try {
      const updated = await write<ForumTopic>(scope, slug, 'PATCH', paths.forumTopic(slug, topicId), { status: next });
      setLoad((prev) => (prev.status === 'ok' ? { ...prev, topic: updated } : prev));
      setStatus(next === 'open' ? 'The topic is open again.' : next === 'locked' ? 'The topic is locked. No one can post until it’s reopened.'
        : 'The topic is closed. Everyone can still read it.');
      onChanged();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      setStatus(`Couldn’t change the topic. ${problemOf(error).message ?? 'Try again.'}`);
    }
  };

  const hide = async () => {
    if (!hiding) return;
    const why = reason.trim();
    if (!why || length(why) > MAX_REASON) {
      setFailure([`Give a reason, up to ${MAX_REASON} characters. Admins see it; members see that the post was removed.`]);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const updated = await write<ForumPost>(scope, slug, 'PATCH', paths.forumPost(slug, topicId, hiding.id), { hidden: true, reason: why });
      // A read started before moderation must not restore the just-hidden text.
      refreshVersion.current += 1;
      setLoad((prev) => (prev.status === 'ok' ? {
        ...prev, opening: prev.opening?.id === updated.id ? updated : prev.opening,
        replies: prev.replies.map((p) => (p.id === updated.id ? updated : p)),
      } : prev));
      setHiding(null);
      setReason('');
      setStatus(`Hid the post by ${updated.author_name ?? 'a member'}.`);
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      setFailure(['Couldn’t hide the post.', ...(problemOf(error).message ? [problemOf(error).message!] : [])]);
    } finally {
      setBusy(false);
    }
  };

  const posted = (post: ForumPost) => {
    setLoad((prev) => (prev.status === 'ok' ? { ...prev, replies: mergeReplies(prev.replies, [post]) } : prev));
    onChanged();
  };

  return (
    <article className="em-topic" aria-labelledby="topic-title">
      <header className="em-topic-head">
        <p className="em-topic-kicker">
          {topic.lesson_id && (
            <a className="em-pill" data-tone="accent" href={paths.lessonView(slug, topic.lesson_id)}>
              Lesson{lessonTitle ? `: ${lessonTitle}` : ''}
            </a>
          )}
          <span>Opened by {topic.author_name ?? 'an admin'} {when(topic.created_at)}</span>
          {topic.status !== 'open' && <span className="em-pill">{STATUS_TEXT[topic.status]}</span>}
        </p>
        <h2 id="topic-title" className="em-topic-heading">{topic.title}</h2>
        {admin && (
          <div className="em-topic-admin" role="group" aria-label="Moderate this topic">
            {topic.status !== 'locked' && topic.status !== 'closed' && <button type="button" className="em-link-button" onClick={() => setTopicStatus('locked')}>Lock topic</button>}
            {topic.status !== 'closed' && <button type="button" className="em-link-button" onClick={() => setTopicStatus('closed')}>Close topic</button>}
            {topic.status !== 'open' && <button type="button" className="em-link-button" onClick={() => setTopicStatus('open')}>Reopen topic</button>}
          </div>
        )}
        {opening && <PostBody post={opening} admin={admin} opening />}
        {admin && opening && !opening.hidden && <button type="button" className="em-link-button" onClick={() => { setFailure(null); setReason(''); setHiding(opening); }}
          aria-label={`Hide the opening post by ${opening.author_name ?? 'a member'}`}>Hide opening post</button>}
      </header>
      <p className="em-status" role="status">{status}</p>
      {nextBefore && <button type="button" className="em-button em-button-quiet em-earlier" onClick={loadEarlier}>Show earlier posts</button>}
      {replies.length === 0 ? <p className="em-muted">No replies yet.{topic.status === 'open' ? ' Be the first.' : ''}</p> : (
        <ol className="em-posts" aria-label="Replies">
          {replies.map((post) => {
            const parent = post.parent_id ? byId.get(post.parent_id) ?? null : null;
            return (
              <li key={post.id} className="em-post" data-reply={post.parent_id ? '' : undefined}>
                <div className="em-post-head">
                  <b>{post.author_name ?? 'A member'}</b>
                  <span className="em-muted em-tnum">{when(post.created_at)}</span>
                </div>
                {post.parent_id && (
                  <p className="em-post-parent">
                    Replying to {parent ? `${parent.author_name ?? 'a member'}${parent.hidden ? '' : `: “${excerpt(parent.body, 70)}”`}` : 'an earlier post'}
                  </p>
                )}
                <PostBody post={post} admin={admin} />
                <div className="em-post-actions">
                  {topic.status === 'open' && !post.hidden && (
                    <button type="button" className="em-link-button" onClick={() => { setReplyToId(post.id); document.getElementById('post-body')?.focus(); }}
                      aria-label={`Reply to ${post.author_name ?? 'this post'}`}>Reply</button>
                  )}
                  {admin && !post.hidden && (
                    <button type="button" className="em-link-button" onClick={() => { setFailure(null); setReason(''); setHiding(post); }}
                      aria-label={`Hide the post by ${post.author_name ?? 'a member'}`}>Hide post</button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {topic.status !== 'open' && (
        <p className="em-topic-closed">{topic.status === 'locked' ? 'This topic is locked: no new posts for now.' : 'This topic is closed. You can still read it.'}</p>
      )}
      {(topic.status === 'open' || draft.trim() !== '') && (
        <Composer slug={slug} topic={topic} academyName={academyName} replyTo={topic.status === 'open' ? replyTo : null} replyUnavailable={replyUnavailable} clearReply={() => setReplyToId(null)}
          draft={draft} setDraft={setDraft} onPosted={posted} onClosed={refresh} />
      )}
      <ConfirmDialog open={!!hiding} title={hiding ? `Hide the post by ${hiding.author_name ?? 'a member'}?` : ''} action="Hide post" busy={busy}
        failure={failure} onConfirm={hide} onCancel={() => { setHiding(null); setFailure(null); }}>
        {hiding && (
          <>
            <p>Members will see “Removed by an admin” in its place, and replies to it stay. Only admins see the reason.</p>
            <div className="em-field">
              <label htmlFor="hide-reason">Reason</label>
              <textarea id="hide-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={MAX_REASON * 2} />
            </div>
          </>
        )}
      </ConfirmDialog>
    </article>
  );
}

function PostBody({ post, admin, opening = false }: { post: ForumPost; admin: boolean; opening?: boolean }) {
  if (post.hidden) {
    return (
      <p className="em-post-removed">
        Removed by an admin{admin && post.hidden_reason ? `: ${post.hidden_reason}` : '.'}
      </p>
    );
  }
  // Plain text, rendered as text: markup in a post stays visible characters (work order ruling 8).
  return <p className={opening ? 'em-topic-prompt' : 'em-post-body'}>{post.body}</p>;
}

function Composer({ slug, topic, academyName, replyTo, replyUnavailable, clearReply, draft: body, setDraft: setBody, onPosted, onClosed }: {
  slug: string; topic: ForumTopic; academyName: string; replyTo: ForumPost | null; replyUnavailable: boolean; clearReply: () => void;
  draft: string; setDraft: (text: string) => void; onPosted: (post: ForumPost) => void; onClosed: () => void;
}) {
  const { scope } = useApp();
  const closed = topic.status !== 'open';
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [waitUntil, setWaitUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [done, setDone] = useState('');
  const id = useId();
  const wait = Math.max(0, Math.ceil((waitUntil - now) / 1000));
  useEffect(() => {
    if (!waitUntil) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waitUntil]);
  useEffect(() => {
    if (waitUntil && wait === 0) setWaitUntil(0);
  }, [wait, waitUntil]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (replyUnavailable) return;
    const text = body.trim();
    setDone('');
    if (!text) return setError('Write something to post.');
    if (length(text) > MAX_POST) return setError(`Posts are up to ${MAX_POST.toLocaleString('en')} characters; this one has ${length(text).toLocaleString('en')}.`);
    setError('');
    setSending(true);
    try {
      const post = await write<ForumPost>(scope, slug, 'POST', paths.forumPosts(slug, topic.id), { body: text, ...(replyTo ? { parent_id: replyTo.id } : {}) });
      setBody('');
      clearReply();
      setDone(replyTo ? `Replied to ${replyTo.author_name ?? 'the post'}.` : 'Posted.');
      onPosted(post);
    } catch (e) {
      if (e instanceof StaleResponseError) return;
      const { message, fields } = problemOf(e);
      if (e instanceof ApiError && e.status === 429) {
        const after = Number((e.body as { retry_after?: unknown } | null)?.retry_after) || 60;
        setNow(Date.now());
        setWaitUntil(Date.now() + after * 1000);
        setError('You’ve posted a lot in the last minute. Your text is still here.');
      } else if (e instanceof ApiError && e.status === 409) {
        setError('This topic was closed to new posts while you were writing. Your text is still here; copy it if you need it.');
        onClosed();
      } else if (fields.body) setError(fields.body);
      else if (e instanceof ApiError && e.status === 404) setError('The post you replied to, or this topic, isn’t available any more.');
      else setError(`Couldn’t post. ${message ?? 'Check your connection and try again.'}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="em-composer" onSubmit={submit} noValidate aria-labelledby={`${id}-label`}>
      {replyTo && (
        <div className="em-replying">
          <span>Replying to <b>{replyTo.author_name ?? 'a member'}</b>: “{excerpt(replyTo.body)}”</span>
          <button type="button" className="em-link-button" onClick={clearReply}>Cancel reply</button>
        </div>
      )}
      {replyUnavailable && (
        <div className="em-replying" role="status">
          <span>The post you were replying to is no longer shown. Your draft is still here.</span>
          <button type="button" className="em-link-button" onClick={clearReply}>Cancel reply</button>
        </div>
      )}
      <label id={`${id}-label`} htmlFor="post-body" className="em-composer-label">Post to this topic</label>
      <textarea id="post-body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} aria-invalid={!!error || undefined} readOnly={closed}
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`} />
      <p id={`${id}-hint`} className="em-hint">
        Posting in {academyName}, under “{topic.title}”. Plain text, up to {MAX_POST.toLocaleString('en')} characters. Everyone in the academy can read it; your email stays private.
      </p>
      {error && <p id={`${id}-error`} className="em-field-error" role="alert">{error}</p>}
      <div className="em-form-actions">
        <button type="submit" className="em-button em-button-primary" disabled={sending || wait > 0 || closed || replyUnavailable}>
          {sending ? 'Posting…' : wait > 0 ? `Post again in ${wait} s` : replyTo ? 'Post reply' : 'Post'}
        </button>
        <p className="em-status" role="status">{done}</p>
      </div>
    </form>
  );
}

function NewTopic({ slug, academyName, onCreated }: { slug: string; academyName: string; onCreated: () => void }) {
  const { scope } = useApp();
  const navigate = useNavigate();
  // Any lesson of the academy (builder checks it exists), from the authoring index admins already read.
  const index = useScopedQuery<AuthoringIndex>(scope, keys.authoring(slug), paths.authoring(slug));
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [lesson, setLesson] = useState('');
  const [errors, setErrors] = useState<{ title?: string; body?: string; form?: string }>({});
  const [sending, setSending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    if (!title.trim()) next.title = 'Give the topic a title.';
    else if (length(title) > MAX_TITLE) next.title = `Titles are up to ${MAX_TITLE} characters.`;
    if (!body.trim()) next.body = 'Write the opening post: what should members discuss?';
    else if (length(body) > MAX_POST) next.body = `Posts are up to ${MAX_POST.toLocaleString('en')} characters.`;
    setErrors(next);
    if (Object.keys(next).length) return;
    setSending(true);
    try {
      const topic = await write<ForumTopic>(scope, slug, 'POST', paths.forumTopics(slug),
        { title: title.trim(), body: body.trim(), ...(lesson ? { lesson_id: lesson } : {}) });
      onCreated();
      navigate(`/a/${encodeURIComponent(slug)}/community/${encodeURIComponent(topic.id)}`);
    } catch (e) {
      if (e instanceof StaleResponseError) return;
      const { message, fields } = problemOf(e);
      if (fields.title || fields.body) setErrors({ title: fields.title, body: fields.body });
      else if (e instanceof ApiError && e.status === 429) setErrors({ form: 'You’ve posted a lot in the last minute. Try again shortly.' });
      else setErrors({ form: `Couldn’t open the topic. ${message ?? 'Check your connection and try again.'}` });
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="em-form em-new-topic" onSubmit={submit} noValidate aria-labelledby="new-topic-title">
      <h2 id="new-topic-title" className="em-card-title">New topic</h2>
      <p className="em-muted">Everyone in {academyName} can read it and reply. Members can’t open topics; only admins can.</p>
      <div className="em-field">
        <label htmlFor="topic-title-input">Title</label>
        <input id="topic-title-input" type="text" value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={!!errors.title || undefined} />
        {errors.title && <p className="em-field-error">{errors.title}</p>}
      </div>
      <div className="em-field">
        <label htmlFor="topic-body-input">Opening post</label>
        <textarea id="topic-body-input" rows={5} value={body} onChange={(e) => setBody(e.target.value)} aria-invalid={!!errors.body || undefined}
          aria-describedby="topic-body-hint" />
        <p id="topic-body-hint" className="em-hint">Plain text. Ask a question or set a prompt; it stays at the top of the topic.</p>
        {errors.body && <p className="em-field-error">{errors.body}</p>}
      </div>
      <div className="em-field">
        <label htmlFor="topic-lesson">About a lesson <span className="em-optional">(optional)</span></label>
        <select id="topic-lesson" className="em-select" value={lesson} onChange={(e) => setLesson(e.target.value)}>
          <option value="">No lesson</option>
          {index.status === 'ok' && index.data.lessons.map((l) => <option key={l.lesson_id} value={l.lesson_id}>{l.title}</option>)}
        </select>
      </div>
      {errors.form && <p className="em-field-error" role="alert">{errors.form}</p>}
      <div className="em-form-actions">
        <button type="submit" className="em-button em-button-primary" disabled={sending}>{sending ? 'Opening…' : 'Open topic'}</button>
      </div>
    </form>
  );
}
