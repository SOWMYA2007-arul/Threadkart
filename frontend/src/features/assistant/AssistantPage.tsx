import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { Alert } from '../../components/ui/Feedback';
import { api } from '../../lib/api';
import { Chat } from './Chat';

export const useAssistantStatus = () =>
  useQuery({ queryKey: ['assistant-status'], queryFn: () => api<{ available: boolean; mode?: 'ai' | 'basic' }>('/assistant/status', { auth: false }), staleTime: 60_000 });

export function AssistantPage() {
  const { data: status } = useAssistantStatus();
  useEffect(() => {
    document.title = 'AI assistant · ThreadKart';
  }, []);
  return (
    <div className="mx-auto flex h-[calc(100dvh-8.5rem)] min-h-[34rem] max-w-4xl flex-col px-4 pt-6 pb-4 sm:px-6">
      <header className="shrink-0">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-madder-700"><Sparkles className="size-4" /> ThreadKart AI assistant</p>
        <h1 className="mt-1 text-2xl font-semibold sm:text-3xl">Ask about clothes, fabric or your orders</h1>
      </header>
      {status?.available === false && <Alert tone="warning" className="mt-4">The assistant is taking a break right now. Search and filters still work as usual.</Alert>}
      <div className="min-h-0 flex-1"><Chat /></div>
    </div>
  );
}
