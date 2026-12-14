import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  AuthSyncConflictError,
  isValidUsername,
  optionalAuth,
  requireAuth,
  serializeUser,
  syncFirebaseUser,
  validateSafeUrl,
} from './server/auth.ts';
import type { AuthenticatedRequest } from './server/auth.ts';
import type { NextFunction, Request, Response } from 'express';
import { db, initDatabase } from './server/db.ts';
import { aiRouter } from './server/gemini.ts';
import { jikanRouter } from './server/jikan.ts';
import {
  adminEpisodesRouter,
  episodeMediaRouter,
  episodePlaybackRouter,
} from './server/episodes.ts';
import {
  adminWatchRouter,
  CSP_FRAME_SRC_ORIGINS,
  mediaRouter,
  watchRouter,
} from './server/watch.ts';

initDatabase();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// Security headers including explicit Content-Security-Policy frame-src allowlist for authorized embeds & Firebase Auth
const FRAME_SRC_DIRECTIVE = [
  "'self'",
  ...CSP_FRAME_SRC_ORIGINS,
  'https://*.firebaseapp.com',
  'https://apis.google.com',
  'https://accounts.google.com',
].join(' ');

app.use((_req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    `frame-src ${FRAME_SRC_DIRECTIVE}; object-src 'none'; base-uri 'self';`
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Strict allowlisted image fallback proxy for Jikan / MyAnimeList CDN artwork
// Used automatically by AnimePoster only when direct browser CDN image loading fails.
const ALLOWED_IMAGE_PROXY_HOSTS = new Set([
  'cdn.myanimelist.net',
  'myanimelist.net',
  's4.anilist.co',
  'img.youtube.com',
  'i.ytimg.com',
  'img1.ak.crunchyroll.com',
]);

app.get('/api/image-proxy', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!rawUrl || rawUrl.length > 1000) {
    res.status(400).json({ error: 'Invalid image URL.' });
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    res.status(400).json({ error: 'Malformed image URL.' });
    return;
  }

  if (parsed.protocol !== 'https:' || !ALLOWED_IMAGE_PROXY_HOSTS.has(parsed.hostname.toLowerCase())) {
    res.status(403).json({ error: 'Image host is not permitted.' });
    return;
  }

  try {
    const upstream = await fetch(parsed.toString(), {
      headers: {
        Accept: 'image/avif,image/webp,image/jpeg,image/png,*/*;q=0.8',
        'User-Agent': 'ANIMEVERSE/1.0',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });

    if (!upstream.ok) {
      res.status(upstream.status === 404 ? 404 : 502).end();
      return;
    }

    // Verify final redirected URL stays on allowlisted hosts
    const finalUrl = new URL(upstream.url || parsed.toString());
    if (
      finalUrl.protocol !== 'https:' ||
      !ALLOWED_IMAGE_PROXY_HOSTS.has(finalUrl.hostname.toLowerCase())
    ) {
      res.status(403).end();
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.toLowerCase().startsWith('image/')) {
      res.status(415).end();
      return;
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.send(buffer);
  } catch {
    res.status(502).end();
  }
});

// ==================== AUTH ROUTES (FIREBASE AUTHENTICATION) ====================
app.get('/api/auth/check-username', (req, res) => {
  const raw = typeof req.query.username === 'string' ? req.query.username.trim() : '';
  if (!isValidUsername(raw)) {
    res.json({
      available: false,
      error: 'Username must be 3–24 characters using letters, numbers, or underscores.',
    });
    return;
  }

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(raw);
  res.json({
    available: !existing,
    error: existing ? 'That username is already taken.' : undefined,
  });
});

app.get('/api/auth/me', optionalAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user ?? null });
});

