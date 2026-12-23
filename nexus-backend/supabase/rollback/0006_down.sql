-- Rolls back 0006: removes the read functions and their indexes. No data is lost.
begin;
drop function if exists public.list_inquiries(uuid, text, text, int, int);
drop function if exists public.inquiry_thread(uuid, uuid, uuid, int);
drop function if exists public.list_saves(uuid, int, int);
drop function if exists public.admin_list_creators(uuid, text, text, int, int);
drop function if exists public.admin_creator_detail(uuid, uuid);
drop function if exists public.admin_analytics(uuid);
drop index if exists public.messages_inquiry_latest_idx;
drop index if exists public.saves_user_created_idx;
commit;
