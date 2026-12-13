import Database from 'better-sqlite3';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import chalk from 'chalk';
import { constants } from 'node:fs';
import { isDbLockError } from './utils.ts';

// Override point for tests: GOODREADS_DB_PATH redirects all storage to an
// isolated database file so unit tests never touch the real goodreads.db.
export const DB_PATH = process.env.GOODREADS_DB_PATH || path.join(process.cwd(), 'goodreads.db');
const BACKUP_DIR = path.join(process.cwd(), 'backups');
const KEEP_BACKUPS = 7;

let _db: Database.Database | null = null;

// ── Database-lock observability ─────────────────────────────────────
// Multiple processes share goodreads.db (scrapers, the server, one-off CLIs).
// Under WAL a reader or writer can transiently hit SQLITE_BUSY; when it happens
// we want as much context as possible: where it happened, who this process is,
// what the DB/WAL state looks like, and which OTHER processes recently held
// long write transactions (the likely lockers).

// A write transaction left open longer than busy_timeout (30s) will cause other
// processes to hit "database is locked". We log on the locker side too.
const LONG_TRANSACTION_MS = 30_000;
// Transactions longer than this are recorded in the cross-process registry.
const REGISTRY_MIN_MS = 2_000;
const REGISTRY_PATH = path.join(os.tmpdir(), 'goodreads-db-lock-registry.json');
const REGISTRY_MAX_AGE_MS = 5 * 60_000;
const REGISTRY_MAX_ENTRIES = 20;

// Concurrent crawlers share goodreads.db; under WAL a write can transiently hit
// SQLITE_BUSY while another process finishes a transaction. All our writes are
// idempotent upserts, so retry (busy_timeout already blocks ~30s inside each
// attempt) instead of killing the whole run on the first lock.
const LOCK_RETRY_ATTEMPTS = 3;
const LOCK_RETRY_DELAY_MS = parseInt(process.env.GOODREADS_LOCK_RETRY_DELAY_MS || '2000', 10) || 2000;
// Overridable so unit tests can exercise lock contention without 30s waits.
const BUSY_TIMEOUT_MS = parseInt(process.env.GOODREADS_BUSY_TIMEOUT_MS || '30000', 10) || 30000;

// Synchronous sleep (the better-sqlite3 transaction/statement wrappers are
// sync; we cannot await here).
function blockSleep(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* ignore — retry immediately on platforms without Atomics.wait */
  }
}

// Under WAL, SQLITE_BUSY_SNAPSHOT means our connection's snapshot is stale
// (another writer committed and the WAL advanced). busy_timeout does NOT help
// — it only applies to lock contention, not snapshot staleness. The fix is to
// checkpoint the WAL (advancing it), so our next attempt gets a fresh snapshot.
function forceCheckpoint(db: Database.Database): void {
  try {
    db.pragma('wal_checkpoint(PASSIVE)');
  } catch {
    // PASSIVE is best-effort — it yields if other writers are active.
  }
}

const CMDLINE = process.argv.slice(1).join(' ') || process.title;

interface RegistryTx { startTs: number; endTs: number; ms: number; site: string; }
interface RegistryEntry { argv: string; txs: RegistryTx[]; updatedAt: number; }

function readRegistry(): Record<string, RegistryEntry> {
  try {
    return fs.readJsonSync(REGISTRY_PATH);
  } catch {
    return {};
  }
}

function writeRegistry(registry: Record<string, RegistryEntry>): void {
  try {
    const now = Date.now();
    // Prune stale entries before persisting to keep the file small.
    for (const pidKey of Object.keys(registry)) {
      if (now - registry[pidKey].updatedAt > REGISTRY_MAX_AGE_MS) delete registry[pidKey];
    }
    fs.writeJsonSync(REGISTRY_PATH, registry, { spaces: 0 });
  } catch {
    // Registry is best-effort observability; never fail the caller on it.
  }
}

// Record that THIS process ran a transaction lasting `ms` at call site `site`.
function recordLongTransaction(ms: number, site: string): void {
  if (ms < REGISTRY_MIN_MS) return;
  const registry = readRegistry();
  const entry = registry[String(process.pid)] || { argv: CMDLINE, txs: [], updatedAt: Date.now() };
  entry.txs = [...entry.txs, { startTs: Date.now() - ms, endTs: Date.now(), ms, site }].slice(-REGISTRY_MAX_ENTRIES);
  entry.updatedAt = Date.now();
  registry[String(process.pid)] = entry;
  writeRegistry(registry);
}

// Rich dump of the DB-lock situation when a SQLITE_BUSY fires.
function logDatabaseLock(context: string, err: any, opts: { busyTimeout?: number | string; waitedMs?: number } = {}): void {
  const nowIso = new Date().toISOString();
  let walSize = 'n/a';
  try {
    const walPath = DB_PATH + '-wal';
    if (fs.existsSync(walPath)) {
      walSize = `${(fs.statSync(walPath).size / 1024 / 1024).toFixed(1)} MB`;
    }
  } catch { /* ignore */ }

  console.error(chalk.red.bold(`\n🔒 Database lock (SQLITE_BUSY) [${nowIso}]`));
  console.error(chalk.red(`   context : ${context}`));
  console.error(chalk.red(`   error   : ${String((err as any)?.code || '')} ${String((err as any)?.message || err)}`));
  console.error(chalk.red(`   pid/cmd : ${process.pid}  ${CMDLINE}`));
  console.error(chalk.red(`   db      : ${DB_PATH}`));
  console.error(chalk.red(`   wal-jrn : journal_mode=wal  busy_timeout=${opts.busyTimeout ?? 'n/a'}  wal_file=${walSize}`));
  if (typeof opts.waitedMs === 'number') {
    const hint = opts.waitedMs < 50 && Number(opts.busyTimeout) > 0
      ? '  ⚠️  busy handler was NOT invoked (not ordinary write-lock contention)'
      : '';
    console.error(chalk.red(`   waited  : ${opts.waitedMs}ms before this error${hint}`));
  }

  const site = new Error().stack?.split('\n').slice(2, 8).join('\n') || '';
  if (site) console.error(chalk.red(`   at      :\n${site.split('\n').map(l => `        ${l.trim()}`).join('\n')}`));

  // Who else recently held long write transactions (the likely lockers)?
  const registry = readRegistry();
  const others = Object.entries(registry).filter(([pidKey]) => pidKey !== String(process.pid));
  if (others.length > 0) {
    console.error(chalk.yellow(`   other processes with recent long write transactions (>${REGISTRY_MIN_MS / 1000}s):`));
    for (const [pidKey, entry] of others) {
      const longest = entry.txs.reduce<RegistryTx | null>((best, t) => (best && best.ms >= t.ms ? best : t), null);
      console.error(chalk.yellow(`     - pid ${pidKey} (${entry.argv}):`));
      for (const t of entry.txs.slice(-5)) {
        const endedAgo = Math.max(0, (Date.now() - t.endTs) / 1000).toFixed(0);
        console.error(chalk.yellow(`         ${t.ms.toFixed(0).padStart(6)}ms  ended ${endedAgo}s ago  at ${t.site}`));
      }
    }
  } else {
    console.error(chalk.gray(`   (no other processes have recently recorded long write transactions — the lock may be held by an un-instrumented/old process)`));
  }
}