app.post('/api/auth/sync', requireAuth, (req: AuthenticatedRequest, res) => {
  const { username, displayName } = (req.body || {}) as Record<string, unknown>;
  try {
    const syncedUser = syncFirebaseUser(req.firebaseUser!, {
      username: typeof username === 'string' ? username : undefined,
      displayName: typeof displayName === 'string' ? displayName : undefined,
    });
    res.json({ user: syncedUser });
  } catch (err) {
    if (err instanceof AuthSyncConflictError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
    if (code === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(409).json({ error: 'That username or email is already in use.' });
      return;
    }
    console.error('Auth sync error:', err);
    res.status(500).json({ error: 'Unable to synchronize user profile.' });
  }
});

// ==================== PROFILE ROUTES ====================
app.put('/api/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const { display_name, bio, avatar_url, favorite_genres, preferences } = req.body as Record<
    string,
    unknown
  >;

  const nextDisplay =
    typeof display_name === 'string' && display_name.trim().length > 0
      ? display_name.trim().slice(0, 48)
      : req.user!.display_name;
  const nextBio = typeof bio === 'string' ? bio.trim().slice(0, 400) : req.user!.bio;
  const nextAvatar =
    typeof avatar_url === 'string' ? validateSafeUrl(avatar_url) : req.user!.avatar_url;

  const nextGenres = Array.isArray(favorite_genres)
    ? favorite_genres
        .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
        .slice(0, 10)
    : req.user!.favorite_genres;

  const nextPrefs =
    preferences && typeof preferences === 'object'
      ? {
          spoilerFreeAI:
            'spoilerFreeAI' in preferences
              ? Boolean((preferences as Record<string, unknown>).spoilerFreeAI)
              : req.user!.preferences.spoilerFreeAI,
          discoverView:
            (preferences as Record<string, unknown>).discoverView === 'list' ? 'list' : 'grid',
        }
      : req.user!.preferences;

  const updateProfileTx = db.transaction(() => {
    db.prepare(
      `UPDATE users
       SET display_name = ?, bio = ?, avatar_url = ?, favorite_genres = ?, preferences = ?
       WHERE id = ?`
    ).run(
      nextDisplay,
      nextBio,
      nextAvatar,
      JSON.stringify(nextGenres),
      JSON.stringify(nextPrefs),
      userId
    );

    // Sync display_name onto user's posts and comments
    db.prepare('UPDATE posts SET author_name = ? WHERE user_id = ?').run(nextDisplay, userId);
    db.prepare('UPDATE comments SET author_name = ? WHERE user_id = ?').run(nextDisplay, userId);
  });

  updateProfileTx();

  const updatedRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<
    string,
    unknown
  >;
  res.json({ user: serializeUser(updatedRow) });
});

