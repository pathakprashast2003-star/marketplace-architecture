-- Kinlo backend: the check behind GET /api/img/<path>, the public image route.
-- The `media` bucket stays private. The server signs a short link for a file only when this says yes:
-- the path is exactly <creator_id>/<uuid>.<jpg|png|webp>, the creator in the folder name is live
-- (trialing, active or past_due: the same rule as the public profile), and the file is that creator's
-- own current avatar or cover, or one of that creator's APPROVED gallery images (pending and removed
-- images never). A file in creator A's folder is never served because creator B points at it.
-- Server only (service role). Nothing here changes data.
begin;

create function public.public_image_ok(p_path text) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare v_creator uuid;
begin
  if p_path is null or p_path !~
     '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    return false;
  end if;
  v_creator := split_part(p_path, '/', 1)::uuid;
  return exists (
    select 1 from public.creators c
     where c.id = v_creator
       and c.status in ('trialing', 'active', 'past_due')
       and (c.avatar_path = p_path
            or c.cover_path = p_path
            or exists (select 1 from public.media m
                        where m.creator_id = c.id and m.kind = 'image'
                          and m.storage_path = p_path and m.status = 'approved')));
end $$;

revoke execute on function public.public_image_ok(text) from public, anon, authenticated;
grant execute on function public.public_image_ok(text) to service_role;

commit;
