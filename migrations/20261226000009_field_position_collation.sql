-- Custom-field position keys compare bytewise whatever collation the database
-- uses, like the keys of lists, cards and checklists (ADR-0008). Until now the
-- column took the database's own collation: under an English one `k` sorted
-- before `V`, so fields came back out of order and a new field could be given a
-- position that was already taken.
--
-- Only the comparison rule changes: no row is rewritten, so every field value
-- and position key stays as it is. Fields that already share a position are
-- ordered by their id. Other columns keep the database's collation.
alter table custom_fields alter column position type text collate "C";
