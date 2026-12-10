-- Drop the 17 temporary review-mode anon SELECT policies.
-- Run AFTER the app is redeployed with the login restored.
-- Each statement is safe to run even if the policy is already gone.
drop policy if exists "Temp review anon read accounts" on public.accounts;
drop policy if exists "Temp review anon read categories" on public.categories;
drop policy if exists "Temp review anon read expenses" on public.expenses;
drop policy if exists "Temp review anon read income" on public.income;
drop policy if exists "Temp review anon read invest_tx" on public.invest_tx;
drop policy if exists "Temp review anon read transfers" on public.transfers;
drop policy if exists "Temp review anon read loans" on public.loans;
drop policy if exists "Temp review anon read loan_people" on public.loan_people;
drop policy if exists "Temp review anon read daan_fund" on public.daan_fund;
drop policy if exists "Temp review anon read investments" on public.investments;
drop policy if exists "Temp review anon read share_prices" on public.share_prices;
drop policy if exists "Temp review anon read dividends" on public.dividends;
drop policy if exists "Temp review anon read notes" on public.notes;
drop policy if exists "Temp review anon read special_days" on public.special_days;
drop policy if exists "Temp review anon read settings" on public.settings;
drop policy if exists "Temp review anon read market_analysis" on public.market_analysis;
drop policy if exists "Temp review anon read market_history" on public.market_history;

-- Verify: should return 0 rows.
select policyname from pg_policies where policyname like 'Temp review anon read%';