app.get('/api/profile/:username', (req, res) => {
  const username = req.params.username.trim();
  const userRow = db
    .prepare(
      'SELECT id, username, display_name, avatar_url, bio, favorite_genres, created_at FROM users WHERE username = ?'
    )
    .get(username) as Record<string, unknown> | undefined;

  const posts = db
    .prepare(
      `SELECT id, author_name, author_username, category, title, content, anime_mal_id, anime_title, rating, likes_count, created_at
       FROM posts WHERE author_username = ? ORDER BY created_at DESC LIMIT 20`
    )
    .all(username);

  if (!userRow) {
    // Allow viewing seeded community authors cleanly even without a user row
    if (posts.length > 0) {
      const firstPost = posts[0] as { author_name: string; author_username: string; created_at: string };
      res.json({
        profile: {
          username: firstPost.author_username,
          display_name: firstPost.author_name,
          avatar_url: '',
          bio: 'Active contributor in the ANIMEVERSE community.',
          favorite_genres: ['Action', 'Fantasy', 'Sci-Fi'],
          created_at: firstPost.created_at,
        },
        stats: { total: 0, watching: 0, completed: 0, favorites: 0, episodes: 0 },
        posts,
      });
      return;
    }
    res.status(404).json({ error: 'User profile not found.' });
    return;
  }

  const statsRow = db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status = 'watching' THEN 1 ELSE 0 END) as watching,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
         SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END) as favorites,
         COALESCE(SUM(episodes_watched), 0) as episodes
       FROM watchlist WHERE user_id = ?`
    )
    .get(userRow.id) as Record<string, number>;

  let favoriteGenres: string[] = [];
  try {
    favoriteGenres = JSON.parse(String(userRow.favorite_genres || '[]'));
  } catch {
    favoriteGenres = [];
  }

  res.json({
    profile: {
      username: userRow.username,
      display_name: userRow.display_name,
      avatar_url: userRow.avatar_url || '',
      bio: userRow.bio || '',
      favorite_genres: favoriteGenres,
      created_at: userRow.created_at,
    },
    stats: {
      total: Number(statsRow?.total || 0),
      watching: Number(statsRow?.watching || 0),
      completed: Number(statsRow?.completed || 0),
      favorites: Number(statsRow?.favorites || 0),
      episodes: Number(statsRow?.episodes || 0),
    },
    posts,
  });
});

// ==================== WATCHLIST (PROTECTED) ====================
const VALID_STATUSES = new Set(['watching', 'completed', 'plan_to_watch', 'on_hold', 'dropped']);

app.get('/api/watchlist', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare('SELECT * FROM watchlist WHERE user_id = ? ORDER BY updated_at DESC')
    .all(req.user!.id) as Array<Record<string, unknown>>;

  const items = rows.map((row) => ({
    ...row,
    is_favorite: Boolean(row.is_favorite),
    genres: (() => {
      try {
        return JSON.parse(String(row.genres || '[]'));
      } catch {
        return [];
      }
    })(),
  }));

  res.json({ items });
});

app.post('/api/watchlist', requireAuth, (req: AuthenticatedRequest, res) => {
  const {
    mal_id,
    title,
    image_url,
    episodes_total,
    episodes_watched,
    status,
    score,
    is_favorite,
    year,
    genres,
  } = req.body as Record<string, unknown>;

  const malId = Number(mal_id);
  if (!Number.isInteger(malId) || malId <= 0) {
    res.status(400).json({ error: 'Valid anime ID is required.' });
    return;
  }

  const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 200) : '';
  if (!cleanTitle) {
    res.status(400).json({ error: 'Anime title is required.' });
    return;
  }

  if (status !== undefined && (typeof status !== 'string' || !VALID_STATUSES.has(status))) {
    res.status(400).json({ error: 'Invalid watchlist status.' });
    return;
  }

  if (
    score !== undefined &&
    (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 10)
  ) {
    res.status(400).json({ error: 'Score must be a number between 0 and 10.' });
    return;
  }

  const existing = db
    .prepare('SELECT * FROM watchlist WHERE user_id = ? AND mal_id = ?')
    .get(req.user!.id, malId) as Record<string, unknown> | undefined;

  const cleanStatus =
    typeof status === 'string' && VALID_STATUSES.has(status)
      ? status
      : existing
        ? String(existing.status)
        : 'plan_to_watch';

  const totalEps =
    typeof episodes_total === 'number' && Number.isFinite(episodes_total) && episodes_total >= 0
      ? Math.min(5000, Math.floor(episodes_total))
      : Number(existing?.episodes_total ?? 0);

  let watchedEps =
    typeof episodes_watched === 'number' && Number.isFinite(episodes_watched) && episodes_watched >= 0
      ? Math.min(5000, Math.floor(episodes_watched))
      : Number(existing?.episodes_watched ?? 0);

  if (cleanStatus === 'completed' && totalEps > 0 && episodes_watched === undefined) {
    watchedEps = totalEps;
  }
  if (totalEps > 0 && watchedEps > totalEps) {
    watchedEps = totalEps;
  }

  const cleanScore =
    typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 10
      ? Math.round(score)
      : Number(existing?.score ?? 0);

  const favFlag =
    typeof is_favorite === 'boolean'
      ? is_favorite
        ? 1
        : 0
      : Number(existing?.is_favorite ?? 0);

  const safeImage =
    typeof image_url === 'string'
      ? validateSafeUrl(image_url)
      : String(existing?.image_url ?? '');

  const cleanYear =
    typeof year === 'number' && Number.isInteger(year) && year > 1900 && year < 2100
      ? year
      : (existing?.year as number | null) ?? null;

  const cleanGenres = Array.isArray(genres)
    ? JSON.stringify(genres.filter((g): g is string => typeof g === 'string').slice(0, 6))
    : String(existing?.genres ?? '[]');

  db.prepare(
    `INSERT INTO watchlist (user_id, mal_id, title, image_url, episodes_total, episodes_watched, status, score, is_favorite, year, genres, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, mal_id) DO UPDATE SET
       title = excluded.title,
       image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE watchlist.image_url END,
       episodes_total = excluded.episodes_total,
       episodes_watched = excluded.episodes_watched,
       status = excluded.status,
       score = excluded.score,
       is_favorite = excluded.is_favorite,
       year = COALESCE(excluded.year, watchlist.year),
       genres = excluded.genres,
       updated_at = datetime('now')`
  ).run(
    req.user!.id,
    malId,
    cleanTitle,
    safeImage,
    totalEps,
    watchedEps,
    cleanStatus,
    cleanScore,
    favFlag,
    cleanYear,
    cleanGenres
  );

  const saved = db
    .prepare('SELECT * FROM watchlist WHERE user_id = ? AND mal_id = ?')
    .get(req.user!.id, malId) as Record<string, unknown>;

  res.json({
    item: {
      ...saved,
      is_favorite: Boolean(saved.is_favorite),
      genres: JSON.parse(String(saved.genres || '[]')),
    },
  });
});

app.delete('/api/watchlist/:malId', requireAuth, (req: AuthenticatedRequest, res) => {
  const malId = Number(req.params.malId);
  if (!Number.isInteger(malId) || malId <= 0) {
    res.status(400).json({ error: 'Invalid anime ID.' });
    return;
  }

  db.prepare('DELETE FROM watchlist WHERE user_id = ? AND mal_id = ?').run(req.user!.id, malId);
  res.json({ ok: true });
});

// ==================== COMMUNITY ROUTES ====================
app.get('/api/community/posts', optionalAuth, (req: AuthenticatedRequest, res) => {
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'all';
  const sort = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'recent';

  const validCats = new Set(['discussion', 'review', 'theory', 'recommendation']);
  const whereClause = validCats.has(category) ? 'WHERE p.category = ?' : '';
  const orderClause =
    sort === 'trending' ? 'ORDER BY p.likes_count DESC, p.created_at DESC' : 'ORDER BY p.created_at DESC';

  const query = `
    SELECT p.*,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) as comments_count
    FROM posts p
    ${whereClause}
    ${orderClause}
    LIMIT 60
  `;

  const rows = (validCats.has(category)
    ? db.prepare(query).all(category)
    : db.prepare(query).all()) as Array<Record<string, unknown>>;

  const likedPostIds = new Set<number>();
  if (req.user) {
    const likes = db
      .prepare('SELECT post_id FROM post_likes WHERE user_id = ?')
      .all(req.user.id) as Array<{ post_id: number }>;
    for (const l of likes) likedPostIds.add(l.post_id);
  }

  const allComments = db
    .prepare('SELECT * FROM comments ORDER BY created_at ASC')
    .all() as Array<Record<string, unknown>>;
  const commentsByPost = new Map<number, Array<Record<string, unknown>>>();
  for (const c of allComments) {
    const pid = Number(c.post_id);
    if (!commentsByPost.has(pid)) commentsByPost.set(pid, []);
    commentsByPost.get(pid)!.push(c);
  }

  const posts = rows.map((p) => ({
    ...p,
    liked_by_me: likedPostIds.has(Number(p.id)),
    comments: commentsByPost.get(Number(p.id)) ?? [],
  }));

  res.json({ posts });
});

app.post('/api/community/posts', requireAuth, (req: AuthenticatedRequest, res) => {
  const { category, title, content, anime_mal_id, anime_title, rating } = req.body as Record<
    string,
    unknown
  >;

  const validCats = new Set(['discussion', 'review', 'theory', 'recommendation']);
  const cleanCategory =
    typeof category === 'string' && validCats.has(category) ? category : 'discussion';
  const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 140) : '';
  const cleanContent = typeof content === 'string' ? content.trim().slice(0, 3000) : '';
  const cleanAnimeTitle =
    typeof anime_title === 'string' ? anime_title.trim().slice(0, 140) : '';
  const cleanAnimeId =
    typeof anime_mal_id === 'number' && Number.isInteger(anime_mal_id) && anime_mal_id > 0
      ? anime_mal_id
      : null;
  const cleanRating =
    cleanCategory === 'review' &&
    typeof rating === 'number' &&
    Number.isFinite(rating) &&
    rating >= 1 &&
    rating <= 10
      ? Math.round(rating)
      : null;

  if (cleanTitle.length < 4) {
    res.status(400).json({ error: 'Post title must be at least 4 characters.' });
    return;
  }
  if (cleanContent.length < 10) {
    res.status(400).json({ error: 'Post content must be at least 10 characters.' });
    return;
  }

  const result = db
    .prepare(
      `INSERT INTO posts (user_id, author_name, author_username, category, title, content, anime_mal_id, anime_title, rating)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user!.id,
      req.user!.display_name,
      req.user!.username,
      cleanCategory,
      cleanTitle,
      cleanContent,
      cleanAnimeId,
      cleanAnimeTitle,
      cleanRating
    );

  const created = db
    .prepare('SELECT * FROM posts WHERE id = ?')
    .get(result.lastInsertRowid) as Record<string, unknown>;

  res.status(201).json({
    post: {
      ...created,
      comments_count: 0,
      liked_by_me: false,
      comments: [],
    },
  });
});

