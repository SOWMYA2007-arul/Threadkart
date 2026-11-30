import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export const MAX_COMPARE = 4;

interface CompareItem {
  id: string;
  name: string;
  image: string | null;
}

interface CompareState {
  items: CompareItem[];
  toggle: (item: CompareItem) => 'added' | 'removed' | 'full';
  remove: (id: string) => void;
  clear: () => void;
}

/** Compare tray. Only product ids/names, kept in this browser (no account needed). */
export const useCompareStore = create<CompareState>()(
  persist(
    (set, get) => ({
      items: [],
      toggle: (item) => {
        const { items } = get();
        if (items.some((i) => i.id === item.id)) {
          set({ items: items.filter((i) => i.id !== item.id) });
          return 'removed';
        }
        if (items.length >= MAX_COMPARE) return 'full';
        set({ items: [...items, item] });
        return 'added';
      },
      remove: (id) => set({ items: get().items.filter((i) => i.id !== id) }),
      clear: () => set({ items: [] }),
    }),
    {
      name: 'tk-compare',
      // Storage can be unavailable (private mode / sandboxed frames): fall back to memory.
      storage: createJSONStorage(() => {
        try {
          window.localStorage.setItem('tk-probe', '1');
          window.localStorage.removeItem('tk-probe');
          return window.localStorage;
        } catch {
          const mem = new Map<string, string>();
          return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) };
        }
      }),
    },
  ),
);

/**
 * Categories the visitor has just browsed in THIS tab (sessionStorage, never sent to
 * the server except as a Discover `exclude` hint). Used only to point the spotlight
 * somewhere new; this is the opposite of a personalisation profile.
 */
const KEY = 'tk-recent-categories';
export function rememberCategory(topSlug: string) {
  try {
    const list = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as string[];
    sessionStorage.setItem(KEY, JSON.stringify([topSlug, ...list.filter((s) => s !== topSlug)].slice(0, 3)));
  } catch {
    /* storage unavailable: nothing to remember */
  }
}
export function recentCategories(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}
