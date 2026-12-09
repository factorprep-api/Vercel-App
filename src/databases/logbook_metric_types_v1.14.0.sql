-- v1.14.0: logbook_entries gains explicit time and distance actual columns.
-- Historically, time and distance values were concatenated into the reps
-- string (e.g. 10 | 60s | 20m) and truncated into the integer reps column,
-- so any non-weight actual was lost at the database. Run this in the Supabase
-- SQL Editor BEFORE testing the matching app version. The app also falls back
-- gracefully if these columns are missing.
alter table public.logbook_entries add column if not exists metric_time_s numeric;
alter table public.logbook_entries add column if not exists metric_dist_m numeric;