app.delete('/api/community/posts/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) {
    res.status(400).json({ error: 'Invalid post ID.' });
    return;
  }

  const post = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(postId) as
    | { user_id: number | null }
    | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  if (post.user_id !== req.user!.id && req.user!.role !== 'moderator') {
    res.status(403).json({ error: 'You can only delete your own posts.' });
    return;
  }

  db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
  res.json({ ok: true });
});

app.post('/api/community/posts/:id/like', requireAuth, (req: AuthenticatedRequest, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) {
    res.status(400).json({ error: 'Invalid post ID.' });
    return;
  }

  const post = db.prepare('SELECT id, likes_count FROM posts WHERE id = ?').get(postId) as
    | { id: number; likes_count: number }
    | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }

  const toggleLikeTx = db.transaction(() => {
    const existing = db
      .prepare('SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?')
      .get(postId, req.user!.id);

    let liked = false;
    if (existing) {
      db.prepare('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?').run(
        postId,
        req.user!.id
      );
      db.prepare('UPDATE posts SET likes_count = MAX(0, likes_count - 1) WHERE id = ?').run(postId);
      liked = false;
    } else {
      db.prepare('INSERT INTO post_likes (post_id, user_id) VALUES (?, ?)').run(postId, req.user!.id);
      db.prepare('UPDATE posts SET likes_count = likes_count + 1 WHERE id = ?').run(postId);
      liked = true;
    }

    const updated = db.prepare('SELECT likes_count FROM posts WHERE id = ?').get(postId) as {
      likes_count: number;
    };
    return { liked, likes_count: updated.likes_count };
  });

  const result = toggleLikeTx();
  res.json(result);
});

