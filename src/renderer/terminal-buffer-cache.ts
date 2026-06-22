/**
 * Cache for xterm buffer content across React unmount/remount cycles
 * (float↔dock move, grid rebuild, workspace switch), so the new TerminalPanel
 * can restore the disposed terminal's buffer and modes.
 *
 * Entries live until the pane remounts (popped on restore), are overwritten by
 * a newer save, or the pane is genuinely closed (dropTerminalBuffer). NOT
 * time-expired: a switched-away pane can stay hidden for minutes/hours, and a
 * short TTL was the root cause of the dead-scrollbar-after-switch bug.
 * Content is capped at MAX_SERIALIZED_BYTES; memory is bounded by the count of
 * live, currently-unmounted panes.
 */

// Safety-net TTL. 0 (default) = no expiry. A positive value re-enables
// time-based expiry (tests).
const DEFAULT_EXPIRY_MS = 0;
const MAX_SERIALIZED_BYTES = 2 * 1024 * 1024; // 2 MB

let expiryMs = DEFAULT_EXPIRY_MS;

/** Override the TTL for buffer cache entries (ms). 0 disables expiry. */
export function setBufferCacheExpiry(ms: number): void {
  expiryMs = ms;
}

interface BufferSnapshot {
  serialized: string;
  cols: number;
  rows: number;
  savedAt: number;
  // Mouse state at save time. SerializeAddon doesn't reliably restore the
  // tracking protocol or SGR encoding, so we replay both on restore (fixes
  // dead-scroll-after-switch for Copilot CLI / Claude Code).
  mouseTracking?: string;
  mouseEncoding?: string;
}

const cache = new Map<string, BufferSnapshot>();
// Per-id expiry timers, tracked separately so a re-save can cancel the prior
// timer before it deletes the fresher snapshot.
const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearExpiryTimer(id: string): void {
  const t = expiryTimers.get(id);
  if (t) {
    clearTimeout(t);
    expiryTimers.delete(id);
  }
}

export function saveTerminalBuffer(id: string, serialized: string, cols: number, rows: number, mouseTracking?: string, mouseEncoding?: string): void {
  if (serialized.length > MAX_SERIALIZED_BYTES) {
    // Too large — skip rather than hog memory
    return;
  }
  clearExpiryTimer(id);
  cache.set(id, { serialized, cols, rows, savedAt: Date.now(), mouseTracking, mouseEncoding });
  if (expiryMs > 0) {
    expiryTimers.set(id, setTimeout(() => {
      cache.delete(id);
      expiryTimers.delete(id);
    }, expiryMs));
  }
}

/**
 * Drop a pane's cached buffer. Call only on genuine close - NOT on a plain
 * unmount (workspace switch / layout reshape), where the snapshot must survive
 * for the remount.
 */
export function dropTerminalBuffer(id: string): void {
  clearExpiryTimer(id);
  cache.delete(id);
  mountedOnce.delete(id);
}

export function popTerminalBuffer(id: string): BufferSnapshot | undefined {
  const entry = cache.get(id);
  if (!entry) return undefined;
  cache.delete(id);
  clearExpiryTimer(id);
  // Stale-check only when a TTL is configured (tests); default keeps entries
  // until restore/overwrite/close.
  if (expiryMs > 0 && Date.now() - entry.savedAt > expiryMs) return undefined;
  return entry;
}

// Ids that have mounted at least once this renderer process - lets a remount
// be told apart from a first mount (the cache is empty for both).
const mountedOnce = new Set<string>();

/** Record that a terminal mounted; returns true if it had mounted before. */
export function markMountedReturningSeen(id: string): boolean {
  const seen = mountedOnce.has(id);
  mountedOnce.add(id);
  return seen;
}