function instrumentTransactions(db: Database.Database): void {
  const origTransaction = db.transaction.bind(db);
  db.transaction = ((fn: (() => any) | Function) => {
    const run = origTransaction(fn as any);
    const wrapped = ((...args: any[]) => {
      const start = Date.now();
      for (let attempt = 1; attempt <= LOCK_RETRY_ATTEMPTS; attempt++) {
        try {
          const value = run(...args);
          const elapsed = Date.now() - start;
          if (elapsed > LONG_TRANSACTION_MS) {
            console.warn(
              chalk.yellow(
                `[lock] write transaction (PID ${process.pid}) held ${(elapsed / 1000).toFixed(1)}s — ` +
                `longer than the ${LONG_TRANSACTION_MS / 1000}s busy_timeout; other processes can hit "database is locked".`
              )
            );
          }
          recordLongTransaction(elapsed, 'db.transaction');
          return value;
        } catch (err) {
          if (isDbLockError(err) && attempt < LOCK_RETRY_ATTEMPTS) {
            // The transaction rollback is clean; the (idempotent) body is safe
            // to replay after the lock clears.
            const errCode = String((err as any)?.code || '');
            if (errCode === 'SQLITE_BUSY_SNAPSHOT') {
              console.warn(chalk.yellow(`[lock] SQLITE_BUSY_SNAPSHOT on write transaction — checkpointing WAL, retrying (attempt ${attempt}/${LOCK_RETRY_ATTEMPTS})`));
              forceCheckpoint(db);
            } else {
              console.warn(chalk.yellow(`[lock] SQLITE_BUSY on write transaction — retrying (attempt ${attempt}/${LOCK_RETRY_ATTEMPTS})`));
            }
            blockSleep(LOCK_RETRY_DELAY_MS);
            continue;
          }
          if (isDbLockError(err)) logDatabaseLock('db.transaction write', err);
          throw err;
        }
      }
      throw new Error('unreachable');
    }) as any;
    return wrapped;
  }) as any;
}

// Wrap every prepared statement so a SQLITE_BUSY (read or write) is logged with
// the SQL that caused it. Cheap on the success path (one extra call + no-throw).
// A statement run OUTSIDE a transaction is retried (autocommit — safe to
// replay); inside a transaction it is left for the transaction wrapper, since
// the abort/rollback happens there.
function wrapStatements(db: Database.Database): void {
  const origPrepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const stmt = origPrepare(sql);
    const sqlSnippet = String(sql).replace(/\n+/g, ' ').slice(0, 120);
    for (const method of ['get', 'all', 'run', 'iterate'] as const) {
      const orig = (stmt as any)[method]?.bind(stmt);
      if (typeof orig !== 'function') continue;
      (stmt as any)[method] = (...args: any[]) => {
        for (let attempt = 1; attempt <= LOCK_RETRY_ATTEMPTS; attempt++) {
          try {
            return orig(...args);
          } catch (err) {
            if (isDbLockError(err) && !db.inTransaction && attempt < LOCK_RETRY_ATTEMPTS) {
              const errCode = String((err as any)?.code || '');
              if (errCode === 'SQLITE_BUSY_SNAPSHOT') {
                console.warn(chalk.yellow(`[lock] SQLITE_BUSY_SNAPSHOT on ${method} "${sqlSnippet}" — checkpointing WAL, retrying (attempt ${attempt}/${LOCK_RETRY_ATTEMPTS})`));
                forceCheckpoint(db);
              } else {
                console.warn(chalk.yellow(`[lock] SQLITE_BUSY on ${method} "${sqlSnippet}" — retrying (attempt ${attempt}/${LOCK_RETRY_ATTEMPTS})`));
              }
              blockSleep(LOCK_RETRY_DELAY_MS);
              continue;
            }
            if (isDbLockError(err)) logDatabaseLock(`prepare: ${sqlSnippet}`, err);
            throw err;
          }
        }
        throw new Error('unreachable');
      };
    }
    return stmt;
  }) as any;
}

// better-sqlite3 retains a small amount of memory per prepared statement when
// the same SQL is prepared repeatedly with bound parameters (measured ~62
// bytes/call even after forced GC). Hot crawlers call loadConfig(),
// getAuthorById(), and the author upserts once per book/list, so prepare those
// SQL strings once per connection instead. WeakMap keeps the cache tied to the
// connection lifetime; tests that close/reopen getDb() cannot see stale stmts.
type PreparedStatement = Database.Statement<any[], unknown>;
const statementCacheByDb = new WeakMap<object, Map<string, PreparedStatement>>();

export function cachedPrepare(db: Database.Database, sql: string): PreparedStatement {
  let bySql = statementCacheByDb.get(db);
  if (!bySql) {
    bySql = new Map();
    statementCacheByDb.set(db, bySql);
  }
  let stmt = bySql.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    bySql.set(sql, stmt);
  }
  return stmt;
}

export function getDb(): Database.Database {
  if (!_db) {
    _db = new Database(DB_PATH);
    _db.pragma('journal_mode = WAL');
    _db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // WAL + synchronous=NORMAL: commits are memory-only (no per-commit fsync),
    // so single-statement autocommit writes are sub-ms and no transaction
    // batching is needed. Crash-consistent; on power loss the last handful of
    // uncheckpointed commits may be lost (re-scraped later — this is a cache).
    // Cap the WAL so checkpoint-on-COMMIT stays short.
    _db.pragma('synchronous = NORMAL');
    _db.pragma('wal_autocheckpoint = 1000');
    _db.pragma('journal_size_limit = 33554432');
    instrumentTransactions(_db);
    wrapStatements(_db);
    try {
      initSchema(_db);
    } catch (err) {
      // initSchema may run long migrations (e.g. a first_seen backfill over the
      // whole books table). If it throws mid-way (a transient SQLITE_BUSY, say),
      // the connection is half-migrated; drop it so the next getDb() starts
      // fresh instead of serving requests against a missing column.
      _db.close();
      _db = null;
      throw err;
    }

    // Refuse to serve against a pre-rekey `authors` table. Before the author-id
    // migration the primary key is `name`; the id-first code would silently
    // mis-key writes. `author-rekey` opens a raw connection and bypasses this.
    const pkCols = (_db.prepare('PRAGMA table_info(authors)').all() as { name: string; pk: number }[])
      .filter((c) => c.pk > 0)
      .map((c) => c.name);
    if (!(pkCols.length === 1 && pkCols[0] === 'id')) {
      _db.close();
      _db = null;
      throw new Error(
        `authors table is not id-keyed (PK: ${pkCols.join(', ') || 'none'}) — run 'author-rekey --apply' before starting the app`,
      );
    }
  }
  return _db;
}