app.post('/api/community/posts/:id/comments', requireAuth, (req: AuthenticatedRequest, res) => {
  const postId = Number(req.params.id);
  const { content } = req.body as Record<string, unknown>;
  const cleanContent = typeof content === 'string' ? content.trim().slice(0, 1200) : '';

  if (!Number.isInteger(postId) || postId <= 0) {
    res.status(400).json({ error: 'Invalid post ID.' });
    return;
  }
  if (cleanContent.length < 2) {
    res.status(400).json({ error: 'Comment cannot be empty.' });
    return;
  }

  const post = db.prepare('SELECT id FROM posts WHERE id = ?').get(postId);
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }

  const result = db
    .prepare(
      `INSERT INTO comments (post_id, user_id, author_name, author_username, content)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(postId, req.user!.id, req.user!.display_name, req.user!.username, cleanContent);

  const comment = db.prepare('SELECT * FROM comments WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ comment });
});

// Polls
app.get('/api/community/polls', optionalAuth, (req: AuthenticatedRequest, res) => {
  const polls = db.prepare('SELECT * FROM polls ORDER BY created_at DESC LIMIT 20').all() as Array<
    Record<string, unknown>
  >;
  const options = db
    .prepare('SELECT * FROM poll_options ORDER BY id ASC')
    .all() as Array<Record<string, unknown>>;

  const userVotes = new Map<number, number>();
  if (req.user) {
    const votes = db
      .prepare('SELECT poll_id, option_id FROM poll_votes WHERE user_id = ?')
      .all(req.user.id) as Array<{ poll_id: number; option_id: number }>;
    for (const v of votes) userVotes.set(v.poll_id, v.option_id);
  }

  const optionsByPoll = new Map<number, Array<Record<string, unknown>>>();
  for (const opt of options) {
    const pid = Number(opt.poll_id);
    if (!optionsByPoll.has(pid)) optionsByPoll.set(pid, []);
    optionsByPoll.get(pid)!.push(opt);
  }

  res.json({
    polls: polls.map((poll) => {
      const opts = optionsByPoll.get(Number(poll.id)) ?? [];
      const totalVotes = opts.reduce((acc, o) => acc + Number(o.votes_count || 0), 0);
      return {
        ...poll,
        options: opts,
        total_votes: totalVotes,
        user_vote_option_id: userVotes.get(Number(poll.id)) ?? null,
      };
    }),
  });
});

app.post('/api/community/polls', requireAuth, (req: AuthenticatedRequest, res) => {
  const { question, description, options } = req.body as Record<string, unknown>;
  const cleanQuestion = typeof question === 'string' ? question.trim().slice(0, 160) : '';
  const cleanDescription =
    typeof description === 'string' ? description.trim().slice(0, 260) : '';
  const cleanOptions = Array.isArray(options)
    ? options
        .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
        .map((o) => o.trim().slice(0, 80))
        .slice(0, 6)
    : [];

  if (cleanQuestion.length < 6) {
    res.status(400).json({ error: 'Poll question must be at least 6 characters.' });
    return;
  }
  if (cleanOptions.length < 2) {
    res.status(400).json({ error: 'Please include at least 2 poll options.' });
    return;
  }

  const createPollTx = db.transaction(() => {
    const pollResult = db
      .prepare(
        'INSERT INTO polls (question, description, created_by_name, created_by_id) VALUES (?, ?, ?, ?)'
      )
      .run(cleanQuestion, cleanDescription, req.user!.display_name, req.user!.id);

    const pollId = Number(pollResult.lastInsertRowid);
    const insertOpt = db.prepare('INSERT INTO poll_options (poll_id, label) VALUES (?, ?)');
    for (const label of cleanOptions) {
      insertOpt.run(pollId, label);
    }
    return pollId;
  });

  const pollId = createPollTx();
  const poll = db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId) as Record<string, unknown>;
  const createdOptions = db.prepare('SELECT * FROM poll_options WHERE poll_id = ?').all(pollId);
  res.status(201).json({
    poll: { ...poll, options: createdOptions, total_votes: 0, user_vote_option_id: null },
  });
});

app.post('/api/community/polls/:id/vote', requireAuth, (req: AuthenticatedRequest, res) => {
  const pollId = Number(req.params.id);
  const optionId = Number((req.body as Record<string, unknown>)?.optionId);

  if (!Number.isInteger(pollId) || pollId <= 0 || !Number.isInteger(optionId) || optionId <= 0) {
    res.status(400).json({ error: 'Invalid poll or option ID.' });
    return;
  }

  const validOpt = db
    .prepare('SELECT id FROM poll_options WHERE id = ? AND poll_id = ?')
    .get(optionId, pollId);
  if (!validOpt) {
    res.status(404).json({ error: 'Poll option not found.' });
    return;
  }

  const voteTx = db.transaction(() => {
    const existing = db
      .prepare('SELECT option_id FROM poll_votes WHERE poll_id = ? AND user_id = ?')
      .get(pollId, req.user!.id) as { option_id: number } | undefined;

    if (existing) {
      if (existing.option_id !== optionId) {
        db.prepare('UPDATE poll_options SET votes_count = MAX(0, votes_count - 1) WHERE id = ?').run(
          existing.option_id
        );
        db.prepare('UPDATE poll_options SET votes_count = votes_count + 1 WHERE id = ?').run(
          optionId
        );
        db.prepare('UPDATE poll_votes SET option_id = ? WHERE poll_id = ? AND user_id = ?').run(
          optionId,
          pollId,
          req.user!.id
        );
      }
    } else {
      db.prepare('INSERT INTO poll_votes (poll_id, user_id, option_id) VALUES (?, ?, ?)').run(
        pollId,
        req.user!.id,
        optionId
      );
      db.prepare('UPDATE poll_options SET votes_count = votes_count + 1 WHERE id = ?').run(optionId);
    }

    const updatedOptions = db
      .prepare('SELECT * FROM poll_options WHERE poll_id = ? ORDER BY id ASC')
      .all(pollId) as Array<{ votes_count: number }>;
    const totalVotes = updatedOptions.reduce((sum, o) => sum + Number(o.votes_count || 0), 0);
    return { options: updatedOptions, total_votes: totalVotes, user_vote_option_id: optionId };
  });

  res.json(voteTx());
});

// Moderation / Report
app.post('/api/community/reports', requireAuth, (req: AuthenticatedRequest, res) => {
  const { target_type, target_id, reason, details } = req.body as Record<string, unknown>;
  if (target_type !== 'post' && target_type !== 'comment') {
    res.status(400).json({ error: 'Report target type must be post or comment.' });
    return;
  }
  const cleanType = target_type;
  const cleanTargetId = Number(target_id);
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 100) : '';
  const cleanDetails = typeof details === 'string' ? details.trim().slice(0, 500) : '';

  if (!Number.isInteger(cleanTargetId) || cleanTargetId <= 0) {
    res.status(400).json({ error: 'Invalid report target.' });
    return;
  }
  if (cleanReason.length < 3) {
    res.status(400).json({ error: 'Please select a reason for reporting.' });
    return;
  }

  const targetExists =
    cleanType === 'post'
      ? db.prepare('SELECT id FROM posts WHERE id = ?').get(cleanTargetId)
      : db.prepare('SELECT id FROM comments WHERE id = ?').get(cleanTargetId);

  if (!targetExists) {
    res.status(404).json({ error: 'The reported content could not be found.' });
    return;
  }

  const duplicate = db
    .prepare(
      `SELECT id FROM reports
       WHERE target_type = ? AND target_id = ? AND reporter_id = ? AND status = 'open'`
    )
    .get(cleanType, cleanTargetId, req.user!.id);

  if (duplicate) {
    res.status(409).json({
      error: 'You have already reported this item. Our moderation team is reviewing it.',
    });
    return;
  }

  db.prepare(
    `INSERT INTO reports (target_type, target_id, reporter_id, reason, details)
     VALUES (?, ?, ?, ?, ?)`
  ).run(cleanType, cleanTargetId, req.user!.id, cleanReason, cleanDetails);

  res.status(201).json({
    ok: true,
    message: 'Report submitted to ANIMEVERSE moderation queue. Thank you for keeping the community safe.',
  });
});

// ==================== JIKAN, WATCH, ADMIN STREAMING & GEMINI ROUTERS ====================
app.use('/api/jikan', jikanRouter);
app.use('/api/watch/episodes', episodePlaybackRouter);
app.use('/api/watch', watchRouter);
app.use('/api/media/episodes', episodeMediaRouter);
app.use('/api/media', mediaRouter);
app.use('/api/admin/episodes', adminEpisodesRouter);
app.use('/api/admin/streaming-sources', adminWatchRouter);
app.use('/api/ai', aiRouter);

// API 404 JSON catch-all so unknown /api/* paths never return SPA HTML
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Express JSON error handler (e.g., malformed JSON request body)
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }
  if (req.path.startsWith('/api')) {
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: 'An unexpected server error occurred.' });
    return;
  }
  next(err);
});

// ==================== STATIC / VITE SERVING ====================
async function startServer(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`ANIMEVERSE server running on http://0.0.0.0:${port}`);
  });
}

// On Vercel serverless (VERCEL=1), Vercel invokes the exported Express app via /api/index.ts
// instead of binding a persistent TCP port.
if (process.env.VERCEL !== '1') {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

export { app };
export default app;
