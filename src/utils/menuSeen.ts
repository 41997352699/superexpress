import { useEffect, useMemo, useState } from 'react';
import type { ChatThread } from '../types';

const MAX_TOKENS_PER_SECTION = 500;

function readStorageJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorageJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

export function useSeenTokenCounts<K extends string>(
  storageKey: string,
  activeKey: K,
  sectionTokens: Partial<Record<K, string[]>>
): Record<K, number> {
  const [seenMap, setSeenMap] = useState<Record<string, string[]>>(() =>
    readStorageJson<Record<string, string[]>>(storageKey, {})
  );

  // Reload stored state if user/storageKey changes
  useEffect(() => {
    setSeenMap(readStorageJson<Record<string, string[]>>(storageKey, {}));
  }, [storageKey]);

  const activeTokens = sectionTokens[activeKey] || [];
  const activeTokensSignature = activeTokens.join('|');

  // Whenever the user views activeKey (or new items arrive while activeKey is open),
  // mark all current tokens in activeKey as seen and persist to localStorage.
  useEffect(() => {
    const currentTokens = sectionTokens[activeKey];
    if (!currentTokens || currentTokens.length === 0) return;

    setSeenMap((prev) => {
      const existing = prev[activeKey] || [];
      const existingSet = new Set(existing);
      let changed = false;
      const merged = [...existing];
      for (const token of currentTokens) {
        if (!existingSet.has(token)) {
          existingSet.add(token);
          merged.push(token);
          changed = true;
        }
      }
      if (!changed) return prev;

      const trimmed =
        merged.length > MAX_TOKENS_PER_SECTION
          ? Array.from(new Set([...merged.slice(-MAX_TOKENS_PER_SECTION), ...currentTokens])).slice(
              -MAX_TOKENS_PER_SECTION
            )
          : merged;

      const next = { ...prev, [activeKey]: trimmed };
      writeStorageJson(storageKey, next);
      return next;
    });
  }, [storageKey, activeKey, activeTokensSignature]);

  return useMemo(() => {
    const counts = {} as Record<K, number>;
    for (const key of Object.keys(sectionTokens) as K[]) {
      if (key === activeKey) {
        counts[key] = 0;
        continue;
      }
      const tokens = sectionTokens[key] || [];
      if (tokens.length === 0) {
        counts[key] = 0;
        continue;
      }
      const seenSet = new Set(seenMap[key] || []);
      let unseen = 0;
      for (const token of tokens) {
        if (!seenSet.has(token)) unseen += 1;
      }
      counts[key] = unseen;
    }
    return counts;
  }, [sectionTokens, seenMap, activeKey]);
}

interface SeenChatThreadEntry {
  unreadCount: number;
  lastMessageAt: string | null;
}

export function useChatMenuBadgeCount(
  storageKey: string,
  isChatOpen: boolean,
  threads: ChatThread[]
): number {
  const [seenChatMap, setSeenChatMap] = useState<Record<string, SeenChatThreadEntry>>(() =>
    readStorageJson<Record<string, SeenChatThreadEntry>>(storageKey, {})
  );

  useEffect(() => {
    setSeenChatMap(readStorageJson<Record<string, SeenChatThreadEntry>>(storageKey, {}));
  }, [storageKey]);

  const threadsSignature = threads
    .map((t) => `${t.thread_key}:${t.unread_count}:${t.last_message_at || ''}`)
    .join('|');

  useEffect(() => {
    setSeenChatMap((prev) => {
      let changed = false;
      const next: Record<string, SeenChatThreadEntry> = { ...prev };

      // Reset entries for threads that have been fully read on the server
      for (const t of threads) {
        if (t.unread_count <= 0 && next[t.thread_key]) {
          delete next[t.thread_key];
          changed = true;
        }
      }

      // When CHAT is currently open, mark all currently unread counts as seen for the menu badge
      if (isChatOpen) {
        for (const t of threads) {
          if (t.unread_count > 0) {
            const cur = next[t.thread_key];
            const lastAt = t.last_message_at || null;
            if (!cur || cur.unreadCount !== t.unread_count || cur.lastMessageAt !== lastAt) {
              next[t.thread_key] = {
                unreadCount: t.unread_count,
                lastMessageAt: lastAt,
              };
              changed = true;
            }
          }
        }
      }

      if (!changed) return prev;
      writeStorageJson(storageKey, next);
      return next;
    });
  }, [storageKey, isChatOpen, threadsSignature]);

  return useMemo(() => {
    if (isChatOpen) return 0;
    let total = 0;
    for (const t of threads) {
      if (t.unread_count <= 0) continue;
      const seen = seenChatMap[t.thread_key];
      if (!seen) {
        total += t.unread_count;
      } else if (
        t.last_message_at === seen.lastMessageAt &&
        t.unread_count <= seen.unreadCount
      ) {
        continue;
      } else if (t.unread_count > seen.unreadCount) {
        total += t.unread_count - seen.unreadCount;
      } else {
        total += t.unread_count;
      }
    }
    return total;
  }, [isChatOpen, threads, seenChatMap]);
}
