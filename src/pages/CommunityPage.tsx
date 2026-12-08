import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Flag,
  Heart,
  MessageSquare,
  Plus,
  Send,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { ErrorBanner } from '../components/Skeletons';
import { useAuth } from '../context/AuthContext';
import { formatRelativeTime } from '../lib/assets';
import { api } from '../services/api';
import type { CommunityPoll, CommunityPost } from '../types/anime';

type CommunityFilter = 'all' | 'trending' | 'review' | 'discussion' | 'theory' | 'polls';

export function CommunityPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<CommunityFilter>('all');
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [polls, setPolls] = useState<CommunityPoll[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const [expandedComments, setExpandedComments] = useState<Record<number, boolean>>({});
  const [commentInputs, setCommentInputs] = useState<Record<number, string>>({});

  // Create Post Modal
  const [showPostModal, setShowPostModal] = useState(false);
  const [postCategory, setPostCategory] = useState<'discussion' | 'review' | 'theory' | 'recommendation'>('discussion');
  const [postTitle, setPostTitle] = useState('');
  const [postContent, setPostContent] = useState('');
  const [postAnimeTitle, setPostAnimeTitle] = useState('');
  const [postRating, setPostRating] = useState(9);
  const [postError, setPostError] = useState<string | null>(null);
  const [submittingPost, setSubmittingPost] = useState(false);

  // Create Poll Modal
  const [showPollModal, setShowPollModal] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollDesc, setPollDesc] = useState('');
  const [pollOptions, setPollOptions] = useState(['', '', '']);
  const [pollError, setPollError] = useState<string | null>(null);
  const [submittingPoll, setSubmittingPoll] = useState(false);

  // Report Modal
  const [reportTarget, setReportTarget] = useState<{ type: 'post' | 'comment'; id: number } | null>(null);
  const [reportReason, setReportReason] = useState('Unmarked Spoilers');
  const [reportDetails, setReportDetails] = useState('');
  const [reportError, setReportError] = useState<string | null>(null);
  const [submittingReport, setSubmittingReport] = useState(false);
  const [reportNotice, setReportNotice] = useState<string | null>(null);

  const loadData = useCallback(() => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    const categoryParam = ['review', 'discussion', 'theory'].includes(tab) ? tab : 'all';
    const sortParam = tab === 'trending' ? 'trending' : 'recent';

    Promise.all([api.getPosts(categoryParam, sortParam), api.getPolls()])
      .then(([postsRes, pollsRes]) => {
        if (seq !== loadSeqRef.current) return;
        setPosts(Array.isArray(postsRes.posts) ? postsRes.posts : []);
        setPolls(Array.isArray(pollsRes.polls) ? pollsRes.polls : []);
      })
      .catch((err) => {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Unable to load community feed.');
      })
      .finally(() => {
        if (seq === loadSeqRef.current) setLoading(false);
      });
  }, [tab]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const requireSignedIn = (): boolean => {
    if (!user) {
      navigate('/login?next=%2Fcommunity');
      return false;
    }
    return true;
  };

  const handleCreatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireSignedIn()) return;
    setPostError(null);
    setSubmittingPost(true);
    try {
      const res = await api.createPost({
        category: postCategory,
        title: postTitle,
        content: postContent,
        anime_title: postAnimeTitle,
        rating: postCategory === 'review' ? postRating : undefined,
      });
      setShowPostModal(false);
      setPostTitle('');
      setPostContent('');
      setPostAnimeTitle('');
      const tabMatches = tab === 'all' || tab === 'trending' || tab === postCategory;
      if (!tabMatches) {
        setTab('all');
      } else {
        setPosts((prev) => [res.post, ...prev]);
      }
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Could not publish post.');
    } finally {
      setSubmittingPost(false);
    }
  };

  const handleLike = async (postId: number) => {
    if (!requireSignedIn()) return;
    setActionError(null);
    try {
      const res = await api.toggleLikePost(postId);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? { ...p, liked_by_me: res.liked, likes_count: res.likes_count }
            : p
        )
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update like right now.');
    }
  };

  const handleDeletePost = async (postId: number) => {
    setActionError(null);
    try {
      await api.deletePost(postId);
      setPosts((prev) => prev.filter((p) => p.id !== postId));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete post.');
    }
  };

  const handleAddComment = async (e: React.FormEvent, postId: number) => {
    e.preventDefault();
    if (!requireSignedIn()) return;
    const text = (commentInputs[postId] || '').trim();
    if (!text) return;
    setActionError(null);
    try {
      const res = await api.addComment(postId, text);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? {
                ...p,
                comments: [...(p.comments || []), res.comment],
                comments_count: (p.comments_count || 0) + 1,
              }
            : p
        )
      );
      setCommentInputs((prev) => ({ ...prev, [postId]: '' }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to post comment.');
    }
  };

  const handleVote = async (pollId: number, optionId: number) => {
    if (!requireSignedIn()) return;
    setActionError(null);
    try {
      const res = await api.votePoll(pollId, optionId);
      setPolls((prev) =>
        prev.map((poll) =>
          poll.id === pollId
            ? {
                ...poll,
                options: res.options,
                total_votes: res.total_votes,
                user_vote_option_id: res.user_vote_option_id,
              }
            : poll
        )
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to record vote.');
    }
  };

  const handleCreatePoll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireSignedIn()) return;
    setPollError(null);
    const cleaned = pollOptions.map((o) => o.trim()).filter(Boolean);
    if (cleaned.length < 2) {
      setPollError('Enter at least two character or anime choices.');
      return;
    }
    setSubmittingPoll(true);
    try {
      const res = await api.createPoll({
        question: pollQuestion,
        description: pollDesc,
        options: cleaned,
      });
      setPolls((prev) => [res.poll, ...prev]);
      setShowPollModal(false);
      setPollQuestion('');
      setPollDesc('');
      setPollOptions(['', '', '']);
    } catch (err) {
      setPollError(err instanceof Error ? err.message : 'Unable to create poll.');
    } finally {
      setSubmittingPoll(false);
    }
  };

  const handleReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportTarget || !requireSignedIn()) return;
    setReportError(null);
    setSubmittingReport(true);
    try {
      const res = await api.submitReport({
        target_type: reportTarget.type,
        target_id: reportTarget.id,
        reason: reportReason,
        details: reportDetails,
      });
      setReportTarget(null);
      setReportDetails('');
      setReportNotice(res.message);
      setTimeout(() => setReportNotice(null), 4500);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setSubmittingReport(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10">
      <div className="flex flex-col justify-between gap-4 border-b border-[#252525] pb-8 md:flex-row md:items-end">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
            Fan Hub
          </p>
          <h1 className="mt-2 font-display text-3xl font-bold text-white sm:text-4xl">
            ANIMEVERSE Community
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-[#A1A1AA]">
            Share episode reviews, debate lore theories, vote in live character polls, and connect
            with fellow fans.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => {
              if (requireSignedIn()) setShowPollModal(true);
            }}
            className="inline-flex h-11 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-4 text-sm font-medium text-white hover:border-[#404040] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BarChart3 className="h-4 w-4" />
            <span>New Poll</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (requireSignedIn()) setShowPostModal(true);
            }}
            className="inline-flex h-11 items-center gap-2 rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>Create Post</span>
          </button>
        </div>
      </div>

      {reportNotice && (
        <div className="mt-6 rounded-md border border-[#252525] bg-[#141414] px-4 py-3 text-sm text-white">
          {reportNotice}
        </div>
      )}

      {actionError && (
        <div className="mt-6 flex items-center justify-between gap-4 rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-4 py-3 text-sm text-[#FCA5A5]">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-xs font-medium text-white hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="mt-6 flex items-center gap-1.5 overflow-x-auto pb-1 hide-scrollbar">
        {[
          { id: 'all', label: 'All Feed' },
          { id: 'trending', label: 'Trending' },
          { id: 'review', label: 'Anime Reviews' },
          { id: 'discussion', label: 'Discussions' },
          { id: 'theory', label: 'Theories' },
          { id: 'polls', label: 'Character Polls' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id as CommunityFilter)}
            className={`h-10 rounded-md px-4 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === item.id
                ? 'bg-[#E50914] text-white'
                : 'border border-[#252525] bg-[#111111] text-[#A1A1AA] hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-8">
          <ErrorBanner message={error} onRetry={loadData} />
        </div>
      )}

      {/* Two-Column Editorial Layout: Feed Left, Live Character Polls Right */}
      <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Main Posts Column */}
        {tab !== 'polls' && (
          <div className="space-y-6 lg:col-span-8">
            {loading ? (
              [1, 2, 3].map((n) => (
                <div key={n} className="h-48 animate-pulse rounded-lg bg-[#111111]" />
              ))
            ) : posts.length === 0 ? (
              <div className="rounded-lg border border-[#252525] bg-[#111111] p-12 text-center">
                <p className="font-display text-lg font-semibold text-white">No posts yet</p>
                <p className="mt-1 text-sm text-[#A1A1AA]">
                  Be the first to start a discussion in this category.
                </p>
              </div>
            ) : (
              posts.map((post) => {
                const showComments = Boolean(expandedComments[post.id]);
                const isOwner = user && post.user_id === user.id;

                return (
                  <article
                    key={post.id}
                    className="rounded-lg border border-[#252525] bg-[#111111] p-6"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A1A1AA]">
                        <Link
                          to={`/profile/${encodeURIComponent(post.author_username)}`}
                          className="font-semibold text-white hover:text-[#E50914] transition-colors"
                        >
                          {post.author_name}
                        </Link>
                        <span>@{post.author_username}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize text-[#D4D4D8]">{post.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatRelativeTime(post.created_at)}</span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {typeof post.rating === 'number' && (
                          <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-white tabular-nums mr-2">
                            <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
                            {post.rating}/10
                          </span>
                        )}
                        {isOwner && (
                          <button
                            type="button"
                            aria-label="Delete post"
                            onClick={() => handleDeletePost(post.id)}
                            className="flex h-8 w-8 items-center justify-center rounded text-[#71717A] hover:text-[#E50914] cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Report post"
                          onClick={() => {
                            if (requireSignedIn()) {
                              setReportError(null);
                              setReportTarget({ type: 'post', id: post.id });
                            }
                          }}
                          className="flex h-8 w-8 items-center justify-center rounded text-[#71717A] hover:text-white cursor-pointer"
                        >
                          <Flag className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <h2 className="mt-3 font-display text-xl font-bold text-white">
                      {post.title}
                    </h2>

                    {post.anime_title && (
                      <p className="mt-1 font-mono text-xs text-[#E50914]">
                        {post.anime_mal_id ? (
                          <Link to={`/anime/${post.anime_mal_id}`} className="hover:underline">
                            Series: {post.anime_title}
                          </Link>
                        ) : (
                          `Series: ${post.anime_title}`
                        )}
                      </p>
                    )}

                    <p className="mt-3 text-sm leading-relaxed text-[#D4D4D8] whitespace-pre-line">
                      {post.content}
                    </p>

                    <div className="mt-5 flex items-center gap-5 border-t border-[#1f1f1f] pt-4 text-xs">
                      <button
                        type="button"
                        onClick={() => handleLike(post.id)}
                        className={`inline-flex items-center gap-1.5 font-medium transition-colors cursor-pointer ${
                          post.liked_by_me ? 'text-[#E50914]' : 'text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        <Heart
                          className={`h-4 w-4 ${post.liked_by_me ? 'fill-[#E50914]' : ''}`}
                        />
                        <span className="font-mono tabular-nums">{post.likes_count || 0}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedComments((prev) => ({ ...prev, [post.id]: !prev[post.id] }))
                        }
                        className="inline-flex items-center gap-1.5 font-medium text-[#A1A1AA] hover:text-white transition-colors cursor-pointer"
                      >
                        <MessageSquare className="h-4 w-4" />
                        <span className="font-mono tabular-nums">
                          {(post.comments || []).length} Comments
                        </span>
                      </button>
                    </div>

                    {/* Comments Section */}
                    {showComments && (
                      <div className="mt-4 space-y-3 border-t border-[#1f1f1f] pt-4">
                        {(post.comments || []).map((comment) => (
                          <div key={comment.id} className="rounded-md bg-[#0b0b0b] px-4 py-3">
                            <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
                              <div>
                                <Link
                                  to={`/profile/${encodeURIComponent(comment.author_username)}`}
                                  className="font-semibold text-white hover:text-[#E50914]"
                                >
                                  {comment.author_name}
                                </Link>
                                <span className="ml-2">{formatRelativeTime(comment.created_at)}</span>
                              </div>
                              <button
                                type="button"
                                aria-label="Report comment"
                                onClick={() => {
                                  if (requireSignedIn()) {
                                    setReportError(null);
                                    setReportTarget({ type: 'comment', id: comment.id });
                                  }
                                }}
                                className="text-[#52525B] hover:text-white cursor-pointer"
                              >
                                <Flag className="h-3 w-3" />
                              </button>
                            </div>
                            <p className="mt-1.5 text-sm text-[#D4D4D8]">{comment.content}</p>
                          </div>
                        ))}

                        <form
                          onSubmit={(e) => handleAddComment(e, post.id)}
                          className="flex gap-2 pt-1"
                        >
                          <input
                            type="text"
                            value={commentInputs[post.id] || ''}
                            onChange={(e) =>
                              setCommentInputs((prev) => ({ ...prev, [post.id]: e.target.value }))
                            }
                            placeholder={
                              user
                                ? 'Write a thoughtful comment...'
                                : 'Sign in to join the conversation...'
                            }
                            className="h-10 flex-1 rounded-md border border-[#252525] bg-[#080808] px-3.5 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#E50914] px-4 text-xs font-medium text-white hover:bg-[#B20710] cursor-pointer"
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>Reply</span>
                          </button>
                        </form>
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>
        )}

        {/* Character Polls Column */}
        <aside className={tab === 'polls' ? 'lg:col-span-12' : 'lg:col-span-4'}>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-white">Character Polls</h2>
            <span className="font-mono text-xs text-[#A1A1AA] tabular-nums">
              {polls.length} active
            </span>
          </div>

          <div
            className={
              tab === 'polls'
                ? 'grid grid-cols-1 gap-6 md:grid-cols-2'
                : 'space-y-6'
            }
          >
            {polls.map((poll) => (
              <div
                key={poll.id}
                className="rounded-lg border border-[#252525] bg-[#111111] p-5"
              >
                <h3 className="font-display text-base font-bold text-white">{poll.question}</h3>
                {poll.description && (
                  <p className="mt-1 text-xs leading-relaxed text-[#A1A1AA]">{poll.description}</p>
                )}

                <div className="mt-4 space-y-2.5">
                  {(poll.options || []).map((opt) => {
                    const pct =
                      poll.total_votes > 0
                        ? Math.round((opt.votes_count / poll.total_votes) * 100)
                        : 0;
                    const selected = poll.user_vote_option_id === opt.id;

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleVote(poll.id, opt.id)}
                        className={`relative w-full overflow-hidden rounded-md border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                          selected
                            ? 'border-[#E50914] bg-[#181010]'
                            : 'border-[#252525] bg-[#0b0b0b] hover:border-[#3d3d3d]'
                        }`}
                      >
                        <div
                          className={`pointer-events-none absolute inset-y-0 left-0 transition-all duration-300 ${
                            selected ? 'bg-[#E50914]/25' : 'bg-white/5'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                        <div className="relative flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-white">{opt.label}</span>
                          <span className="font-mono text-[#D4D4D8] tabular-nums shrink-0">
                            {pct}%
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <p className="mt-4 font-mono text-[11px] text-[#71717A] tabular-nums">
                  {poll.total_votes.toLocaleString()} votes · By {poll.created_by_name}
                </p>
              </div>
            ))}
          </div>
        </aside>
      </div>

      {/* Create Post Modal */}
      {showPostModal && (
        <div
          onClick={() => setShowPostModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-lg border border-[#252525] bg-[#111111] p-6"
          >
            <div className="flex items-center justify-between border-b border-[#252525] pb-4">
              <h2 className="font-display text-lg font-bold text-white">Create Community Post</h2>
              <button
                type="button"
                onClick={() => setShowPostModal(false)}
                aria-label="Close modal"
                className="text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreatePost} className="mt-5 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">Category</label>
                  <select
                    value={postCategory}
                    onChange={(e) =>
                      setPostCategory(
                        e.target.value as 'discussion' | 'review' | 'theory' | 'recommendation'
                      )
                    }
                    className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white focus:border-[#E50914] focus:outline-none"
                  >
                    <option value="discussion">Discussion</option>
                    <option value="review">Anime Review</option>
                    <option value="theory">Fan Theory</option>
                    <option value="recommendation">Recommendation</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Related Anime (optional)
                  </label>
                  <input
                    type="text"
                    value={postAnimeTitle}
                    onChange={(e) => setPostAnimeTitle(e.target.value)}
                    placeholder="e.g., Vinland Saga"
                    className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                  />
                </div>
              </div>

              {postCategory === 'review' && (
                <div>
                  <label className="block text-xs font-medium text-[#A1A1AA]">
                    Review Score ({postRating}/10)
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    value={postRating}
                    onChange={(e) => setPostRating(Number(e.target.value))}
                    className="mt-2 w-full accent-[#E50914]"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Title</label>
                <input
                  type="text"
                  required
                  minLength={4}
                  value={postTitle}
                  onChange={(e) => setPostTitle(e.target.value)}
                  placeholder="Headline for your review or discussion..."
                  className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Content</label>
                <textarea
                  required
                  minLength={10}
                  rows={5}
                  value={postContent}
                  onChange={(e) => setPostContent(e.target.value)}
                  placeholder="Share your thoughts, review breakdown, or discussion prompt..."
                  className="mt-1.5 w-full rounded-md border border-[#252525] bg-[#080808] p-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>

              {postError && <p className="text-xs text-[#E50914]">{postError}</p>}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPostModal(false)}
                  className="h-10 rounded-md border border-[#252525] px-4 text-sm text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingPost}
                  className="h-10 rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] disabled:opacity-50 cursor-pointer"
                >
                  {submittingPost ? 'Publishing...' : 'Publish Post'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Poll Modal */}
      {showPollModal && (
        <div
          onClick={() => setShowPollModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-lg border border-[#252525] bg-[#111111] p-6"
          >
            <div className="flex items-center justify-between border-b border-[#252525] pb-4">
              <h2 className="font-display text-lg font-bold text-white">Create Character Poll</h2>
              <button
                type="button"
                onClick={() => setShowPollModal(false)}
                aria-label="Close modal"
                className="text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreatePoll} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Poll Question</label>
                <input
                  type="text"
                  required
                  minLength={6}
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value)}
                  placeholder="e.g., Best swordsman in anime history?"
                  className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">
                  Context (optional)
                </label>
                <input
                  type="text"
                  value={pollDesc}
                  onChange={(e) => setPollDesc(e.target.value)}
                  placeholder="Short note for voters..."
                  className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-[#A1A1AA]">Options</label>
                {pollOptions.map((opt, idx) => (
                  <input
                    key={idx}
                    type="text"
                    value={opt}
                    onChange={(e) =>
                      setPollOptions((prev) =>
                        prev.map((v, i) => (i === idx ? e.target.value : v))
                      )
                    }
                    placeholder={`Option ${idx + 1}`}
                    className="h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                  />
                ))}
                {pollOptions.length < 6 && (
                  <button
                    type="button"
                    onClick={() => setPollOptions((prev) => [...prev, ''])}
                    className="text-xs font-medium text-[#E50914] hover:underline cursor-pointer"
                  >
                    + Add another option
                  </button>
                )}
              </div>

              {pollError && <p className="text-xs text-[#E50914]">{pollError}</p>}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPollModal(false)}
                  className="h-10 rounded-md border border-[#252525] px-4 text-sm text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingPoll}
                  className="h-10 rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] disabled:opacity-50 cursor-pointer"
                >
                  {submittingPoll ? 'Creating...' : 'Launch Poll'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Report / Moderation Modal */}
      {reportTarget && (
        <div
          onClick={() => {
            setReportTarget(null);
            setReportError(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-lg border border-[#252525] bg-[#111111] p-6"
          >
            <div className="flex items-center justify-between border-b border-[#252525] pb-4">
              <h2 className="font-display text-lg font-bold text-white">Report to Moderation</h2>
              <button
                type="button"
                onClick={() => {
                  setReportTarget(null);
                  setReportError(null);
                }}
                aria-label="Close modal"
                className="text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleReportSubmit} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">Reason</label>
                <select
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-md border border-[#252525] bg-[#080808] px-3 text-sm text-white focus:border-[#E50914] focus:outline-none"
                >
                  <option value="Unmarked Spoilers">Unmarked Major Spoilers</option>
                  <option value="Harassment or Disrespect">Harassment or Disrespect</option>
                  <option value="Spam or Self-Promotion">Spam or Self-Promotion</option>
                  <option value="Copyright / Piracy Links">Copyright / Unauthorized Links</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#A1A1AA]">
                  Additional Context (optional)
                </label>
                <textarea
                  rows={3}
                  value={reportDetails}
                  onChange={(e) => setReportDetails(e.target.value)}
                  placeholder="Help moderators review this quickly..."
                  className="mt-1.5 w-full rounded-md border border-[#252525] bg-[#080808] p-3 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none"
                />
              </div>
              {reportError && <p className="text-xs text-[#E50914]">{reportError}</p>}
              <div className="flex justify-end gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setReportTarget(null);
                    setReportError(null);
                  }}
                  className="h-10 rounded-md border border-[#252525] px-4 text-sm text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReport}
                  className="h-10 rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] disabled:opacity-50 cursor-pointer"
                >
                  {submittingReport ? 'Submitting...' : 'Submit Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
