import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface PreparedStatementLike {
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
  run: (...params: unknown[]) => RunResult;
}

export interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  pragma: (statement: string) => void;
  prepare: (sql: string) => PreparedStatementLike;
  transaction: <T extends (...args: never[]) => unknown>(fn: T) => T;
}

const isVercel = process.env.VERCEL === '1';

function resolveDatabasePath(): string {
  const dataDir = isVercel
    ? path.join('/tmp', 'animeverse-data')
    : path.resolve(process.cwd(), 'data');

  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    return path.join(dataDir, 'animeverse.db');
  } catch {
    return ':memory:';
  }
}

function normalizeSqlParam(value: unknown): string | number | bigint | Uint8Array | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  return String(value);
}

function toPlainObject(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array)) {
    return { ...(value as Record<string, unknown>) };
  }
  return value;
}

function normalizeSqliteError(err: unknown): never {
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown; errcode?: unknown; message?: unknown };
    const msg = typeof e.message === 'string' ? e.message : '';
    if (
      (e.errcode === 2067 || msg.includes('UNIQUE constraint failed')) &&
      e.code !== 'SQLITE_CONSTRAINT_UNIQUE'
    ) {
      e.code = 'SQLITE_CONSTRAINT_UNIQUE';
    }
  }
  throw err;
}

function createNodeSqliteAdapter(dbPath: string): SqliteDatabaseLike {
  const nodeRequire = createRequire(import.meta.url);
  const { DatabaseSync } = nodeRequire('node:sqlite') as {
    DatabaseSync: new (location: string) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => {
        get: (...params: unknown[]) => unknown;
        all: (...params: unknown[]) => unknown[];
        run: (...params: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
      };
    };
  };

  let raw: InstanceType<typeof DatabaseSync>;
  try {
    raw = new DatabaseSync(dbPath);
  } catch {
    raw = new DatabaseSync(':memory:');
  }

  let txDepth = 0;

  return {
    exec(sql: string) {
      try {
        raw.exec(sql);
      } catch (err) {
        normalizeSqliteError(err);
      }
    },
    pragma(statement: string) {
      try {
        raw.exec(`PRAGMA ${statement}`);
      } catch {
        // Non-fatal pragma on serverless / in-memory databases
      }
    },
    prepare(sql: string): PreparedStatementLike {
      const stmt = raw.prepare(sql);
      return {
        get(...params: unknown[]) {
          try {
            const row = stmt.get(...params.map(normalizeSqlParam));
            return row === undefined ? undefined : toPlainObject(row);
          } catch (err) {
            normalizeSqliteError(err);
          }
        },
        all(...params: unknown[]) {
          try {
            const rows = stmt.all(...params.map(normalizeSqlParam));
            return Array.isArray(rows) ? rows.map(toPlainObject) : [];
          } catch (err) {
            normalizeSqliteError(err);
          }
        },
        run(...params: unknown[]): RunResult {
          try {
            const res = stmt.run(...params.map(normalizeSqlParam));
            return {
              changes: Number(res.changes ?? 0),
              lastInsertRowid: Number(res.lastInsertRowid ?? 0),
            };
          } catch (err) {
            normalizeSqliteError(err);
          }
        },
      };
    },
    transaction<T extends (...args: never[]) => unknown>(fn: T): T {
      const wrapped = ((...args: Parameters<T>) => {
        const currentDepth = txDepth;
        const savepointName = `sp_${currentDepth}`;
        if (currentDepth === 0) {
          raw.exec('BEGIN');
        } else {
          raw.exec(`SAVEPOINT ${savepointName}`);
        }
        txDepth += 1;
        try {
          const result = fn(...args);
          if (currentDepth === 0) {
            raw.exec('COMMIT');
          } else {
            raw.exec(`RELEASE SAVEPOINT ${savepointName}`);
          }
          return result;
        } catch (err) {
          try {
            if (currentDepth === 0) {
              raw.exec('ROLLBACK');
            } else {
              raw.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
              raw.exec(`RELEASE SAVEPOINT ${savepointName}`);
            }
          } catch {
            // Ignore rollback error if transaction is already closed
          }
          throw err;
        } finally {
          txDepth = Math.max(0, txDepth - 1);
        }
      }) as T;
      return wrapped;
    },
  };
}

