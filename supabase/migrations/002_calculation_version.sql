-- Add a readable version marker without rewriting any JSON or closed snapshot.
-- Legacy classification is deliberately "unverified": it does not assert
-- which historical payment rule actually applied.
begin;
alter table public.work_days
  add column calculation_version text generated always as
    (coalesce(body->>'calculationVersion', 'legacy-unverified')) stored;
comment on column public.work_days.calculation_version is
  'Calculation version; legacy-unverified requires administrative reconciliation.';
commit;
