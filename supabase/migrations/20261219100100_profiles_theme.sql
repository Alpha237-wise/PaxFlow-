-- Per-user interface theme (2026-12-19): light by default, dark on request.
-- Purely cosmetic and local to the app's own screens — never applied to the
-- generated manifest or the WhatsApp text. The existing profiles_update_own
-- policy already lets a user change their own row (their role is pinned).
alter table public.profiles
  add column theme text not null default 'light'
  check (theme in ('light', 'dark'));