export function backupDb(): Promise<void> {
  const db = getDb();
  fs.ensureDirSync(BACKUP_DIR);

  const today = new Date().toISOString().slice(0, 10);
  const dest = path.join(BACKUP_DIR, `goodreads.db.${today}`);

  // The snapshot APIs refuse to overwrite an existing destination, so clear
  // any same-day file first (safe: a fresh snapshot replaces it). Also drop a
  // stale rollback journal from an interrupted prior attempt — leaving an
  // orphaned -journal would make the next open run a hot-journal recovery
  // against the fresh destination.
  fs.removeSync(dest);
  fs.removeSync(dest + '-wal');
  fs.removeSync(dest + '-shm');
  fs.removeSync(dest + '-journal');

  console.log(chalk.gray('   Backing up database...'));
  const started = Date.now();
  lastCloneMs = null;

  // Fast path: fold the WAL into the main file (wal_checkpoint(TRUNCATE)) and
  // copy-on-write clone the result. This turns the multi-GB snapshot into a
  // near-instant APFS clone (same trick PostgreSQL uses for file snapshots)
  // instead of SQLite re-reading the whole file under live crawler I/O.
  // TRUNCATE can't complete while another connection holds a read mark, so
  // fall back to the consistent backup API in that case.
  return tryCheckpointAndClone(db, dest).then((cloned) => {
    if (cloned) return;
    // Use SQLite's backup API for a consistent snapshot (safe during writes,
    // replays WAL state; the resulting file is self-contained, no -wal/-shm).
    // A copy of the whole (several-GB) DB takes real time; report progress so
    // a running backup is never mistaken for a hang.
    let lastDecile = -1;
    return db.backup(dest, {
      progress: (info) => {
        const pct = info.totalPages === 0 ? 100 : Math.floor(((info.totalPages - info.remainingPages) / info.totalPages) * 100);
        const decile = Math.floor(pct / 10) * 10;
        if (decile > lastDecile) {
          lastDecile = decile;
          console.log(chalk.gray(`   Backup in progress: ${decile}%...`));
        }
        return 100;
      }
    });
  }).then(() => {
    rotateBackups();
    const how = lastCloneMs !== null ? 'cloned' : 'backed up';
    console.log(chalk.gray(`   Snapshot ${how} in ${((Date.now() - started) / 1000).toFixed(1)}s.`));
  });
}

let lastCloneMs: number | null = null;

export interface CheckpointRow {
  busy: number;
  log: number;
  checkpointed: number;
}

// A TRUNCATE checkpoint counts as complete when nothing resisted the reclaim
// (busy === 0) and every WAL frame made it into the main file.
export function checkpointCompleted(row: CheckpointRow): boolean {
  return row.busy === 0 && (row.log === 0 || row.checkpointed === row.log);
}

// Returns true when a clean TRUNCATE checkpoint + CoW clone produced the
// snapshot; false means the caller should fall back to the backup API.
function tryCheckpointAndClone(db: Database.Database, dest: string): Promise<boolean> {
  try {
    const rows = db.pragma('wal_checkpoint(TRUNCATE)') as unknown as CheckpointRow[];
    const row = rows[0];
    if (!row || !checkpointCompleted(row)) {
      console.log(chalk.gray(`   WAL busy (${row?.busy ?? 'unknown'} unreclaimable pages); using backup API...`));
      return Promise.resolve(false);
    }
    try {
      // COPYFILE_FICLONE = clonefile(2): copy-on-write, instant.
      fs.copyFileSync(DB_PATH, dest, constants.COPYFILE_FICLONE);
    } catch {
      // APFS clone unavailable (e.g. non-macOS); a plain copy is still
      // consistent because the WAL is empty at this instant.
      fs.copyFileSync(DB_PATH, dest);
    }
    lastCloneMs = Date.now();
    return Promise.resolve(true);
  } catch (err) {
    console.log(chalk.gray('   Checkpoint failed; using backup API...'));
    return Promise.resolve(false);
  }
}

function rotateBackups(): void {
  if (!fs.existsSync(BACKUP_DIR)) return;
  const files = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.startsWith('goodreads.db.'))
    .sort();
  while (files.length > KEEP_BACKUPS) {
    const oldest = files.shift()!;
    fs.removeSync(path.join(BACKUP_DIR, oldest));
    // Also remove associated WAL/SHM copies
    fs.removeSync(path.join(BACKUP_DIR, oldest + '-wal'));
    fs.removeSync(path.join(BACKUP_DIR, oldest + '-shm'));
  }
}

// Backfill probable page counts for tags already scraped into tag_books,
// BEFORE any live scrape recorded a measured last page:
//   - shelves that yielded <= 1200 books (fewer than a full 24-25 page scan)
//     are treated as fully served, so the last harvested position is reliable:
//     estimate = round-up(MAX(position) / 50).
//   - shelves whose harvest was pinned at ~25 pages (a probable lie) get a
//     guess from the genre index instead: round-up(member_count / 50).
// Shared between db.ts (runs it once at init when tag_stats is empty) and
// storage.ts (exposed so tests/gap runs can re-run it on fixtures).
export const TAG_PAGE_ESTIMATE_BACKFILL_SQL = `
  INSERT INTO tag_stats (tag_name, estimate_page, estimate_source, updated)
  SELECT
    t.tag_name,
    CASE
      WHEN COUNT(*) <= 1200 THEN (MAX(t.position) + 49) / 50
      WHEN COALESCE(g.member_count, 0) > 0 THEN (g.member_count + 49) / 50
      ELSE NULL
    END,
    CASE
      WHEN COUNT(*) <= 1200 THEN 'harvest-derived'
      WHEN COALESCE(g.member_count, 0) > 0 THEN 'member-count-guess'
      ELSE NULL
    END,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  FROM tag_books t
  LEFT JOIN genres g ON g.name = t.tag_name
  GROUP BY t.tag_name
  HAVING COUNT(*) <= 1200 OR COALESCE(g.member_count, 0) > 0
  ON CONFLICT(tag_name) DO UPDATE SET
    estimate_page = excluded.estimate_page,
    estimate_source = excluded.estimate_source,
    updated = excluded.updated
`;