function openDatabase(): SqliteDatabaseLike {
  const dbPath = resolveDatabasePath();

  // On Vercel Serverless Functions, use Node 22's built-in node:sqlite directly
  // to avoid native C++ addon bundling/dlopen failures (HTTP 500).
  if (!isVercel) {
    try {
      const nodeRequire = createRequire(import.meta.url);
      // Computed specifier keeps native addon out of Vercel's static serverless bundle trace
      const betterSqliteName = ['better', 'sqlite3'].join('-');
      const BetterSqlite3 = nodeRequire(betterSqliteName) as new (
        filename: string
      ) => SqliteDatabaseLike;
      return new BetterSqlite3(dbPath);
    } catch {
      // Gracefully fall back to built-in node:sqlite if better-sqlite3 native bindings are unavailable
    }
  }

  return createNodeSqliteAdapter(dbPath);
}

export const db: SqliteDatabaseLike = openDatabase();

if (!isVercel) {
  db.pragma('journal_mode = WAL');
}
db.pragma('foreign_keys = ON');

let databaseInitialized = false;

export function initDatabase(): void {
  if (databaseInitialized) return;
  databaseInitialized = true;
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      firebase_uid TEXT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL,
      avatar_url TEXT DEFAULT '',
      bio TEXT DEFAULT '',
      favorite_genres TEXT DEFAULT '[]',
      preferences TEXT DEFAULT '{"spoilerFreeAI":true,"discoverView":"grid"}',
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      mal_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      image_url TEXT DEFAULT '',
      episodes_total INTEGER DEFAULT 0,
      episodes_watched INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'plan_to_watch',
      score INTEGER DEFAULT 0,
      is_favorite INTEGER NOT NULL DEFAULT 0,
      year INTEGER,
      genres TEXT DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, mal_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      author_name TEXT NOT NULL,
      author_username TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'discussion',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      anime_mal_id INTEGER,
      anime_title TEXT DEFAULT '',
      rating INTEGER,
      likes_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS post_likes (
      post_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (post_id, user_id),
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL,
      user_id INTEGER,
      author_name TEXT NOT NULL,
      author_username TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question TEXT NOT NULL,
      description TEXT DEFAULT '',
      created_by_name TEXT NOT NULL,
      created_by_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS poll_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poll_id INTEGER NOT NULL,
      label TEXT NOT NULL,
      character_mal_id INTEGER,
      votes_count INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS poll_votes (
      poll_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      option_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (poll_id, user_id),
      FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (option_id) REFERENCES poll_options(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_type TEXT NOT NULL,
      target_id INTEGER NOT NULL,
      reporter_id INTEGER,
      reason TEXT NOT NULL,
      details TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS jikan_cache (
      cache_key TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS watch_progress (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      mal_id INTEGER NOT NULL,
      anime_title TEXT NOT NULL,
      poster_url TEXT DEFAULT '',
      season_label TEXT DEFAULT 'Season 1',
      episode_number INTEGER NOT NULL DEFAULT 1,
      episode_title TEXT DEFAULT '',
      episodes_total INTEGER DEFAULT 0,
      position_seconds INTEGER NOT NULL DEFAULT 0,
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      progress_percent INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      source_type TEXT NOT NULL DEFAULT 'provider',
      source_label TEXT DEFAULT '',
      last_watched_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, mal_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_watch_progress_user_recent
      ON watch_progress(user_id, last_watched_at DESC);

    CREATE TABLE IF NOT EXISTS watch_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      mal_id INTEGER NOT NULL,
      anime_title TEXT NOT NULL,
      poster_url TEXT DEFAULT '',
      episode_number INTEGER NOT NULL DEFAULT 1,
      episode_title TEXT DEFAULT '',
      position_seconds INTEGER NOT NULL DEFAULT 0,
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      progress_percent INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      source_type TEXT NOT NULL DEFAULT 'provider',
      source_label TEXT DEFAULT '',
      watched_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, mal_id, episode_number),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_watch_history_user_recent
      ON watch_history(user_id, watched_at DESC);

    CREATE TABLE IF NOT EXISTS user_authorized_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      mal_id INTEGER NOT NULL,
      episode_number INTEGER NOT NULL DEFAULT 1,
      label TEXT NOT NULL,
      stream_url TEXT NOT NULL,
      source_kind TEXT NOT NULL DEFAULT 'direct_video',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, mal_id, episode_number),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS anime_catalog (
      anime_id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      poster TEXT DEFAULT '',
      synopsis TEXT DEFAULT '',
      episode_count INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS streaming_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      anime_id INTEGER NOT NULL,
      anime_title TEXT NOT NULL DEFAULT '',
      episode_number INTEGER NOT NULL DEFAULT 0,
      source_type TEXT NOT NULL,
      embed_url TEXT NOT NULL DEFAULT '',
      provider_name TEXT NOT NULL,
      official_website_url TEXT NOT NULL DEFAULT '',
      official_url TEXT NOT NULL DEFAULT '',
      region TEXT NOT NULL DEFAULT 'Global',
      availability_status TEXT NOT NULL DEFAULT 'available',
      permission_status TEXT NOT NULL DEFAULT 'pending',
      licensing_notes TEXT NOT NULL DEFAULT '',
      verified_at TEXT DEFAULT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_streaming_sources_anime
      ON streaming_sources(anime_id, enabled, permission_status);

    CREATE TABLE IF NOT EXISTS anime_episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      anime_id INTEGER NOT NULL,
      anime_title TEXT NOT NULL DEFAULT '',
      season_number INTEGER NOT NULL DEFAULT 1,
      episode_number INTEGER NOT NULL,
      episode_title TEXT NOT NULL DEFAULT '',
      storage_path TEXT NOT NULL DEFAULT '',
      storage_provider TEXT NOT NULL DEFAULT 'local',
      playback_url TEXT NOT NULL DEFAULT '',
      video_format TEXT NOT NULL DEFAULT '',
      content_type TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      original_filename TEXT NOT NULL DEFAULT '',
      upload_status TEXT NOT NULL DEFAULT 'awaiting_video',
      permission_status TEXT NOT NULL DEFAULT 'pending',
      error_message TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(anime_id, season_number, episode_number),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_anime_episodes_anime_season
      ON anime_episodes(anime_id, season_number, episode_number);

    CREATE INDEX IF NOT EXISTS idx_anime_episodes_status
      ON anime_episodes(upload_status, permission_status, updated_at DESC);
  `);

  migrateUsersForFirebase();
  migrateAnimeEpisodesColumns();
  seedCommunityIfEmpty();
}

function migrateAnimeEpisodesColumns(): void {
  const columns = db.prepare('PRAGMA table_info(anime_episodes)').all() as Array<{ name: string }>;
  const existing = new Set(columns.map((c) => c.name));

  if (!existing.has('content_type')) {
    db.exec("ALTER TABLE anime_episodes ADD COLUMN content_type TEXT NOT NULL DEFAULT ''");
  }
  if (!existing.has('storage_provider')) {
    db.exec("ALTER TABLE anime_episodes ADD COLUMN storage_provider TEXT NOT NULL DEFAULT 'local'");
  }
}

function migrateUsersForFirebase(): void {
  const columns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  const hasFirebaseUid = columns.some((c) => c.name === 'firebase_uid');
  if (!hasFirebaseUid) {
    db.exec('ALTER TABLE users ADD COLUMN firebase_uid TEXT');
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid
    ON users(firebase_uid)
    WHERE firebase_uid IS NOT NULL;
  `);

  // Retire legacy custom session tokens so Firebase Authentication is the single auth system
  const hasSessions = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'")
    .get();
  if (hasSessions) {
    db.prepare('DELETE FROM sessions').run();
  }
}

function seedCommunityIfEmpty(): void {
  const postCount = db.prepare('SELECT COUNT(*) as count FROM posts').get() as { count: number };
  if (postCount.count === 0) {
    const insertPost = db.prepare(`
      INSERT INTO posts (user_id, author_name, author_username, category, title, content, anime_mal_id, anime_title, rating, likes_count, created_at)
      VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
    `);

    const p1 = insertPost.run(
      'Kenji Takahashi',
      'kenji_frames',
      'review',
      'Why Frieren turns quiet aftermath into peak fantasy storytelling',
      'Most fantasy epics end the moment the Demon King falls. Frieren begins there and lets grief, memory, and decades of quiet travel carry the emotional weight. Every subtle musical cue from Evan Call and every lingering wide shot rewards patience.',
      52991,
      'Sousou no Frieren',
      10,
      42,
      '-18 hours'
    );

    const p2 = insertPost.run(
      'Mina Sato',
      'mina_sakuga',
      'discussion',
      'Best anime opening visual direction of the last five years?',
      'Between the kinetic rotoscoping in Chainsaw Man, the stark geometric color shifts in Jujutsu Kaisen Season 2, and the surreal framing in Dandadan, modern OPs feel like short films in their own right. Which opening sequence do you never skip?',
      51009,
      'Jujutsu Kaisen 2nd Season',
      null,
      31,
      '-12 hours'
    );

    const p3 = insertPost.run(
      'Renji Abarai Fanclub',
      'soul_society_archivist',
      'theory',
      'Worldbuilding parallels between One Piece’s Void Century and classic sci-fi mythologies',
      'Looking closely at the architectural motifs on Egghead Island and the ancient energy sources teased across recent arcs, Oda has been weaving lost-civilization sci-fi into a pirate adventure since Skypiea. What clues stood out most on your rewatch?',
      21,
      'One Piece',
      null,
      27,
      '-6 hours'
    );

    const p4 = insertPost.run(
      'Haruka Vance',
      'haruka_v',
      'review',
      'Fullmetal Alchemist: Brotherhood remains the gold standard for ensemble payoff',
      'Rewatching Brotherhood after a decade proves how rare tight plotting is. Almost every character introduced in the first 15 episodes has a meaningful thematic resolution during the Promised Day without a single wasted arc.',
      5114,
      'Fullmetal Alchemist: Brotherhood',
      10,
      54,
      '-2 days'
    );

    const insertComment = db.prepare(`
      INSERT INTO comments (post_id, user_id, author_name, author_username, content, created_at)
      VALUES (?, NULL, ?, ?, ?, datetime('now', ?))
    `);

    insertComment.run(
      p1.lastInsertRowid,
      'Sora Lin',
      'sora_watches',
      'Episode 10 and the Aura confrontation completely shifted how I viewed Frieren as a character. Quiet doesn’t mean gentle.',
      '-14 hours'
    );
    insertComment.run(
      p2.lastInsertRowid,
      'Devon K.',
      'devon_anim',
      'Shibuya Incident’s Specialz opening sets the mood immediately—chaotic, ominous, and unforgettable.',
      '-9 hours'
    );
    insertComment.run(
      p3.lastInsertRowid,
      'Yuki Mori',
      'yuki_grandline',
      'The Enel cover story on the moon literally foreshadowed ancient automatons over a decade ago!',
      '-4 hours'
    );
  }

  const pollCount = db.prepare('SELECT COUNT(*) as count FROM polls').get() as { count: number };
  if (pollCount.count === 0) {
    const insertPoll = db.prepare(`
      INSERT INTO polls (question, description, created_by_name, created_by_id, created_at)
      VALUES (?, ?, ?, NULL, datetime('now', ?))
    `);
    const insertOption = db.prepare(`
      INSERT INTO poll_options (poll_id, label, character_mal_id, votes_count)
      VALUES (?, ?, ?, ?)
    `);

    const poll1 = insertPoll.run(
      'Who has the most iconic resolve in shonen anime?',
      'Vote for the protagonist or deuteragonist whose sheer determination defines their entire series.',
      'ANIMEVERSE Editorial',
      '-20 hours'
    );
    insertOption.run(poll1.lastInsertRowid, 'Monkey D. Luffy (One Piece)', 40, 84);
    insertOption.run(poll1.lastInsertRowid, 'Roronoa Zoro (One Piece)', 62, 67);
    insertOption.run(poll1.lastInsertRowid, 'Naruto Uzumaki (Naruto)', 17, 71);
    insertOption.run(poll1.lastInsertRowid, 'Tanjiro Kamado (Demon Slayer)', 146156, 49);

    const poll2 = insertPoll.run(
      'Which powerhouse dominates a domain or spiritual-pressure clash?',
      'Pick the character whose presence alone shifts the battlefield the second they arrive.',
      'ANIMEVERSE Editorial',
      '-10 hours'
    );
    insertOption.run(poll2.lastInsertRowid, 'Satoru Gojo (Jujutsu Kaisen)', 164471, 96);
    insertOption.run(poll2.lastInsertRowid, 'Ichigo Kurosaki (Bleach)', 5, 58);
    insertOption.run(poll2.lastInsertRowid, 'Sasuke Uchiha (Naruto)', 13, 52);
    insertOption.run(poll2.lastInsertRowid, 'Eren Yeager (Attack on Titan)', 40882, 63);
  }
}
