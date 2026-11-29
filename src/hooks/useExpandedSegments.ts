import { useEffect, useState } from 'react';

const expandedKey = (conversationId: string) => `branchmap:expanded:${conversationId}`;

/**
 * Which segment nodes of the map are open. Everything starts collapsed; the
 * state is kept per chat in chrome.storage.local.
 */
export const useExpandedSegments = (conversationId?: string) => {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setExpanded(new Set());
    setReady(false);
    if (!conversationId) return;
    let cancelled = false;
    const key = expandedKey(conversationId);
    chrome.storage.local.get(key)
      .then((result) => {
        if (!cancelled && Array.isArray(result[key])) setExpanded(new Set(result[key]));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  const save = (next: Set<string>) => {
    setExpanded(next);
    if (conversationId) {
      chrome.storage.local.set({ [expandedKey(conversationId)]: [...next] }).catch(() => undefined);
    }
  };

  const toggle = (id: string) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save(next);
  };

  const setAll = (ids: string[]) => save(new Set(ids));

  return { expanded, ready, toggle, setAll };
};
