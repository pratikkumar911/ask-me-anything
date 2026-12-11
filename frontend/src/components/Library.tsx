'use client';

import { useRef, useState } from 'react';
import { api, type DocumentItem } from '@/lib/api';

const ACCEPT = '.pdf,.txt,.md,application/pdf,text/plain,text/markdown';

export function Library({ docs, onChange }: { docs: DocumentItem[]; onChange: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const replaceId = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  async function upload(file: File | undefined) {
    const target = replaceId.current;
    replaceId.current = undefined;
    if (!file) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.upload(file, target);
      if (res.replaced) setNotice(`“${res.replaced.filename}” is being replaced. The old version is no longer used for answers.`);
      await onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
    }
  }

  const choose = (replace?: string) => {
    replaceId.current = replace;
    input.current?.click();
  };

  async function remove(d: DocumentItem) {
    if (!window.confirm(`Delete “${d.filename}” permanently? Its text and search data are erased and this can’t be undone.`)) return;
    setError(null);
    try {
      await api.remove(d.id);
      await onChange();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section aria-labelledby="library-title" className="flex min-h-0 flex-col">
      <h2 id="library-title" className="font-serif text-xl">Your documents</h2>

      <input ref={input} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} onChange={(e) => upload(e.target.files?.[0])} />
      <button
        type="button"
        onClick={() => choose()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); void upload(e.dataTransfer.files[0]); }}
        disabled={uploading}
        className={`mt-3 rounded-md border border-dashed px-4 py-5 text-left text-sm transition-colors ${dragging ? 'border-verified bg-verified-soft' : 'border-line bg-surface hover:border-muted'}`}
      >
        <span className="block font-medium">{uploading ? 'Uploading…' : 'Add a document'}</span>
        <span className="block text-muted">PDF, .txt or .md up to 20 MB. Drop a file or click.</span>
      </button>
      <p className="mt-2 text-xs text-muted">Uploading a file with the same name replaces the old version.</p>

      {notice && <p role="status" className="mt-3 rounded-md bg-verified-soft px-3 py-2 text-sm text-verified">{notice}</p>}
      {error && <p role="alert" className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}

      <ul className="mt-4 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {docs.length === 0 && <li className="text-sm text-muted">Nothing here yet. Add your first document to start asking questions.</li>}
        {docs.map((d) => (
          <li key={d.id} className="rounded-md border border-line bg-surface p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 break-words text-sm font-medium">{d.filename}</p>
              <StatusBadge status={d.status} />
            </div>
            <p className="mt-0.5 text-xs text-muted">
              {d.status === 'ready' && (d.pageCount ? `${d.pageCount} pages` : 'Text file')}
              {d.status === 'processing' && (d.replacing ? `Replacing “${d.replacing}”. Reading the new version…` : 'Reading and indexing…')}
            </p>
            {d.error && <p className="mt-1 text-xs text-danger">{d.error}</p>}
            {d.warnings.length > 0 && (
              <details className="mt-2 rounded bg-caution-soft px-2 py-1 text-xs text-caution">
                <summary className="cursor-pointer font-medium">{d.warnings.length === 1 ? '1 note to check' : `${d.warnings.length} notes to check`}</summary>
                <ul className="mt-1 list-disc space-y-1 pl-4">{d.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              </details>
            )}
            <div className="mt-2 flex gap-3 text-xs">
              {d.status !== 'processing' && (
                <button type="button" onClick={() => choose(d.id)} className="font-medium text-ink underline underline-offset-2">Upload new version</button>
              )}
              <button type="button" onClick={() => remove(d)} className="font-medium text-danger underline underline-offset-2">Delete</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function StatusBadge({ status }: { status: DocumentItem['status'] }) {
  const styles = {
    ready: 'bg-verified-soft text-verified',
    processing: 'bg-caution-soft text-caution',
    failed: 'bg-danger-soft text-danger',
  }[status];
  const label = { ready: 'Ready', processing: 'Processing', failed: 'Failed' }[status];
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${styles}`}>{label}</span>;
}
