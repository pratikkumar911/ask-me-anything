CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  content_hash  text NOT NULL,
  status        text NOT NULL CHECK (status IN ('processing', 'ready', 'failed')),
  error         text,
  page_count    integer,
  warnings      jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Set on the OLD version while a NEW version is being processed. Rows with this set are never
  -- retrieved. The old row is hard-deleted when the new one is ready; cleared if the new one fails.
  superseded_by uuid REFERENCES documents(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_idx ON documents (user_id);

-- user_id is deliberately duplicated here so retrieval can filter by tenant without a join and so a
-- bug in a join can never widen the result set.
CREATE TABLE chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page        integer,            -- NULL for plain-text documents
  position    integer NOT NULL,   -- order within the document
  content     text NOT NULL,
  embedding   vector(768) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX chunks_user_idx ON chunks (user_id);
CREATE INDEX chunks_document_idx ON chunks (document_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);
-- No ANN (HNSW/IVF) index on purpose: it is global across tenants, so a per-user filter is applied
-- after the index scan and can silently drop results. Exact search over one user's rows is fast
-- enough at this scale. See README "Decisions".
