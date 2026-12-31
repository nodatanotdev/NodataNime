-- =====================================================================
-- NodataNime — Skema Database Auth (Supabase / PostgreSQL)
-- Jalankan SATU KALI di Supabase Dashboard > SQL Editor pada project
-- yang dipakai NodataNime (atau biarkan Arena/migration yang menjalankannya).
-- Semua tabel mengaktifkan Row Level Security TANPA policy publik:
-- akses hanya melalui service_role key dari server (tidak pernah dari browser).
-- =====================================================================

create extension if not exists pgcrypto;

create table if not exists public.nn_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  username text not null unique,
  display_name text not null default '',
  password_hash text not null,
  created_at timestamptz not null default now(),
  last_login_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.nn_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.nn_users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists nn_sessions_token_hash_idx on public.nn_sessions(token_hash);
create index if not exists nn_sessions_user_idx on public.nn_sessions(user_id);

create table if not exists public.nn_user_data (
  user_id uuid primary key references public.nn_users(id) on delete cascade,
  watchlist jsonb not null default '[]'::jsonb,
  history jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.nn_users enable row level security;
alter table public.nn_sessions enable row level security;
alter table public.nn_user_data enable row level security;