// Every index the app relies on, with the table it covers so a slow build can
// say *what* it is building. `CREATE INDEX IF NOT EXISTS` is near-instant when
// the index is present; we only log the ones actually missing.
const SCHEMA_INDEXES: Array<{ name: string; table: string; sql: string }> = [
  { name: 'idx_genre_tag_xref_tag', table: 'genre_tag_xref', sql: 'CREATE INDEX IF NOT EXISTS idx_genre_tag_xref_tag ON genre_tag_xref(tag_name)' },
  { name: 'idx_tag_books_position', table: 'tag_books', sql: 'CREATE INDEX IF NOT EXISTS idx_tag_books_position ON tag_books(tag_name, position)' },
  { name: 'idx_shelf_tag_directory_book_count', table: 'shelf_tag_directory', sql: 'CREATE INDEX IF NOT EXISTS idx_shelf_tag_directory_book_count ON shelf_tag_directory(book_count DESC, rank ASC)' },
  { name: 'idx_books_ratings', table: 'books', sql: 'CREATE INDEX IF NOT EXISTS idx_books_ratings ON books(ratings DESC)' },
  { name: 'idx_books_author', table: 'books', sql: 'CREATE INDEX IF NOT EXISTS idx_books_author ON books(author)' },
  { name: 'idx_books_first_seen', table: 'books', sql: 'CREATE INDEX IF NOT EXISTS idx_books_first_seen ON books(first_seen)' },
  // Covers `WHERE work_id IS NOT NULL GROUP BY work_id` MIN(first_seen) for
  // the "most recently discovered work_id" report, and also serves plain
  // work_id lookups (strict superset of the old idx_books_work_id).
  { name: 'idx_books_work_id_first_seen', table: 'books', sql: 'CREATE INDEX IF NOT EXISTS idx_books_work_id_first_seen ON books(work_id, first_seen)' },
  // `published` is REQUIRED for the scan to be covering: loadAuthorBookStats
  // aggregates MAX(ratings) + a year expression over `published` + COUNT in one
  // GROUP BY author_id. Without `published` in the index SQLite reads the
  // grouping/ratings from the index but still fetches `published` from the table
  // for all ~12.3M rows (measured 189s cold vs 2.2s with the covering index —
  // an 83x win). The (author_id, ratings DESC) prefix also serves authorMint's
  // keyset chunk query and its per-author highest-rated-book subquery.
  { name: 'idx_books_author_pub', table: 'books', sql: 'CREATE INDEX IF NOT EXISTS idx_books_author_pub ON books(author_id, ratings DESC, published)' },
  { name: 'idx_authors_num_ratings', table: 'authors', sql: 'CREATE INDEX IF NOT EXISTS idx_authors_num_ratings ON authors(num_ratings DESC)' },
  { name: 'idx_authors_num_shelves', table: 'authors', sql: 'CREATE INDEX IF NOT EXISTS idx_authors_num_shelves ON authors(num_shelves DESC)' },
  // Name → id is a real lookup (getAuthor, author-name resolution in
  // scrapeBookDetails), historically a full 960k-row linear scan.
  { name: 'idx_authors_name', table: 'authors', sql: 'CREATE INDEX IF NOT EXISTS idx_authors_name ON authors(name)' },
  { name: 'idx_author_slugs_slug', table: 'author_slugs', sql: 'CREATE INDEX IF NOT EXISTS idx_author_slugs_slug ON author_slugs(slug)' },
  { name: 'idx_list_tags_tag', table: 'list_tags', sql: 'CREATE INDEX IF NOT EXISTS idx_list_tags_tag ON list_tags(tag_name)' },
  { name: 'idx_list_tag_walks_list', table: 'list_tag_walks', sql: 'CREATE INDEX IF NOT EXISTS idx_list_tag_walks_list ON list_tag_walks(list_id)' },

];

// Obsolete indexes to remove once their replacement above exists. Dropped
// AFTER ensureIndexes creates replacements, so there is never a moment without
// an index on the key. Dropping is cheap (~2s); the replacement build is not.
const SCHEMA_DROP_INDEXES = [
  // Replaced by idx_books_author_pub (strict superset: same leading columns).
  'idx_books_author_id',
  // Replaced by idx_books_work_id_first_seen (strict superset: adds first_seen).
  'idx_books_work_id',
];

