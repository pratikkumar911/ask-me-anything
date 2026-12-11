CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

CREATE TABLE public.users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  content_hash  text NOT NULL,
  status        text NOT NULL CHECK (status IN ('processing', 'ready', 'failed')),
  error         text,
  page_count    integer,
  warnings      jsonb NOT NULL DEFAULT '[]'::jsonb,
  superseded_by uuid REFERENCES public.documents(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_idx ON public.documents (user_id);

CREATE TABLE public.chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  page        integer,
  position    integer NOT NULL,
  content     text NOT NULL,
  embedding   extensions.vector(768) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX chunks_user_idx ON public.chunks (user_id);
CREATE INDEX chunks_document_idx ON public.chunks (document_id);
CREATE INDEX chunks_tsv_idx ON public.chunks USING gin (tsv);

GRANT USAGE ON SCHEMA public TO service_role;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chunks ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.users, public.documents, public.chunks TO service_role;

CREATE OR REPLACE FUNCTION public.app_list_documents(p_user_id uuid)
RETURNS TABLE (
  id uuid,
  filename text,
  status text,
  error text,
  "pageCount" integer,
  warnings jsonb,
  "createdAt" timestamptz,
  replacing text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
  SELECT d.id, d.filename, d.status, d.error, d.page_count, d.warnings, d.created_at,
         (SELECT old.filename
            FROM public.documents old
           WHERE old.superseded_by = d.id AND old.user_id = p_user_id
           LIMIT 1) AS replacing
    FROM public.documents d
   WHERE d.user_id = p_user_id AND d.superseded_by IS NULL
   ORDER BY d.created_at DESC;
$$;

CREATE OR REPLACE FUNCTION public.app_create_document(
  p_user_id uuid,
  p_filename text,
  p_content_hash text,
  p_replace_id uuid,
  p_max_docs integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
  v_duplicate public.documents%ROWTYPE;
  v_target public.documents%ROWTYPE;
  v_has_target boolean := false;
  v_live_count integer;
  v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  SELECT * INTO v_duplicate
    FROM public.documents
   WHERE user_id = p_user_id
     AND superseded_by IS NULL
     AND content_hash = p_content_hash
     AND status <> 'failed'
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('error', 'duplicate', 'documentId', v_duplicate.id);
  END IF;

  IF p_replace_id IS NOT NULL THEN
    SELECT * INTO v_target
      FROM public.documents
     WHERE id = p_replace_id AND user_id = p_user_id AND superseded_by IS NULL;
    v_has_target := FOUND;
    IF NOT v_has_target THEN
      RETURN jsonb_build_object('error', 'not_found');
    END IF;
  ELSE
    SELECT * INTO v_target
      FROM public.documents
     WHERE user_id = p_user_id
       AND superseded_by IS NULL
       AND lower(filename) = lower(p_filename)
     LIMIT 1;
    v_has_target := FOUND;
  END IF;

  IF v_has_target AND v_target.status = 'processing' THEN
    RETURN jsonb_build_object('error', 'processing', 'filename', v_target.filename);
  END IF;

  SELECT count(*) INTO v_live_count
    FROM public.documents
   WHERE user_id = p_user_id AND superseded_by IS NULL;
  IF NOT v_has_target AND v_live_count >= p_max_docs THEN
    RETURN jsonb_build_object('error', 'quota', 'maxDocs', p_max_docs);
  END IF;

  INSERT INTO public.documents (user_id, filename, content_hash, status)
  VALUES (p_user_id, p_filename, p_content_hash, 'processing')
  RETURNING id INTO v_id;

  IF v_has_target THEN
    UPDATE public.documents
       SET superseded_by = v_id
     WHERE id = v_target.id AND user_id = p_user_id;
  END IF;

  RETURN jsonb_build_object(
    'id', v_id,
    'replaced', CASE WHEN v_has_target THEN jsonb_build_object('id', v_target.id, 'filename', v_target.filename) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.app_finalize_document(
  p_doc_id uuid,
  p_user_id uuid,
  p_page_count integer,
  p_warnings jsonb,
  p_chunks jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
  v_chunk record;
BEGIN
  PERFORM 1
    FROM public.documents
   WHERE id = p_doc_id AND user_id = p_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  FOR v_chunk IN
    SELECT * FROM jsonb_to_recordset(p_chunks) AS x(page integer, position integer, content text, embedding double precision[])
  LOOP
    INSERT INTO public.chunks (document_id, user_id, page, position, content, embedding)
    VALUES (
      p_doc_id,
      p_user_id,
      v_chunk.page,
      v_chunk.position,
      v_chunk.content,
      ('[' || array_to_string(v_chunk.embedding, ',') || ']')::extensions.vector(768)
    );
  END LOOP;

  UPDATE public.documents
     SET status = 'ready', error = NULL, page_count = p_page_count, warnings = p_warnings
   WHERE id = p_doc_id AND user_id = p_user_id;

  DELETE FROM public.documents
   WHERE superseded_by = p_doc_id AND user_id = p_user_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_fail_document(p_doc_id uuid, p_user_id uuid, p_message text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
BEGIN
  UPDATE public.documents
     SET status = 'failed', error = p_message
   WHERE id = p_doc_id AND user_id = p_user_id;
  UPDATE public.documents
     SET superseded_by = NULL
   WHERE superseded_by = p_doc_id AND user_id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_fail_stale_processing(p_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
  WITH failed AS (
    UPDATE public.documents
       SET status = 'failed', error = 'Processing was interrupted. Upload the file again.'
     WHERE user_id = p_user_id AND status = 'processing'
     RETURNING id
  )
  UPDATE public.documents old
     SET superseded_by = NULL
   WHERE old.user_id = p_user_id AND old.superseded_by IN (SELECT id FROM failed);
$$;

CREATE OR REPLACE FUNCTION public.app_delete_document(p_doc_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.documents
   WHERE id = p_doc_id AND user_id = p_user_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_retrieve_semantic(
  p_user_id uuid,
  p_embedding double precision[],
  p_limit integer
)
RETURNS TABLE (id uuid, "documentId" uuid, filename text, page integer, content text, similarity double precision)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
  SELECT c.id, c.document_id, d.filename, c.page, c.content,
         1 - (c.embedding <=> ('[' || array_to_string(p_embedding, ',') || ']')::extensions.vector(768)) AS similarity
    FROM public.chunks c
    JOIN public.documents d ON d.id = c.document_id
   WHERE c.user_id = p_user_id
     AND d.user_id = p_user_id
     AND d.status = 'ready'
     AND d.superseded_by IS NULL
   ORDER BY c.embedding <=> ('[' || array_to_string(p_embedding, ',') || ']')::extensions.vector(768)
   LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION public.app_retrieve_keyword(
  p_user_id uuid,
  p_query text,
  p_embedding double precision[],
  p_limit integer
)
RETURNS TABLE (id uuid, "documentId" uuid, filename text, page integer, content text, similarity double precision)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
  SELECT c.id, c.document_id, d.filename, c.page, c.content,
         1 - (c.embedding <=> ('[' || array_to_string(p_embedding, ',') || ']')::extensions.vector(768)) AS similarity
    FROM public.chunks c
    JOIN public.documents d ON d.id = c.document_id
   WHERE c.user_id = p_user_id
     AND d.user_id = p_user_id
     AND d.status = 'ready'
     AND d.superseded_by IS NULL
     AND c.tsv @@ to_tsquery('english', p_query)
   ORDER BY ts_rank_cd(c.tsv, to_tsquery('english', p_query)) DESC
   LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.app_list_documents(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_create_document(uuid, text, text, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_finalize_document(uuid, uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_fail_document(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_fail_stale_processing(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_delete_document(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_retrieve_semantic(uuid, double precision[], integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_retrieve_keyword(uuid, text, double precision[], integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.app_list_documents(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.app_create_document(uuid, text, text, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.app_finalize_document(uuid, uuid, integer, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.app_fail_document(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.app_fail_stale_processing(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.app_delete_document(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.app_retrieve_semantic(uuid, double precision[], integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.app_retrieve_keyword(uuid, text, double precision[], integer) TO service_role;
