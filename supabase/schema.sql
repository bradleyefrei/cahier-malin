-- Cahier Malin : base de données Supabase (téléphone <-> ordinateur d'une même personne).
-- À coller dans Supabase > SQL Editor > New query, puis « Run ». On peut le relancer sans risque après chaque mise à jour.
-- Règle d'or : chaque compte nea voit et ne modifie QUE ses propres données (Row Level Security).

-- ---------- profil : niveau, filière, réglages ----------
create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  name       text,
  level      text,            -- ex. « BTS SIO 1re année », « Licence 2 droit »
  settings   jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- ---------- cours : un cours complet (texte, fiches, quiz, progrès) par ligne ----------
create table if not exists public.courses (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,                    -- même identifiant que dans l'appli PC (ex. c-mxn47sqs-n1ail)
  data       jsonb not null,                   -- le cours tel que l'appli le garde
  deleted    boolean not null default false,   -- supprimé sur un appareil : supprimé partout
  updated_at timestamptz not null default now(),   -- heure de la modification sur l'appareil (pour savoir qui est le plus récent)
  synced_at  timestamptz not null default now(),   -- heure du serveur : les appareils demandent « ce qui a changé depuis »
  primary key (user_id, id)
);
-- (base créée avec une ancienne version de ce fichier : la colonne est ajoutée)
alter table public.courses add column if not exists synced_at timestamptz not null default now();
create index if not exists courses_synced on public.courses (user_id, synced_at);

-- l'heure du serveur est posée à chaque envoi (une horloge de téléphone mal réglée ne fait rien rater),
-- et une version plus ancienne n'écrase jamais une plus récente
create or replace function public.set_synced_at() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then return old; end if;
  new.synced_at := now(); return new;
end $$;
drop trigger if exists courses_synced_at on public.courses;
create trigger courses_synced_at before insert or update on public.courses
  for each row execute function public.set_synced_at();

-- ---------- enregistrements faits au téléphone, en attente du PC ----------
create table if not exists public.recordings (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  course_id  text,                             -- cours auquel l'audio appartient
  path       text not null,                    -- fichier dans le stockage « enregistrements »
  minutes    real,
  status     text not null default 'uploaded' check (status in ('uploaded', 'processing', 'done', 'error')),
  error      text,
  created_at timestamptz not null default now()
);

-- ---------- confidentialité : chacun chez soi ----------
alter table public.profiles   enable row level security;
alter table public.courses    enable row level security;
alter table public.recordings enable row level security;

drop policy if exists "mon profil" on public.profiles;
create policy "mon profil" on public.profiles for all
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "mes cours" on public.courses;
create policy "mes cours" on public.courses for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "mes enregistrements" on public.recordings;
create policy "mes enregistrements" on public.recordings for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- droits : seules les personnes connectées passent (puis la règle ci-dessus les limite à leurs données),
-- les visiteurs non connectés n'ont accès à rien
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.courses, public.recordings to authenticated;
revoke all on public.profiles, public.courses, public.recordings from anon;

-- ---------- stockage des audios (privé) : dossier = identifiant du compte ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('enregistrements', 'enregistrements', false, 52428800)   -- 50 Mo par fichier au plus (limite de l'offre gratuite)
on conflict (id) do nothing;

drop policy if exists "mes audios" on storage.objects;
create policy "mes audios" on storage.objects for all
  using (bucket_id = 'enregistrements' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'enregistrements' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- synchronisation en direct (un cours modifié sur l'ordi apparaît sur le téléphone) ----------
do $$ begin
  alter publication supabase_realtime add table public.courses;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.recordings;
exception when duplicate_object then null; end $$;
