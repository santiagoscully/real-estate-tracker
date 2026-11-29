-- Property & Auto Tracker schema.
-- Every row belongs to one signed-in user and row-level security keeps it private to them,
-- so this can share a Supabase project with another app safely.

create table public.tracker_docs (
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  coll text not null check (coll in ('holdings', 'bills')),
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (owner, coll, id)
);

alter table public.tracker_docs enable row level security;

create policy "tracker: owner reads" on public.tracker_docs
  for select to authenticated using (owner = auth.uid());
create policy "tracker: owner inserts" on public.tracker_docs
  for insert to authenticated with check (owner = auth.uid());
create policy "tracker: owner updates" on public.tracker_docs
  for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
create policy "tracker: owner deletes" on public.tracker_docs
  for delete to authenticated using (owner = auth.uid());

-- Live updates between your phone and computer.
alter publication supabase_realtime add table public.tracker_docs;

-- Private photo storage: each user's files live under a folder named with their user id.
insert into storage.buckets (id, name, public, file_size_limit)
values ('tracker-photos', 'tracker-photos', false, 20971520)
on conflict (id) do nothing;

create policy "tracker photos: owner reads" on storage.objects
  for select to authenticated using (bucket_id = 'tracker-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "tracker photos: owner uploads" on storage.objects
  for insert to authenticated with check (bucket_id = 'tracker-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "tracker photos: owner replaces" on storage.objects
  for update to authenticated using (bucket_id = 'tracker-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "tracker photos: owner deletes" on storage.objects
  for delete to authenticated using (bucket_id = 'tracker-photos' and (storage.foldername(name))[1] = auth.uid()::text);
