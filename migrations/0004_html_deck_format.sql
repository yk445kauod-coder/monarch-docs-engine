-- Monarch M4: allow the HTML web-artifact deck as a stored file format.

alter table document_files drop constraint if exists document_files_format_check;
alter table document_files add constraint document_files_format_check
  check (format in ('docx','pdf','pptx','xlsx','html'));

-- Rendered decks are often re-downloaded; index the lookup by document + format.
create index if not exists document_files_doc_format_idx on document_files(document_id, format);
