import { useCallback, useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { AssistantFilters, AssistantReply } from '@threadkart/shared';
import { api, ApiError } from '../../lib/api';

export type ChatMessage =
  | { id: string; role: 'user'; text: string }
  | { id: string; role: 'assistant'; reply: AssistantReply }
  | { id: string; role: 'error'; text: string; retry: string };

const KEY = 'tk_assistant_v2';
const MAX_KEPT = 30;

/**
 * Fills in anything a reply might be missing: replies saved by an older version of the app (or sent
 * by an older API) must never crash the chat.
 */
export function normalizeReply(r: Partial<AssistantReply> & { text?: string }): AssistantReply {
  return {
    intent: r.intent ?? 'search',
    text: typeof r.text === 'string' ? r.text : '',
    mode: r.mode ?? 'basic',
    notice: r.notice ?? null,
    refs: r.refs ?? {},
    products: Array.isArray(r.products) ? r.products : [],
    sources: Array.isArray(r.sources) ? r.sources : [],
    followUps: Array.isArray(r.followUps) ? r.followUps : [],
    actions: Array.isArray(r.actions) ? r.actions : [],
    filters: (r.filters ?? {}) as AssistantFilters,
    relaxed: Array.isArray(r.relaxed) ? r.relaxed : [],
    total: r.total ?? 0,
    searchUrl: r.searchUrl ?? null,
    searchEventId: r.searchEventId ?? null,
  };
}

/** Conversation lives in sessionStorage only (this tab); nothing is stored on the server. */
function load(): ChatMessage[] {
  try {
    sessionStorage.removeItem('tk_assistant_v1'); // saved by an older version
    const raw = sessionStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as ChatMessage[]) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m) => m && typeof m === 'object' && 'role' in m)
      .map((m) => (m.role === 'assistant' ? { ...m, reply: normalizeReply(m.reply ?? {}) } : m));
  } catch {
    return [];
  }
}

const uid = () => Math.random().toString(36).slice(2, 10);

export function useConversation() {
  const [messages, setMessages] = useState<ChatMessage[]>(load);

  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(messages.slice(-MAX_KEPT)));
    } catch {
      /* storage full or disabled: the chat still works in memory */
    }
  }, [messages]);

  const lastReply = [...messages].reverse().find((m): m is Extract<ChatMessage, { role: 'assistant' }> => m.role === 'assistant')?.reply;

  const send = useMutation({
    mutationFn: async (text: string) => {
      const history = messages
        .filter((m) => m.role !== 'error')
        .slice(-8)
        .map((m) => (m.role === 'user' ? { role: 'user' as const, content: m.text } : { role: 'assistant' as const, content: (m as Extract<ChatMessage, { role: 'assistant' }>).reply.text.slice(0, 1000) }));
      const previous: AssistantFilters | null = lastReply?.intent === 'search' ? lastReply.filters : null;
      const previousPrices = lastReply?.products.map((p) => p.priceMin).slice(0, 20) ?? [];
      return normalizeReply(await api<AssistantReply>('/assistant/chat', { method: 'POST', body: { message: text, history, previous, previousPrices } }));
    },
  });

  const ask = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t || send.isPending) return;
      setMessages((m) => [...m.filter((x) => x.role !== 'error'), { id: uid(), role: 'user', text: t }]);
      send.mutate(t, {
        onSuccess: (reply) => setMessages((m) => [...m, { id: uid(), role: 'assistant', reply }]),
        onError: (err) => {
          const msg = err instanceof ApiError && err.status === 429 ? 'You’ve sent a lot of messages. Please wait a few minutes and try again.' : (err as Error).message;
          setMessages((m) => [...m, { id: uid(), role: 'error', text: msg, retry: t }]);
        },
      });
    },
    [send],
  );

  const retry = (text: string) => {
    setMessages((m) => m.filter((x) => !(x.role === 'error') && !(x.role === 'user' && x === m.at(-2) && x.text === text)));
    ask(text);
  };

  const clear = () => setMessages([]);
  return { messages, ask, retry, clear, pending: send.isPending };
}
