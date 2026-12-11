const BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export interface User { id: string; email: string }
export interface DocumentItem {
  id: string;
  filename: string;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  pageCount: number | null;
  warnings: string[];
  createdAt: string;
  replacing: string | null;
}
export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  filename: string;
  page: number | null;
  quotes: string[];
  excerpt: string;
}
export type ChatResult =
  | { status: 'answered'; answer: string; citations: Citation[] }
  | { status: 'not_found'; reason: 'no_relevant_content' | 'insufficient' | 'unverified' };
export interface HistoryMessage { role: 'user' | 'assistant'; content: string }

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      credentials: 'include',
      headers: { 'X-Requested-With': 'docchat', ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? 'Something went wrong. Try again.');
  return data as T;
}

export const api = {
  signup: (email: string, password: string) => request<{ user: User }>('/auth/signup', { method: 'POST', body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) => request<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  me: () => request<{ user: User }>('/auth/me').then((r) => r.user),
  documents: () => request<{ documents: DocumentItem[] }>('/documents').then((r) => r.documents),
  upload: (file: File, replaceId?: string) => {
    const form = new FormData();
    form.append('file', file);
    if (replaceId) form.append('replaceId', replaceId);
    return request<{ id: string; filename: string; replaced: { id: string; filename: string } | null }>('/documents', { method: 'POST', body: form });
  },
  remove: (id: string) => request<void>(`/documents/${id}`, { method: 'DELETE' }),
  chat: (question: string, history: HistoryMessage[]) => request<ChatResult>('/chat', { method: 'POST', body: JSON.stringify({ question, history }) }),
};
