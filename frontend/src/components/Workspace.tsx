'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api, type DocumentItem, type User } from '@/lib/api';
import { Chat } from './Chat';
import { Library } from './Library';

export function Workspace({ user }: { user: User }) {
  const router = useRouter();
  const [docs, setDocs] = useState<DocumentItem[]>([]);

  const refresh = useCallback(async () => {
    try {
      setDocs(await api.documents());
    } catch {
      /* transient; the next poll retries */
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const processing = docs.some((d) => d.status === 'processing');
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => void refresh(), 2000);
    return () => clearInterval(t);
  }, [processing, refresh]);

  async function signOut() {
    await api.logout().catch(() => undefined);
    router.replace('/login');
  }

  return (
    <div className="mx-auto flex h-full max-w-6xl flex-col px-4 py-4 sm:px-6">
      <header className="flex items-center justify-between border-b border-line pb-3">
        <h1 className="font-serif text-xl">Ask your documents</h1>
        <div className="flex items-center gap-4 text-sm">
          <span className="hidden text-muted sm:inline">{user.email}</span>
          <button type="button" onClick={signOut} className="font-medium underline underline-offset-2">Sign out</button>
        </div>
      </header>
      <main className="mt-4 grid min-h-0 flex-1 gap-6 lg:grid-cols-[22rem_1fr]">
        <div className="flex min-h-0 max-h-[40vh] flex-col lg:max-h-none"><Library docs={docs} onChange={refresh} /></div>
        <div className="flex min-h-0 flex-col"><Chat hasReadyDocs={docs.some((d) => d.status === 'ready')} /></div>
      </main>
    </div>
  );
}
