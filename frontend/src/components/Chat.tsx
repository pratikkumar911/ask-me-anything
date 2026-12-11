'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { api, type ChatResult, type Citation, type HistoryMessage } from '@/lib/api';

type Message =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'assistant'; result: ChatResult }
  | { id: number; role: 'assistant'; error: string };

const REFUSALS: Record<Extract<ChatResult, { status: 'not_found' }>['reason'], string> = {
  no_relevant_content: 'Nothing in your documents matches this question. If you just uploaded a file, check that it has finished processing.',
  insufficient: 'Your documents don’t contain enough to answer this, so there is no answer.',
  unverified: 'I found related passages but couldn’t verify an answer against them, so I’m not giving one. Try a narrower question.',
};

function toHistory(messages: Message[]): HistoryMessage[] {
  return messages.slice(-6).map((m): HistoryMessage => {
    if (m.role === 'user') return { role: 'user', content: m.text };
    if ('error' in m) return { role: 'assistant', content: 'An error occurred.' };
    return { role: 'assistant', content: m.result.status === 'answered' ? m.result.answer : 'No answer was found in the documents.' };
  });
}

export function Chat({ hasReadyDocs }: { hasReadyDocs: boolean }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages, busy]);

  async function ask() {
    const question = text.trim();
    if (!question || busy) return;
    const history = toHistory(messages);
    setMessages((m) => [...m, { id: nextId.current++, role: 'user', text: question }]);
    setText('');
    setBusy(true);
    try {
      const result = await api.chat(question, history);
      setMessages((m) => [...m, { id: nextId.current++, role: 'assistant', result }]);
    } catch (err) {
      setMessages((m) => [...m, { id: nextId.current++, role: 'assistant', error: (err as Error).message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Conversation" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-1 pb-4">
        {messages.length === 0 && (
          <div className="max-w-xl pt-8">
            <h2 className="font-serif text-2xl leading-snug">Ask anything your documents can answer.</h2>
            <p className="mt-3 text-muted">
              {hasReadyDocs
                ? 'Every answer is checked against the exact passages it cites. If the documents don’t say, you get no answer instead of a guess.'
                : 'Add a document on the left to begin. Once it shows “Ready”, ask your question here.'}
            </p>
          </div>
        )}
        {messages.map((m) =>
          m.role === 'user' ? (
            <p key={m.id} className="ml-auto max-w-[85%] whitespace-pre-wrap rounded-lg bg-ink px-4 py-2.5 text-white">{m.text}</p>
          ) : 'error' in m ? (
            <p key={m.id} role="alert" className="max-w-[85%] rounded-md bg-danger-soft px-4 py-2.5 text-danger">{m.error}</p>
          ) : (
            <AssistantMessage key={m.id} result={m.result} />
          ),
        )}
        {busy && <p className="text-muted" role="status">Searching your documents and checking the evidence…</p>}
        <div ref={end} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); void ask(); }} className="flex gap-2 border-t border-line pt-3">
        <label className="sr-only" htmlFor="question">Your question</label>
        <textarea
          id="question" rows={2} value={text} maxLength={2000} disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(); } }}
          placeholder="Ask a question about your documents"
          className="min-w-0 flex-1 resize-none rounded-md border border-line bg-surface px-3 py-2"
        />
        <button disabled={busy || !text.trim()} className="self-end rounded-md bg-ink px-5 py-2.5 font-medium text-white disabled:opacity-50">Ask</button>
      </form>
    </section>
  );
}

function AssistantMessage({ result }: { result: ChatResult }) {
  const [active, setActive] = useState<number | null>(null);
  const anchor = useId();
  if (result.status === 'not_found') {
    return <p className="max-w-[85%] rounded-md border border-line bg-surface px-4 py-3 text-muted">{REFUSALS[result.reason]}</p>;
  }

  const jump = (n: number) => {
    setActive(n);
    document.getElementById(`${anchor}-${n}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  return (
    <article className="max-w-[92%]">
      {/* Plain text only: the model's output is never interpreted as HTML or Markdown. */}
      <p className="whitespace-pre-wrap font-serif text-lg leading-relaxed">
        {result.answer.split(/(\[\d+\])/g).map((part, i) => {
          const m = /^\[(\d+)\]$/.exec(part);
          return m ? (
            <button key={i} type="button" onClick={() => jump(Number(m[1]))} aria-label={`Show source ${m[1]}`}
              className="mx-0.5 inline-flex h-5 min-w-5 -translate-y-0.5 items-center justify-center rounded bg-verified-soft px-1 font-sans text-xs font-semibold text-verified hover:bg-verified hover:text-white">
              {m[1]}
            </button>
          ) : (
            <span key={i}>{part}</span>
          );
        })}
      </p>
      <ol className="mt-4 space-y-2">
        {result.citations.map((c) => <Source key={c.n} c={c} id={`${anchor}-${c.n}`} active={active === c.n} />)}
      </ol>
    </article>
  );
}

function Source({ c, id, active }: { c: Citation; id: string; active: boolean }) {
  return (
    <li id={id} className={`rounded-md border-l-4 bg-surface p-3 text-sm ${active ? 'border-verified ring-2 ring-verified/30' : 'border-verified/50'}`}>
      <p className="font-medium">
        <span className="mr-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-verified-soft px-1 text-xs font-semibold text-verified">{c.n}</span>
        {c.filename}{c.page ? `, page ${c.page}` : ''}
      </p>
      {c.quotes.map((q) => <blockquote key={q} className="mt-1.5 border-l-2 border-line pl-3 font-serif text-muted">{q}</blockquote>)}
      <details className="mt-2">
        <summary className="cursor-pointer text-xs font-medium text-ink underline underline-offset-2">Read the full passage</summary>
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-paper p-2 font-sans text-xs text-ink">{c.excerpt}</pre>
      </details>
    </li>
  );
}
