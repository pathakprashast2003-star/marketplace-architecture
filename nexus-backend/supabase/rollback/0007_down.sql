-- Rolls back 0007: removes the public image check. No data is lost. Take GET /api/img down first.
begin;
drop function if exists public.public_image_ok(text);
commit;
