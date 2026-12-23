-- Keep the historical room migration intact; new room rows use the current brand.
alter table public.rooms alter column name set default 'Foyer';
