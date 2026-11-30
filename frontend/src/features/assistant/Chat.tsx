import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ArrowRight, BookOpen, Info, RotateCcw, Send, Sparkles, Star, Trash2 } from 'lucide-react';
import { ASSISTANT_MAX_MESSAGE, type AssistantFilters, type AssistantReply, type ProductCard } from '@threadkart/shared';
import { cn } from '../../lib/cn';
import { formatINR, perUnit, productPath } from '../../lib/format';
import { type ChatMessage, useConversation } from './useConversation';
import { sizedImage } from '../../lib/images';

export const EXAMPLES = [
  'Red silk saree for a wedding under ₹8000',
  'Cotton kurtis for office in size M',
  'When will my order arrive?',
  'How do returns work?',
  'How much fabric do I need for a salwar suit?',
];

const label = (s: string) => s.replace(/_/g, ' ').toLowerCase();

/** Chips for what the assistant understood, so shoppers can see why they got these results. */
export function filterChips(f: AssistantFilters): string[] {
  const chips = [
    ...f.colours.map(label), ...f.patterns.map(label), ...f.materials.map(label), ...f.keywords,
    ...f.usage.map((u) => `for ${label(u)}`), ...f.occasions.map(label),
  ];
  if (f.priceMin !== null && f.priceMax !== null) chips.push(`${formatINR(f.priceMin)}–${formatINR(f.priceMax)}`);
  else if (f.priceMax !== null) chips.push(`under ${formatINR(f.priceMax)}`);
  else if (f.priceMin !== null) chips.push(`over ${formatINR(f.priceMin)}`);
  if (f.gsmMax !== null && f.gsmMin === null) chips.push(`up to ${f.gsmMax} GSM`);
  else if (f.gsmMin !== null && f.gsmMax === null) chips.push(`${f.gsmMin}+ GSM`);
  else if (f.gsmMin !== null && f.gsmMax !== null) chips.push(`${f.gsmMin}–${f.gsmMax} GSM`);
  if (f.quantity) chips.push(`${f.quantity} m`);
  if (f.wholesale) chips.push('wholesale');
  if (f.sort === 'price_asc') chips.push('cheapest first');
  if (f.sort === 'newest') chips.push('newest first');
  return chips;
}

/** Renders reply text, turning [P1] into product links and [K1] into source markers. */
export function ReplyText({ reply, onSource }: { reply: AssistantReply; onSource?: (ref: string) => void }) {
  const byId = new Map(reply.products.map((p) => [p.id, p]));
  const parts = reply.text.split(/(\[[PK]\d{1,2}\])/g);
  return (
    <div className="space-y-1 text-[15px] leading-relaxed whitespace-pre-line">
      {parts.map((part, i) => {
        const m = /^\[([PK])(\d{1,2})\]$/.exec(part);
        if (!m) return <Fragment key={i}>{part}</Fragment>;
        const ref = `${m[1]}${m[2]}`;
        if (m[1] === 'P') {
          const p = byId.get(reply.refs[ref] ?? '');
          if (!p) return null;
          return (
            <Link key={i} to={productPath(p)} state={{ source: 'ASSISTANT', searchEventId: reply.searchEventId }} className="mx-0.5 inline-flex items-center gap-1 rounded-md bg-neel-50 px-1.5 py-0.5 align-baseline text-[13px] font-semibold text-neel-800 hover:bg-neel-100" title={p.name}>
              {p.colours[0]?.hex && <span className="size-2.5 rounded-full border border-white" style={{ background: p.colours[0].hex }} />}
              {p.name.length > 34 ? `${p.name.slice(0, 32)}…` : p.name}
            </Link>
          );
        }
        if (!reply.sources.some((s) => s.ref === ref)) return null;
        return (
          <button key={i} type="button" onClick={() => onSource?.(ref)} className="mx-0.5 rounded bg-haldi-50 px-1 align-super text-[11px] font-bold text-haldi-700 hover:bg-haldi-100" aria-label={`Source ${ref}`}>
            {ref}
          </button>
        );
      })}
    </div>
  );
}