function ensureIndexes(db: Database.Database): void {
  const have = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as any[]).map((r) => r.name),
  );
  for (const idx of SCHEMA_INDEXES) {
    if (have.has(idx.name)) continue;
    const started = Date.now();
    console.error(`   → building missing index ${idx.name} on ${idx.table} — this can take a while on a large DB...`);
    db.exec(idx.sql);
    console.error(`   → built ${idx.name} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  for (const name of SCHEMA_DROP_INDEXES) {
    if (!have.has(name)) continue;
    const started = Date.now();
    console.error(`   → dropping obsolete index ${name}...`);
    db.exec(`DROP INDEX IF EXISTS ${name}`);
    console.error(`   → dropped ${name} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
}

function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL,
      author_id TEXT,
      ratings INTEGER DEFAULT 0,
      avg_rating REAL,
      published TEXT,
      pages INTEGER,
      series_pos REAL,
      genres TEXT,
      last_updated TEXT NOT NULL,
      tags TEXT,
      requires_auth INTEGER DEFAULT 0,
    is_bad INTEGER DEFAULT 0,
    fail_count INTEGER DEFAULT 0,
    work_id TEXT,
    first_seen TEXT
  );

    CREATE TABLE IF NOT EXISTS authors (
      id TEXT PRIMARY KEY,
      name TEXT,
      slug TEXT,
      last_seen TEXT NOT NULL,
      average_rating REAL,
      num_ratings INTEGER DEFAULT 0,
      num_reviews INTEGER DEFAULT 0,
      num_shelves INTEGER DEFAULT 0,
      first_seen TEXT,
      catalog_pages INTEGER,
      ratings_rate REAL,
      source TEXT
    );

    CREATE TABLE IF NOT EXISTS author_slugs (
      author_id  TEXT NOT NULL,
      slug       TEXT NOT NULL,
      name       TEXT,
      first_seen TEXT NOT NULL,
      last_seen  TEXT NOT NULL,
      PRIMARY KEY (author_id, slug)
    );

    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lists (
      list_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      last_count INTEGER DEFAULT 0,
      seen_book_ids TEXT,
      ingested INTEGER DEFAULT 0,
      discovery_page INTEGER,
      url TEXT
    );

    CREATE TABLE IF NOT EXISTS tag_books (
      tag_name TEXT NOT NULL,
      book_id TEXT NOT NULL,
      position INTEGER,
      shelved INTEGER,
      harvested_at TEXT NOT NULL,
      PRIMARY KEY (tag_name, book_id)
    );

    -- Work-level shelves from /work/shelves/<workId> (all user shelves for a
    -- work). Keyed by work_id, separate from tag_books which is keyed by
    -- book/edition id to avoid breaking existing joins/exports.
    CREATE TABLE IF NOT EXISTS work_tag_books (
      work_id TEXT NOT NULL,
      tag_name TEXT NOT NULL,
      position INTEGER,
      shelved INTEGER,
      harvested_at TEXT NOT NULL,
      PRIMARY KEY (work_id, tag_name)
    );

    -- Tracks when we last scraped the /work/shelves/<workId> page (all shelves
    -- for a work) so we don't re-scrape too frequently. Keyed by work_id.
    CREATE TABLE IF NOT EXISTS work_shelf_scrapes (
      book_id TEXT PRIMARY KEY,
      scraped_at TEXT NOT NULL,
      tags_count INTEGER
    );

    CREATE TABLE IF NOT EXISTS author_scrape_failures (
      author_id TEXT PRIMARY KEY,
      fail_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS genres (
      name TEXT PRIMARY KEY,
      member_count INTEGER DEFAULT 0,
      first_seen TEXT NOT NULL,
      last_updated TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS genre_tag_xref (
      genre_name TEXT NOT NULL,
      tag_name   TEXT NOT NULL,
      kind       TEXT NOT NULL DEFAULT 'exact',
      PRIMARY KEY (genre_name, tag_name)
    );
    CREATE TABLE IF NOT EXISTS list_tags (
      list_id TEXT NOT NULL,
      tag_name TEXT NOT NULL,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      -- Provenance: which route taught us this (list, tag) association.
      -- from_sidebar: the list's own "Tags:" sidebar (scrapeListBooks).
      -- from_directory: the Listopia /list/tag/<tag> directory enumeration
      -- (list-tag-walk / walk-list-tag). A row can be both — it is ONE xref
      -- for "these two are associated", with flags saying how we learned it.
      -- Reconcile stamps rows with both flags 0 as sidebar: only legacy
      -- (pre-flag) writers leave them at 0, and they only ever wrote sidebar.
      from_sidebar INTEGER NOT NULL DEFAULT 0,
      from_directory INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (list_id, tag_name)
    );
    -- Legacy per-(tag,list) walk membership, superseded by list_tags's
    -- from_directory flag. Kept ONLY because crawlers started before the
    -- unification still write it live; reconcileListTagsXref() mirrors its
    -- rows into list_tags on every startup. Drop it (plus
    -- idx_list_tag_walks_list) once no old process runs, then delete that
    -- reconcile step.
    --
    -- list_id is '' for a historical walk whose membership was never recorded
    -- (the tag was known, the lists it yielded were not): we know the tag was
    -- walked without knowing what it produced.
    CREATE TABLE IF NOT EXISTS list_tag_walks (
      tag_name  TEXT NOT NULL,
      list_id   TEXT NOT NULL,
      walked_at TEXT NOT NULL,
      PRIMARY KEY (tag_name, list_id)
    );
    -- Walk history, one row per Listopia DIRECTORY tag ever walked: when the
    -- first/last walk ran, how many walks, and how many lists the tag's
    -- directory yielded (NULL = unknown: walks recorded before membership
    -- tracking existed). This is the "did I walk this tag?" table —
    -- membership itself lives in list_tags (from_directory = 1).
    CREATE TABLE IF NOT EXISTS list_tag_walk_history (
      tag_name     TEXT PRIMARY KEY,
      first_walked TEXT NOT NULL,
      last_walked  TEXT NOT NULL,
      num_walks    INTEGER NOT NULL DEFAULT 1,
      num_lists    INTEGER
    );

    CREATE TABLE IF NOT EXISTS tag_stats (
      tag_name TEXT PRIMARY KEY,
      last_page_seen INTEGER,
      estimate_page INTEGER,
      estimate_source TEXT,
      updated TEXT NOT NULL
    );

    -- Snapshot of the Goodreads /shelf directory: one row per tag, with the
    -- "# books" count and popularity rank the directory advertised at scrape
    -- time. Distinct from tag_stats (crawl pagination state) and genres
    -- (/genres/list member counts, a different counting scope).
    CREATE TABLE IF NOT EXISTS shelf_tag_directory (
      tag_name TEXT PRIMARY KEY,
      book_count INTEGER NOT NULL,
      rank INTEGER NOT NULL,
      scraped_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS list_scrapes (
      list_id TEXT PRIMARY KEY,
      list_name TEXT,
      first_scraped TEXT NOT NULL,
      last_scraped TEXT NOT NULL,
      -- Number of completed scrapes (1 on first, +1 per re-crawl).
      num_scraped INTEGER,
      -- Books returned by the last completed crawl (0 for a gone 404/410 list).
      num_books_scraped INTEGER,
      -- Membership reconciliation state (separate from scrape counts so a
      -- reconciliation-only pass does not inflate num_scraped).
      last_reconciled_at TEXT,
      reachable_capped INTEGER NOT NULL DEFAULT 0
    );

    -- One row per observed (list, book) membership. Per-observation metrics
    -- describe the latest sighting; gone_at keeps the FIRST confirmed absence
    -- and is cleared only by a newer reappearance.
    CREATE TABLE IF NOT EXISTS list_books (
      list_id       TEXT NOT NULL,
      book_id       TEXT NOT NULL,
      first_seen    TEXT NOT NULL,
      last_seen     TEXT NOT NULL,
      gone_at       TEXT,
      votes         INTEGER,
      score         INTEGER,
      position      INTEGER,
      reported_rank INTEGER,
      PRIMARY KEY (list_id, book_id)
    );
    CREATE INDEX IF NOT EXISTS idx_list_books_active_book
      ON list_books(book_id) WHERE gone_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_list_books_votes_by_book
      ON list_books(book_id, votes) WHERE gone_at IS NULL AND votes IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_list_books_score_by_book
      ON list_books(book_id, score) WHERE gone_at IS NULL AND score IS NOT NULL;

    -- Per-list header metadata, read from the right-hand sidebar on page 1 of
    -- EVERY list read (partial crawls included), unlike list_scrapes which only
    -- gets a row when a crawl completes. Counts track the latest read; the
    -- creation date and creator are immutable and only fill in. last_seen is
    -- every observation; last_changed/num_changed only move when one of the
    -- tracked metadata values (books, voters, likes, created, creator) differs.
    -- Operational flags (meta_missing/is_static) and the first observation do
    -- not count.
    CREATE TABLE IF NOT EXISTS list_meta (
      list_id      TEXT PRIMARY KEY,
      num_books    INTEGER,
      num_voters   INTEGER,
      created_at   TEXT,
      -- Raw header date as Goodreads rendered it ("May 1st, 2013", or a
      -- year-less "January 17th" for current-year lists); created_at assumes
      -- the current year in that case, so this preserves the evidence.
      created_at_raw TEXT,
      creator_id   TEXT,
      creator_name TEXT,
      num_likes    INTEGER,
      -- 1 when a read found no parseable header metadata (e.g. dead/deleted page
      -- or a list with no sidebar meta), so backfill can stop re-queueing it.
      meta_missing INTEGER NOT NULL DEFAULT 0,
      -- 1 when the page states "This is a static list." (Goodreads marks some
      -- lists as static; these often have no voter/like sidebar metadata).
      is_static    INTEGER NOT NULL DEFAULT 0,
      -- Change ledger for the report-facing header fields only. Seeded to 0/NULL
      -- on first sight; bumped only when books/voters/likes/created/creator change.
      num_changed  INTEGER NOT NULL DEFAULT 0,
      last_changed TEXT,
      first_seen   TEXT NOT NULL,
      last_seen    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tag_tail_scrapes (
      tag_name TEXT PRIMARY KEY,
      last_scraped TEXT NOT NULL,
      last_page_seen INTEGER,
      books_added INTEGER,
      authors_added INTEGER
    );

    CREATE TABLE IF NOT EXISTS tag_tail_monitor_state (
      id TEXT PRIMARY KEY,
      run_started_at TEXT NOT NULL,
      run_completed INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS popular_by_date_book (
      page_key TEXT NOT NULL,
      book_id TEXT NOT NULL,
      rank INTEGER,
      title TEXT,
      work_id TEXT,
      stats_ratings INTEGER,
      stats_reviews INTEGER,
      stats_avg REAL,
      scraped_at TEXT NOT NULL,
      PRIMARY KEY (page_key, book_id)
    );

    CREATE TABLE IF NOT EXISTS browser_scrape (
      book_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      http INTEGER,
      bytes INTEGER,
      elapsed_ms INTEGER,
      scraped_at TEXT NOT NULL,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS book_page (
      book_id TEXT PRIMARY KEY,
      publisher TEXT,
      isbn13 TEXT,
      isbn10 TEXT,
      asin TEXT,
      format TEXT,
      language TEXT,
      description TEXT,
      series TEXT,
      reviews_count TEXT,
      ratings_dist TEXT,
      ratings_mean REAL,
      ratings_median INTEGER,
      ratings_mode INTEGER,
      ratings_variance REAL,
      ratings_stddev REAL,
      ratings_skewness REAL,
      ratings_kurtosis REAL,
      ratings_total INTEGER,
      currently_reading INTEGER,
      to_read INTEGER,
      editions_count INTEGER,
      scraped_at TEXT NOT NULL,
      first_seen TEXT
    );

    CREATE TABLE IF NOT EXISTS author_sitemap_files (
      shard_id            INTEGER PRIMARY KEY,
      url                 TEXT NOT NULL,
      index_lastmod       TEXT,
      etag                TEXT,
      last_modified       TEXT,
      sha256              TEXT,
      bytes_compressed    INTEGER,
      bytes_uncompressed  INTEGER,
      http_status         INTEGER,
      duration_ms         INTEGER,
      entries             INTEGER,
      lastmod_min         TEXT,
      lastmod_max         TEXT,
      new_ids             INTEGER,
      changed_ids         INTEGER,
      unchanged_ids       INTEGER,
      unknown_ids         INTEGER,
      error_skipped_ids   INTEGER,
      back_catalog_scraped INTEGER,
      recent_scraped      INTEGER,
      skipped_recent      INTEGER,
      skipped_unchanged   INTEGER,
      failed_ids          INTEGER,
      preview_at          TEXT,
      fetched_at          TEXT,
      parsed_at           TEXT,
      processed_at        TEXT,
      status              TEXT NOT NULL DEFAULT 'pending',
      error               TEXT
    );

    CREATE TABLE IF NOT EXISTS author_sitemap_candidates (
      author_id       TEXT PRIMARY KEY,
      shard_id        INTEGER NOT NULL,
      slug            TEXT,
      sitemap_lastmod TEXT,
      reason          TEXT NOT NULL,
      scrape_kind     TEXT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'pending',
      not_before      TEXT,
      attempts        INTEGER NOT NULL DEFAULT 0,
      first_seen      TEXT NOT NULL,
      last_attempt    TEXT,
      last_error      TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_author_sitemap_candidates_ready
      ON author_sitemap_candidates(status, not_before, sitemap_lastmod DESC);
    CREATE INDEX IF NOT EXISTS idx_author_sitemap_candidates_shard
      ON author_sitemap_candidates(shard_id);

    CREATE TABLE IF NOT EXISTS list_sitemap_files (
      shard_id            INTEGER PRIMARY KEY,
      url                 TEXT NOT NULL,
      index_lastmod       TEXT,
      -- DATE(index_lastmod): which sitemap generation this shard belongs to.
      -- Derived from the index, never from pass_completed_at.
      snapshot_date       TEXT,
      etag                TEXT,
      last_modified       TEXT,
      sha256              TEXT,
      bytes_compressed    INTEGER,
      bytes_uncompressed  INTEGER,
      http_status         INTEGER,
      duration_ms         INTEGER,
      entries             INTEGER,
      lastmod_min         TEXT,
      lastmod_max         TEXT,
      cursor_list_id      TEXT,
      cursor_index        INTEGER,
      processed_entries   INTEGER NOT NULL DEFAULT 0,
      new_ids             INTEGER NOT NULL DEFAULT 0,
      stale_ids           INTEGER NOT NULL DEFAULT 0,
      recent_ids          INTEGER NOT NULL DEFAULT 0,
      unchanged_ids       INTEGER NOT NULL DEFAULT 0,
      unknown_ids         INTEGER NOT NULL DEFAULT 0,
      scraped             INTEGER NOT NULL DEFAULT 0,
      failed              INTEGER NOT NULL DEFAULT 0,
      gone_ids            INTEGER NOT NULL DEFAULT 0,
      capped_ids          INTEGER NOT NULL DEFAULT 0,
      pass_started_at     TEXT,
      pass_completed_at   TEXT,
      fetched_at          TEXT,
      parsed_at           TEXT,
      status              TEXT NOT NULL DEFAULT 'pending',
      error               TEXT
    );

    -- One row per sitemap generation, keyed by DATE(index_lastmod). A snapshot
    -- is complete only once every shard discovered for that date is done.
    CREATE TABLE IF NOT EXISTS list_sitemap_snapshots (
      snapshot_date TEXT PRIMARY KEY,
      shard_count   INTEGER NOT NULL,
      entries       INTEGER,
      first_seen_at TEXT NOT NULL,
      completed_at  TEXT,
      status        TEXT NOT NULL DEFAULT 'in_progress'
    );

    -- Per-list sitemap membership. Exported (unlike the operational check
    -- ledgers) so a sanitized restore can still produce the gap report.
    CREATE TABLE IF NOT EXISTS list_sitemap_lists (
      list_id              TEXT PRIMARY KEY,
      first_sitemap_date   TEXT NOT NULL,
      last_sitemap_date    TEXT NOT NULL,
      last_sitemap_lastmod TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_list_sitemap_lists_last_date
      ON list_sitemap_lists(last_sitemap_date);

    -- Latest check outcome per list: drives the checker queue and the
    -- report's Last verified column.
    CREATE TABLE IF NOT EXISTS list_checks (
      list_id          TEXT PRIMARY KEY,
      checked_at       TEXT NOT NULL,
      source           TEXT NOT NULL,
      outcome          TEXT NOT NULL,
      http_status      INTEGER,
      error            TEXT,
      last_verified_at TEXT
    );

    -- Append-only outcomes so the report can count failures in a trailing
    -- window exactly. Writes are paced (1-3 s apart), so volume stays small.
    CREATE TABLE IF NOT EXISTS list_check_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      list_id     TEXT NOT NULL,
      checked_at  TEXT NOT NULL,
      source      TEXT NOT NULL,
      outcome     TEXT NOT NULL,
      http_status INTEGER,
      error       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_list_check_events_list_time
      ON list_check_events(list_id, checked_at);
    -- Makes an event replay idempotent after a lock-retry or aborted run.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_list_check_events_dedupe
      ON list_check_events(list_id, checked_at, source);

  `);

  // Indexes are built after the tables (and can be the slow part on a large DB),
  // so create them one at a time and announce any that are missing — a fresh or
  // long-unmaintained DB can otherwise sit silently for minutes building an
  // index while the command looks hung.
  ensureIndexes(db);

  // Migrations for databases created before a column existed.
  const bookCols = db.prepare('PRAGMA table_info(books)').all() as any[];
  if (!bookCols.some((c: any) => c.name === 'work_id')) {
    db.exec('ALTER TABLE books ADD COLUMN work_id TEXT');
  }
  const bookPageCols = db.prepare('PRAGMA table_info(book_page)').all() as any[];
  if (!bookPageCols.some((c: any) => c.name === 'ratings_mean')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_mean REAL');
  }
  if (!bookPageCols.some((c: any) => c.name === 'ratings_median')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_median INTEGER');
  }
  if (!bookPageCols.some((c: any) => c.name === 'ratings_mode')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_mode INTEGER');
  }
  if (!bookPageCols.some((c: any) => c.name === 'ratings_variance')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_variance REAL');
  }
  if (!bookPageCols.some((c: any) => c.name === 'ratings_stddev')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_stddev REAL');
  }
  if (!bookPageCols.some((c: any) => c.name === 'ratings_skewness')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_skewness REAL');
  }
  if (!bookPageCols.some((c: any) => c.name === 'ratings_kurtosis')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_kurtosis REAL');
  }
  if (!bookPageCols.some((c: any) => c.name === 'ratings_total')) {
    db.exec('ALTER TABLE book_page ADD COLUMN ratings_total INTEGER');
  }
  if (!bookPageCols.some((c: any) => c.name === 'first_seen')) {
    // Capture when we first scraped a book page. Existing rows predate the
    // column; backfill from scraped_at (the only timestamp we have).
    db.exec('ALTER TABLE book_page ADD COLUMN first_seen TEXT');
    db.exec(`
      UPDATE book_page
      SET first_seen = scraped_at
      WHERE first_seen IS NULL AND scraped_at IS NOT NULL
    `);
  }
  const authorCols = db.prepare('PRAGMA table_info(authors)').all() as any[];
  if (!authorCols.some((c: any) => c.name === 'catalog_pages')) {
    db.exec('ALTER TABLE authors ADD COLUMN catalog_pages INTEGER');
  }
  if (!authorCols.some((c: any) => c.name === 'first_seen')) {
    // Capture when we first saw an author. Existing rows predate the column,
    // so backfill them with the day before their last_seen as a close proxy.
    db.exec('ALTER TABLE authors ADD COLUMN first_seen TEXT');
    db.exec(`
      UPDATE authors
      SET first_seen = strftime('%Y-%m-%dT%H:%M:%S', datetime(last_seen, '-1 day'))
      WHERE first_seen IS NULL AND last_seen IS NOT NULL
    `);
  }
  if (!authorCols.some((c: any) => c.name === 'ratings_rate')) {
    // Per-day ratings growth, computed when a stats scrape sees ratings
    // increase. NULL until an author has TWO stats observations (a minted
    // author's first scrape only establishes a baseline).
    db.exec('ALTER TABLE authors ADD COLUMN ratings_rate REAL');
  }
  if (!authorCols.some((c: any) => c.name === 'source')) {
    db.exec('ALTER TABLE authors ADD COLUMN source TEXT');
  }
  const tagCols = db.prepare('PRAGMA table_info(tag_books)').all() as any[];
  if (!tagCols.some((c: any) => c.name === 'shelved')) {
    db.exec('ALTER TABLE tag_books ADD COLUMN shelved INTEGER');
  }
  const listScrapeCols = db.prepare('PRAGMA table_info(list_scrapes)').all() as any[];
  if (!listScrapeCols.some((c: any) => c.name === 'num_scraped')) {
    db.exec('ALTER TABLE list_scrapes ADD COLUMN num_scraped INTEGER');
  }
  if (!listScrapeCols.some((c: any) => c.name === 'last_reconciled_at')) {
    db.exec('ALTER TABLE list_scrapes ADD COLUMN last_reconciled_at TEXT');
  }
  if (!listScrapeCols.some((c: any) => c.name === 'reachable_capped')) {
    db.exec('ALTER TABLE list_scrapes ADD COLUMN reachable_capped INTEGER NOT NULL DEFAULT 0');
  }
  const listMetaCols = db.prepare('PRAGMA table_info(list_meta)').all() as any[];
  if (!listMetaCols.some((c: any) => c.name === 'created_at_raw')) {
    db.exec('ALTER TABLE list_meta ADD COLUMN created_at_raw TEXT');
  }
  if (!listMetaCols.some((c: any) => c.name === 'meta_missing')) {
    db.exec('ALTER TABLE list_meta ADD COLUMN meta_missing INTEGER NOT NULL DEFAULT 0');
  }
  if (!listMetaCols.some((c: any) => c.name === 'is_static')) {
    db.exec('ALTER TABLE list_meta ADD COLUMN is_static INTEGER NOT NULL DEFAULT 0');
  }
  if (!listMetaCols.some((c: any) => c.name === 'num_changed')) {
    db.exec('ALTER TABLE list_meta ADD COLUMN num_changed INTEGER NOT NULL DEFAULT 0');
  }
  if (!listMetaCols.some((c: any) => c.name === 'last_changed')) {
    db.exec('ALTER TABLE list_meta ADD COLUMN last_changed TEXT');
  }
  const listSitemapFileCols = db.prepare('PRAGMA table_info(list_sitemap_files)').all() as any[];
  if (!listSitemapFileCols.some((c: any) => c.name === 'snapshot_date')) {
    db.exec('ALTER TABLE list_sitemap_files ADD COLUMN snapshot_date TEXT');
    db.exec(`
      UPDATE list_sitemap_files
      SET snapshot_date = substr(index_lastmod, 1, 10)
      WHERE index_lastmod IS NOT NULL
    `);
  }
  // One-time seed of the snapshot ledger from shard rows that predate it.
  const snapshotCount = (db.prepare('SELECT COUNT(*) AS c FROM list_sitemap_snapshots').get() as any).c;
  if (snapshotCount === 0) {
    db.exec(`
      INSERT INTO list_sitemap_snapshots
        (snapshot_date, shard_count, entries, first_seen_at, completed_at, status)
      SELECT snapshot_date,
             COUNT(*),
             SUM(entries),
             MIN(COALESCE(pass_started_at, fetched_at, parsed_at, datetime('now'))),
             CASE WHEN SUM(CASE WHEN status != 'done' THEN 1 ELSE 0 END) = 0
                  THEN MAX(pass_completed_at) ELSE NULL END,
             CASE WHEN SUM(CASE WHEN status != 'done' THEN 1 ELSE 0 END) = 0
                  THEN 'done' ELSE 'in_progress' END
      FROM list_sitemap_files
      WHERE snapshot_date IS NOT NULL
      GROUP BY snapshot_date
    `);
  }
  if (!listScrapeCols.some((c: any) => c.name === 'num_books_scraped')) {
    // num_scraped briefly meant "books in the last crawl". Move those values to
    // num_books_scraped, then make num_scraped a completed-scrape counter
    // (we can only prove 1 vs 2+ for existing rows, so re-scraped gets 2).
    db.exec('ALTER TABLE list_scrapes ADD COLUMN num_books_scraped INTEGER');
    if (listScrapeCols.some((c: any) => c.name === 'num_scraped')) {
      db.exec('UPDATE list_scrapes SET num_books_scraped = num_scraped WHERE num_scraped IS NOT NULL');
    }
    db.exec(`
      UPDATE list_scrapes
      SET num_scraped = CASE WHEN first_scraped != last_scraped THEN 2 ELSE 1 END
    `);
  }
  const booksCols = db.prepare('PRAGMA table_info(books)').all() as any[];
  if (!booksCols.some((c: any) => c.name === 'first_seen')) {
    // Capture when we first added a book. Existing rows predate the column,
    // so backfill them with the day before their last_updated as a close proxy.
    db.exec('ALTER TABLE books ADD COLUMN first_seen TEXT');
    db.exec(`
      UPDATE books
      SET first_seen = strftime('%Y-%m-%dT%H:%M:%S', datetime(last_updated, '-1 day'))
      WHERE first_seen IS NULL AND last_updated IS NOT NULL
    `);
  }
  const repCols = db.prepare('PRAGMA table_info(books)').all() as any[];
  if (!repCols.some((c: any) => c.name === 'is_work_rep')) {
    // Materialize the de-duplicated "representative edition" of each work: one
    // row per distinct work_id (the highest-ratings edition, lowest id on ties)
    // so queries can count each work exactly once without DISTINCT work_id.
    db.exec('ALTER TABLE books ADD COLUMN is_work_rep INTEGER NOT NULL DEFAULT 0');
    recomputeWorkReps(db);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_books_is_work_rep ON books(is_work_rep) WHERE is_work_rep = 1');

  // One-time backfill: probable page counts for tags that were scraped before
  // scrapeShelfBooks began persisting the shelf's real last page.
  const tagStatsEmpty = (db.prepare('SELECT COUNT(*) AS c FROM tag_stats').get() as any).c === 0;
  if (tagStatsEmpty) {
    db.exec(TAG_PAGE_ESTIMATE_BACKFILL_SQL);
  }

  reconcileListTagsXref(db);
}

// ── list_tags xref unification ─────────────────────────────────────
// list_tags is the ONE list↔tag xref: sidebar tags (from_sidebar) and
// directory-walk membership (from_directory) land in the same rows. This
// reconciler makes legacy data converge there, idempotently, on every startup:
//   1. add the provenance columns to a pre-unification DB;
//   2. stamp rows old code wrote (both flags 0) as sidebar — safe because new
//      code always sets at least one flag, and old code only ever wrote
//      sidebar tags;
//   3. while the legacy list_tag_walks table still exists (old crawlers are
//      live), mirror its membership rows into list_tags and seed/refresh the
//      tag-level walk history from them.
// No-op on a fresh/test DB and after the legacy table is dropped.
export function reconcileListTagsXref(db: Database.Database = getDb()): void {
  const cols = db.prepare('PRAGMA table_info(list_tags)').all() as any[];
  if (!cols.some((c: any) => c.name === 'from_sidebar')) {
    db.exec('ALTER TABLE list_tags ADD COLUMN from_sidebar INTEGER NOT NULL DEFAULT 0');
    db.exec('ALTER TABLE list_tags ADD COLUMN from_directory INTEGER NOT NULL DEFAULT 0');
  }

  db.prepare(`
    UPDATE list_tags SET from_sidebar = 1
    WHERE from_sidebar = 0 AND from_directory = 0
  `).run();

  const legacy = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='list_tag_walks'",
  ).get();
  if (!legacy) return;

  // Membership: each legacy (tag, list) row said "this list was reached through
  // this directory tag" — exactly a from_directory sighting. first/last_seen
  // span both routes, so widen them rather than overwrite.
  db.prepare(`
    INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory)
    SELECT list_id, LOWER(tag_name), walked_at, walked_at, 0, 1
    FROM list_tag_walks
    WHERE list_id <> ''
    ON CONFLICT(list_id, tag_name) DO UPDATE SET
      first_seen = MIN(list_tags.first_seen, excluded.first_seen),
      last_seen = MAX(list_tags.last_seen, excluded.last_seen),
      from_directory = 1
  `).run();

  // History: one row per walked tag. Legacy rows carry one walked_at per
  // (tag, list) — crawl-time stamps, later overwritten by re-walks — so
  // counting DISTINCT timestamps invents hundreds of "walks" per tag. Count
  // distinct DAYS instead: one walk's rows land within minutes, a re-walk on
  // another day adds one. (Still a best-effort seed: MAX keeps a higher count
  // already established by new-code walks, which increment by 1 each.)
  // num_lists: how many distinct lists the walk yielded; NULL when the legacy
  // rows are membership-unknown placeholders only. On conflict take the larger
  // of the two known enumerations and only fall back when one side is NULL —
  // a partial legacy mirror must not clobber a complete new-code count.
  db.prepare(`
    INSERT INTO list_tag_walk_history (tag_name, first_walked, last_walked, num_walks, num_lists)
    SELECT LOWER(tag_name), MIN(walked_at), MAX(walked_at),
           MAX(COUNT(DISTINCT date(walked_at)), 1),
           NULLIF(COUNT(DISTINCT CASE WHEN list_id <> '' THEN list_id END), 0)
    FROM list_tag_walks
    GROUP BY LOWER(tag_name)
    ON CONFLICT(tag_name) DO UPDATE SET
      first_walked = MIN(list_tag_walk_history.first_walked, excluded.first_walked),
      last_walked = MAX(list_tag_walk_history.last_walked, excluded.last_walked),
      num_walks = MAX(list_tag_walk_history.num_walks, excluded.num_walks),
      num_lists = CASE
        WHEN excluded.num_lists IS NULL THEN list_tag_walk_history.num_lists
        WHEN list_tag_walk_history.num_lists IS NULL THEN excluded.num_lists
        ELSE MAX(list_tag_walk_history.num_lists, excluded.num_lists)
      END
  `).run();
}

// ── Work-representative de-dup (books.is_work_rep) ──────────────────
// books has one row per edition; editions share work_id. is_work_rep marks the
// single "representative" row of each distinct work (highest ratings, lowest
// id on tie) so consumers can count each work exactly once. Rows without a
// work_id never become representatives. Derived data: a full recompute is
// cheap (one UPDATE over the table), and the single-work variant keeps the
// live upsert paths fresh without touching other works' rows.

// Recompute is_work_rep for the whole table (migration backfill, offline
// imports). Single UPDATE, no transaction.
export function recomputeWorkReps(db: Database.Database = getDb()): void {
  db.prepare(`
    UPDATE books
    SET is_work_rep = CASE WHEN id IN (
      SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY work_id
          ORDER BY ratings DESC, CAST(id AS INTEGER) ASC
        ) AS rn
        FROM books
        WHERE work_id IS NOT NULL AND work_id != ''
      )
      WHERE rn = 1
    ) THEN 1 ELSE 0 END
  `).run();
}

const REFRESH_WORK_REP_SQL = `
  UPDATE books
  SET is_work_rep = (id = (
    SELECT b2.id FROM books b2
    WHERE b2.work_id = @workId
    ORDER BY b2.ratings DESC, CAST(b2.id AS INTEGER) ASC
    LIMIT 1
  ))
  WHERE work_id = @workId AND work_id IS NOT NULL AND work_id != ''
`;

// Keep one work's representative flag current after a book row for that work
// is inserted or updated. Idempotent, indexed by work_id, single statement.
export function refreshWorkRep(db: Database.Database = getDb(), workId: string): void {
  if (!workId) return;
  db.prepare(REFRESH_WORK_REP_SQL).run({ workId });
}

export function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}
