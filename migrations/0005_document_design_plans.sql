-- Monarch M5: keep the approved design plan on the document.
--
-- Re-planning a deck calls the model, which is slow and non-deterministic: two
-- runs on the same document can produce different designs. Storing the plan
-- makes a re-render reproduce exactly what was reviewed and sent, and skips the
-- model call entirely.

alter table documents add column if not exists design_plan      jsonb;
-- Fingerprint of the spec + brand the stored plan was designed for. A plan is
-- only reused while it still matches, so editing the document re-plans it.
alter table documents add column if not exists plan_fingerprint text;