function MiniCard({ p, eventId }: { p: ProductCard; eventId: number | null }) {
  return (
    <Link to={productPath(p)} state={{ source: 'ASSISTANT', searchEventId: eventId }} className="group w-40 shrink-0 overflow-hidden rounded-xl border border-line bg-white hover:border-neel-200">
      <div className="aspect-square bg-cream-200">{p.image && <img src={sizedImage(p.image.url, 320)} alt={p.image.alt ?? p.name} loading="lazy" className="size-full object-cover transition-transform group-hover:scale-105" />}</div>
      <div className="space-y-0.5 p-2.5">
        <p className="line-clamp-2 text-xs font-semibold leading-snug">{p.name}</p>
        <p className="text-xs"><span className="font-bold tabular-nums">{formatINR(p.priceMin)}</span><span className="text-muted">{perUnit(p.priceUnit)}</span></p>
        <p className="flex items-center gap-1 text-[11px] text-muted">
          {p.gsm ? `${p.gsm} GSM` : p.material.toLowerCase()}
          {p.reviewCount > 0 && <><Star className="ml-1 size-3 fill-haldi-400 text-haldi-400" />{p.rating.toFixed(1)}</>}
        </p>
      </div>
    </Link>
  );
}

function AssistantBubble({ reply, onAsk }: { reply: AssistantReply; onAsk: (t: string) => void }) {
  const [openSource, setOpenSource] = useState<string | null>(null);
  const chips = reply.intent === 'search' ? filterChips(reply.filters) : [];
  return (
    <div className="space-y-3">
      <div className="max-w-[46rem] rounded-2xl rounded-tl-sm border border-line bg-white px-4 py-3 shadow-[var(--shadow-card)]">
        <ReplyText reply={reply} onSource={(r) => setOpenSource(openSource === r ? null : r)} />
        {reply.sources.length > 0 && (
          <div className="mt-3 space-y-1.5 border-t border-line pt-2.5">
            {reply.sources.map((s) => (
              <details key={s.ref} open={openSource === s.ref} className="text-xs">
                <summary className="flex cursor-pointer items-center gap-1.5 font-semibold text-muted hover:text-ink"><BookOpen className="size-3.5" /> {s.ref} · ThreadKart guide: {s.title}</summary>
                <p className="mt-1 pl-5 leading-relaxed text-muted">{s.excerpt}</p>
              </details>
            ))}
          </div>
        )}
        {reply.actions.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
            {reply.actions.map((a) => (
              <Link key={a.to + a.label} to={a.to} className="inline-flex items-center gap-1.5 rounded-lg bg-neel-800 px-3 py-1.5 text-xs font-semibold text-cream hover:bg-neel-900">
                {a.label} <ArrowRight className="size-3.5" />
              </Link>
            ))}
          </div>
        )}
        {reply.mode === 'basic' && reply.intent !== 'greeting' && reply.intent !== 'off_topic' && reply.intent !== 'support' && (
          <p className="mt-2.5 flex items-center gap-1.5 border-t border-line pt-2 text-[11px] text-muted">
            <Info className="size-3.5" /> Basic mode: {reply.notice === 'grounding' ? 'the AI reply didn’t match our catalogue facts, so here are the matches directly.' : 'AI replies are unavailable right now, so here are the matches directly.'}
          </p>
        )}
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Understood:</span>
          {chips.map((c) => <span key={c} className="rounded-full bg-cream-200 px-2 py-0.5 font-medium">{c}</span>)}
          {reply.relaxed.length > 0 && <span className="text-haldi-700">· loosened {reply.relaxed.join(', ')}</span>}
        </div>
      )}

      {reply.products.length > 0 && (
        <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1">
          {reply.products.map((p) => <MiniCard key={p.id} p={p} eventId={reply.searchEventId} />)}
          {reply.searchUrl && reply.total > reply.products.length && (
            <Link to={reply.searchUrl} className="flex w-32 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line text-center text-xs font-semibold text-neel-800 hover:bg-neel-50">
              See all {reply.total}<ArrowRight className="size-4" />
            </Link>
          )}
        </div>
      )}

      {reply.followUps.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {reply.followUps.map((f) => (
            <button key={f} type="button" onClick={() => onAsk(f)} className="rounded-full border border-neel-100 bg-white px-3 py-1 text-xs font-semibold text-neel-800 hover:bg-neel-50">{f}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Chat({ compact = false, header }: { compact?: boolean; header?: ReactNode }) {
  const { messages, ask, retry, clear, pending } = useConversation();
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, [messages.length, pending]);

  const submit = (t = text) => {
    if (!t.trim() || pending) return;
    ask(t);
    setText('');
    inputRef.current?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      <div className={cn('min-h-0 flex-1 space-y-5 overflow-y-auto', compact ? 'px-4 py-4' : 'px-1 py-6')} aria-live="polite" aria-busy={pending}>
        {messages.length === 0 && (
          <div className="space-y-4 py-4">
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-neel-800 text-cream"><Sparkles className="size-4.5" /></span>
              <div className="rounded-2xl rounded-tl-sm border border-line bg-white px-4 py-3 text-[15px]">
                Hi! I can find sarees, suits, kurtis or fabric for any occasion and budget, tell you where your order is and when it will arrive, help with returns, refunds and coupons, and answer questions about fabrics, care and sizes.
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-12">
              {EXAMPLES.map((e) => <button key={e} type="button" onClick={() => submit(e)} className="rounded-full border border-line bg-white px-3 py-1.5 text-left text-sm hover:border-neel-200 hover:bg-neel-50">{e}</button>)}
            </div>
          </div>
        )}
        {messages.map((m: ChatMessage) => {
          if (m.role === 'user') return <div key={m.id} className="flex justify-end"><p className="max-w-[85%] rounded-2xl rounded-tr-sm bg-neel-800 px-4 py-2.5 text-[15px] whitespace-pre-line text-cream">{m.text}</p></div>;
          if (m.role === 'error') {
            return (
              <div key={m.id} role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-madder-100 bg-madder-50 px-4 py-3 text-sm text-madder-700">
                {m.text}
                <button type="button" onClick={() => retry(m.retry)} className="inline-flex items-center gap-1 font-semibold underline"><RotateCcw className="size-3.5" /> Try again</button>
                <Link to="/search" className="font-semibold underline">Search instead</Link>
              </div>
            );
          }
          return <AssistantBubble key={m.id} reply={m.reply} onAsk={submit} />;
        })}
        {pending && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <span className="flex gap-1" aria-hidden="true">{[0, 1, 2].map((i) => <span key={i} className="size-1.5 animate-bounce rounded-full bg-neel-400" style={{ animationDelay: `${i * 120}ms` }} />)}</span>
            Looking through the catalogue…
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className={cn('border-t border-line bg-white', compact ? 'p-3' : 'rounded-2xl border p-3 shadow-[var(--shadow-card)]')}>
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor={compact ? 'assistant-input-panel' : 'assistant-input'}>Ask ThreadKart a question</label>
          <textarea
            id={compact ? 'assistant-input-panel' : 'assistant-input'}
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value.slice(0, ASSISTANT_MAX_MESSAGE))}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
            rows={1}
            placeholder="e.g. a cotton kurti under ₹800, or “where is my order?”"
            className="max-h-32 min-h-11 flex-1 resize-none rounded-xl border border-line px-3.5 py-2.5 text-[15px] focus:border-neel-400 focus:ring-3 focus:ring-neel-100 focus:outline-none"
          />
          <button type="submit" disabled={!text.trim() || pending} className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-neel-800 text-cream hover:bg-neel-900 disabled:opacity-40" aria-label="Send"><Send className="size-4.5" /></button>
        </div>
        <div className="mt-2 flex items-center justify-between gap-3 text-[11px] text-muted">
          <span>AI can make mistakes. Prices and stock on product cards are live. Please don’t share personal details.</span>
          {messages.length > 0 && <button type="button" onClick={clear} className="inline-flex shrink-0 items-center gap-1 hover:text-madder-700"><Trash2 className="size-3" /> Clear</button>}
        </div>
      </form>
    </div>
  );
}
