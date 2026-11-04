-- Monarch M6: archiving, plus the columns the editor writes on every save.
--
-- Archiving is a soft delete: a document that has been sent is a business
-- record, so removing it from the active list must not remove the row. An
-- archived document stays renderable and can be restored.

alter table documents add column if not exists archived_at timestamptz;

-- Autosave writes the full spec on every keystroke batch, so the document list
-- needs a cheap way to order by "recently touched" without reading the spec.
create index if not exists documents_active_idx
  on documents(org_id, archived_at, updated_at desc);
