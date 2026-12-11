'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Workspace } from '@/components/Workspace';
import { api, type User } from '@/lib/api';

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    api.me().then(setUser).catch(() => router.replace('/login'));
  }, [router]);

  if (!user) return <p className="p-8 text-muted" role="status">Loading…</p>;
  return <Workspace user={user} />;
}
