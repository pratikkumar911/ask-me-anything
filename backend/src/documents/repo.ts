import { callRpc, type Database } from '../db.js';
import { HttpError } from '../errors.js';

export interface DocumentRow {
  id: string;
  filename: string;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  pageCount: number | null;
  warnings: string[];
  createdAt: string;
  replacing: string | null;
}

/** Superseded documents are hidden: they are about to be deleted and must never be shown or searched. */
export async function listDocuments(database: Database, userId: string): Promise<DocumentRow[]> {
  return callRpc<DocumentRow[]>(database, 'app_list_documents', { p_user_id: userId });
}

export interface CreateInput {
  userId: string;
  filename: string;
  contentHash: string;
  replaceId?: string;
  maxDocs: number;
}

interface CreateResult {
  id?: string;
  replaced?: { id: string; filename: string } | null;
  error?: 'duplicate' | 'not_found' | 'processing' | 'quota';
  documentId?: string;
  filename?: string;
  maxDocs?: number;
}

export async function createDocument(
  database: Database,
  input: CreateInput,
): Promise<{ id: string; replaced: { id: string; filename: string } | null }> {
  const result = await callRpc<CreateResult>(database, 'app_create_document', {
    p_user_id: input.userId,
    p_filename: input.filename,
    p_content_hash: input.contentHash,
    p_replace_id: input.replaceId ?? null,
    p_max_docs: input.maxDocs,
  });

  if (result.error === 'duplicate') {
    throw new HttpError(409, 'This exact file is already uploaded.', { documentId: result.documentId });
  }
  if (result.error === 'not_found') throw new HttpError(404, 'The document to replace was not found.');
  if (result.error === 'processing') {
    throw new HttpError(409, `"${result.filename}" is still being processed. Try again when it finishes.`);
  }
  if (result.error === 'quota') {
    throw new HttpError(403, `You can store up to ${result.maxDocs} documents. Delete one to add another.`);
  }
  if (!result.id) throw new Error('Supabase returned an invalid create_document result');
  return { id: result.id, replaced: result.replaced ?? null };
}

export interface NewChunk {
  page: number | null;
  position: number;
  content: string;
}

export async function finalizeDocument(
  database: Database,
  p: {
    docId: string;
    userId: string;
    pageCount: number | null;
    warnings: string[];
    chunks: NewChunk[];
    embeddings: number[][];
  },
): Promise<boolean> {
  if (p.chunks.length !== p.embeddings.length) {
    throw new Error('Chunk and embedding counts do not match');
  }

  const chunks = p.chunks.map((chunk, index) => ({ ...chunk, embedding: p.embeddings[index]! }));
  return callRpc<boolean>(database, 'app_finalize_document', {
    p_doc_id: p.docId,
    p_user_id: p.userId,
    p_page_count: p.pageCount,
    p_warnings: p.warnings,
    p_chunks: chunks,
  });
}

/** Marks a document failed and brings back the version it was going to replace. */
export async function failDocument(database: Database, docId: string, userId: string, message: string): Promise<void> {
  await callRpc<undefined>(database, 'app_fail_document', {
    p_doc_id: docId,
    p_user_id: userId,
    p_message: message,
  });
}

/** On boot, anything still "processing" was interrupted by a restart. */
export async function failStaleProcessing(database: Database): Promise<void> {
  const { data: users, error } = await database.from('users').select('id');
  if (error) throw error;
  await Promise.all(
    users.map((user) => callRpc<undefined>(database, 'app_fail_stale_processing', { p_user_id: user.id })),
  );
}

/** Hard delete. Chunks (text + embeddings) go with it via ON DELETE CASCADE. */
export async function deleteDocument(database: Database, docId: string, userId: string): Promise<boolean> {
  return callRpc<boolean>(database, 'app_delete_document', { p_doc_id: docId, p_user_id: userId });
}
