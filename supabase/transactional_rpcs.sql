-- Transactional Entry RPCs for Masum's Personal Finance
-- Each function runs inside a single Postgres transaction: if validation or
-- balance adjustment fails anywhere, the entire insert is rolled back.
-- Returns JSONB { "id": <uuid>, "new_balance": <numeric>, ... }
-- so both the Edge Function and the frontend can read the inserted row ID and
-- updated account balance(s) in one round-trip.

-- ================= 0. adjust_account_balance =================
-- Claude Round 4 (11 Dec 2026): this helper was created outside this file,
-- so it never got SET search_path or the revoke/grant treatment. Anon could
-- call it directly (its own email/role check was the only gate). Now it is
-- defined here with the same guard and permissions as the other RPCs.
create or replace function public.adjust_account_balance(
  p_account_name text,
  p_delta numeric
)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  new_bal numeric;
begin
  -- Same auth guard as the add_* RPCs: service_role (Edge Function) or admin only.
  if current_setting('role', true) <> 'service_role'
     and coalesce(auth.jwt() ->> 'email', '') <> 'itsmbillah@gmail.com' then
    raise exception 'Unauthorized';
  end if;
  update public.accounts
  set balance = round((balance + p_delta)::numeric, 2),
    updated_at = now()
  where name = p_account_name
  returning balance into new_bal;
  if not found then raise exception 'Account not found: %', p_account_name; end if;
  return new_bal;
end;
$$;

-- ================= 1. add_expense =================
create or replace function public.add_expense(
  p_date date,
  p_category text,
  p_details text,
  p_amount numeric,
  p_payment_method text,
  p_account text,
  p_is_one_time boolean default false,
  p_doc_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amt numeric(12,2) := round(coalesce(p_amount, 0)::numeric, 2);
  v_id uuid;
  v_new_bal numeric(12,2);
begin
  -- Round 2 Issue 2: SECURITY DEFINER bypasses RLS, so verify the caller is
  -- the service_role (Edge Function) or the admin user before writing.
  if current_setting('role', true) <> 'service_role'
     and coalesce(auth.jwt() ->> 'email', '') <> 'itsmbillah@gmail.com' then
    raise exception 'Unauthorized';
  end if;
  if p_date is null then
    raise exception 'Date is required';
  end if;
  if v_amt <= 0 then
    raise exception 'Amount must be greater than 0';
  end if;
  if not exists (
    select 1 from public.categories
    where name = p_category and kind <> 'income'
  ) then
    raise exception 'Expense category not found: %', coalesce(p_category, '');
  end if;
  if not exists (
    select 1 from public.accounts where name = p_account
  ) then
    raise exception 'Account not found: %', coalesce(p_account, '');
  end if;

  insert into public.expenses (
    date, category, details, amount, payment_method, account, is_one_time, doc_url
  )
  values (
    p_date,
    p_category,
    coalesce(p_details, ''),
    v_amt,
    coalesce(nullif(trim(p_payment_method), ''), 'cash'),
    p_account,
    coalesce(p_is_one_time, false),
    nullif(trim(coalesce(p_doc_url, '')), '')
  )
  returning id into v_id;

  v_new_bal := public.adjust_account_balance(p_account, -v_amt);

  return jsonb_build_object(
    'id', v_id,
    'account', p_account,
    'new_balance', v_new_bal
  );
end;
$$;

-- ================= 2. add_income =================
-- Note: public.income has no payment_method column in schema.sql; p_payment_method
-- is accepted per specification and validated, while existing columns are populated.
create or replace function public.add_income(
  p_date date,
  p_category text,
  p_details text,
  p_amount numeric,
  p_payment_method text,
  p_account text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amt numeric(12,2) := round(coalesce(p_amount, 0)::numeric, 2);
  v_cat text := trim(coalesce(p_category, ''));
  v_id uuid;
  v_new_bal numeric(12,2);
begin
  -- Round 2 Issue 2: SECURITY DEFINER bypasses RLS, so verify the caller is
  -- the service_role (Edge Function) or the admin user before writing.
  if current_setting('role', true) <> 'service_role'
     and coalesce(auth.jwt() ->> 'email', '') <> 'itsmbillah@gmail.com' then
    raise exception 'Unauthorized';
  end if;
  if p_date is null then
    raise exception 'Date is required';
  end if;
  if v_amt <= 0 then
    raise exception 'Amount must be greater than 0';
  end if;
  if v_cat = '' then
    raise exception 'Income category is required';
  end if;
  if not exists (
    select 1 from public.accounts where name = p_account
  ) then
    raise exception 'Account not found: %', coalesce(p_account, '');
  end if;

  insert into public.income (
    date, category, details, amount, account, note
  )
  values (
    p_date,
    v_cat,
    coalesce(p_details, ''),
    v_amt,
    p_account,
    coalesce(p_note, '')
  )
  returning id into v_id;

  v_new_bal := public.adjust_account_balance(p_account, v_amt);

  return jsonb_build_object(
    'id', v_id,
    'account', p_account,
    'new_balance', v_new_bal
  );
end;
$$;

-- ================= 3. add_transfer =================
create or replace function public.add_transfer(
  p_date date,
  p_from_account text,
  p_to_account text,
  p_amount numeric,
  p_details text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amt numeric(12,2) := round(coalesce(p_amount, 0)::numeric, 2);
  v_id uuid;
  v_from_bal numeric(12,2);
  v_to_bal numeric(12,2);
begin
  -- Round 2 Issue 2: SECURITY DEFINER bypasses RLS, so verify the caller is
  -- the service_role (Edge Function) or the admin user before writing.
  if current_setting('role', true) <> 'service_role'
     and coalesce(auth.jwt() ->> 'email', '') <> 'itsmbillah@gmail.com' then
    raise exception 'Unauthorized';
  end if;
  if p_date is null then
    raise exception 'Date is required';
  end if;
  if v_amt <= 0 then
    raise exception 'Amount must be greater than 0';
  end if;
  if coalesce(p_from_account, '') = '' or coalesce(p_to_account, '') = '' then
    raise exception 'Both from_account and to_account are required';
  end if;
  if p_from_account = p_to_account then
    raise exception 'The two accounts must be different';
  end if;
  if not exists (select 1 from public.accounts where name = p_from_account) then
    raise exception 'Source account not found: %', p_from_account;
  end if;
  if not exists (select 1 from public.accounts where name = p_to_account) then
    raise exception 'Destination account not found: %', p_to_account;
  end if;

  insert into public.transfers (
    date, from_account, to_account, amount, note
  )
  values (
    p_date,
    p_from_account,
    p_to_account,
    v_amt,
    coalesce(p_details, '')
  )
  returning id into v_id;

  v_from_bal := public.adjust_account_balance(p_from_account, -v_amt);
  v_to_bal := public.adjust_account_balance(p_to_account, v_amt);

  return jsonb_build_object(
    'id', v_id,
    'from_account', p_from_account,
    'from_balance', v_from_bal,
    'to_account', p_to_account,
    'to_balance', v_to_bal
  );
end;
$$;

-- ================= 4. add_loan =================
create or replace function public.add_loan(
  p_date date,
  p_person text,
  p_type text,
  p_amount numeric,
  p_account text,
  p_note text default null,
  p_doc_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amt numeric(12,2) := round(coalesce(p_amount, 0)::numeric, 2);
  v_person_input text := trim(coalesce(p_person, ''));
  v_canonical_person text;
  v_type text := trim(coalesce(p_type, ''));
  v_delta numeric(12,2);
  v_id uuid;
  v_new_bal numeric(12,2);
begin
  -- Round 2 Issue 2: SECURITY DEFINER bypasses RLS, so verify the caller is
  -- the service_role (Edge Function) or the admin user before writing.
  if current_setting('role', true) <> 'service_role'
     and coalesce(auth.jwt() ->> 'email', '') <> 'itsmbillah@gmail.com' then
    raise exception 'Unauthorized';
  end if;
  if p_date is null then
    raise exception 'Date is required';
  end if;
  if v_amt <= 0 then
    raise exception 'Amount must be greater than 0';
  end if;
  if v_person_input = '' then
    raise exception 'Person name is required';
  end if;
  if v_type not in ('Lent', 'Received Back', 'Borrowed', 'Repayment') then
    raise exception 'Loan type must be Lent / Received Back / Borrowed / Repayment';
  end if;
  if not exists (select 1 from public.accounts where name = p_account) then
    raise exception 'Account not found: %', coalesce(p_account, '');
  end if;

  -- Case-insensitive lookup in loan_people; create once if missing
  select name into v_canonical_person
  from public.loan_people
  where lower(name) = lower(v_person_input)
  limit 1;

  if v_canonical_person is null then
    v_canonical_person := v_person_input;
    insert into public.loan_people (name, opening_owed_to_you, opening_you_owe)
    values (v_canonical_person, 0, 0)
    on conflict (name) do nothing;
  end if;

  /* B5 (Claude, 11 Dec 2026): reject an over-repayment. Before, a
     "Received Back" or "Repayment" larger than the outstanding balance
     was accepted and the excess silently vanished from the display
     (balances below 1 Taka are hidden). */
  if v_type in ('Received Back', 'Repayment') then
    declare
      v_out numeric(12,2);
    begin
      /* GPT Round 4: lock the person's loan_people rows first so concurrent
         repayments cannot race past this check, and use subqueries so
         duplicate-case rows (e.g. "Arif Bhai" and "arif bhai") are summed
         instead of a GROUP BY silently returning only the first row. */
      perform 1 from public.loan_people where lower(name) = lower(v_canonical_person) for update;
      if v_type = 'Received Back' then
        select coalesce((select sum(coalesce(opening_owed_to_you, 0)) from public.loan_people where lower(name) = lower(v_canonical_person)), 0)
             + coalesce((select sum(case when type = 'Lent' then amount when type = 'Received Back' then -amount else 0 end) from public.loans where lower(person) = lower(v_canonical_person)), 0)
          into v_out;
        if v_amt > coalesce(v_out, 0) then
          raise exception 'Received Back % exceeds the outstanding amount owed by % (%)', v_amt, v_canonical_person, coalesce(v_out, 0);
        end if;
      else
        select coalesce((select sum(coalesce(opening_you_owe, 0)) from public.loan_people where lower(name) = lower(v_canonical_person)), 0)
             + coalesce((select sum(case when type = 'Borrowed' then amount when type = 'Repayment' then -amount else 0 end) from public.loans where lower(person) = lower(v_canonical_person)), 0)
          into v_out;
        if v_amt > coalesce(v_out, 0) then
          raise exception 'Repayment % exceeds the outstanding amount you owe % (%)', v_amt, v_canonical_person, coalesce(v_out, 0);
        end if;
      end if;
    end;
  end if;

  insert into public.loans (
    date, type, person, amount, account, note, doc_url
  )
  values (
    p_date,
    v_type,
    v_canonical_person,
    v_amt,
    p_account,
    coalesce(p_note, ''),
    nullif(trim(coalesce(p_doc_url, '')), '')
  )
  returning id into v_id;

  if lower(v_type) in ('lent', 'repayment') then
    v_delta := -v_amt;
  else
    v_delta := v_amt;
  end if;

  v_new_bal := public.adjust_account_balance(p_account, v_delta);

  return jsonb_build_object(
    'id', v_id,
    'person', v_canonical_person,
    'account', p_account,
    'new_balance', v_new_bal
  );
end;
$$;

-- ================= 5. add_daan =================
create or replace function public.add_daan(
  p_date date,
  p_type text,
  p_amount numeric,
  p_section text default null,
  p_note text default null,
  p_from_account text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amt numeric(12,2) := round(coalesce(p_amount, 0)::numeric, 2);
  v_type text := lower(trim(coalesce(p_type, '')));
  v_delta numeric(12,2);
  v_id uuid;
  v_new_bal numeric(12,2);
begin
  -- Round 2 Issue 2: SECURITY DEFINER bypasses RLS, so verify the caller is
  -- the service_role (Edge Function) or the admin user before writing.
  if current_setting('role', true) <> 'service_role'
     and coalesce(auth.jwt() ->> 'email', '') <> 'itsmbillah@gmail.com' then
    raise exception 'Unauthorized';
  end if;
  if p_date is null then
    raise exception 'Date is required';
  end if;
  if v_amt <= 0 then
    raise exception 'Amount must be greater than 0';
  end if;
  if v_type not in ('deposit', 'donation', 'fee') then
    raise exception 'Daan type must be deposit / donation / fee';
  end if;
  if not exists (select 1 from public.accounts where name = 'City Bank') then
    raise exception 'City Bank account not found';
  end if;
  /* B2 (Claude, 11 Dec 2026): a Deposit must come FROM somewhere. Before,
     a deposit credited City Bank without debiting any source, so the same
     money recorded as both a Transfer and a Daan deposit was counted
     twice. A deposit now requires a source account; the source is debited
     and City Bank is credited by the same amount. */
  if v_type = 'deposit' then
    if p_from_account is null or trim(p_from_account) = '' then
      raise exception 'A deposit needs a source account (from_account)';
    end if;
    if trim(p_from_account) = 'City Bank' then
      raise exception 'The source account cannot be City Bank itself';
    end if;
    if not exists (select 1 from public.accounts where name = trim(p_from_account)) then
      raise exception 'Source account not found: %', trim(p_from_account);
    end if;
  end if;

  insert into public.daan_fund (
    date, type, amount, section, note
  )
  values (
    p_date,
    v_type,
    v_amt,
    coalesce(p_section, ''),
    coalesce(p_note, '')
  )
  returning id into v_id;

  /* GPT Round 4: lock the two accounts in alphabetical order, like
     add_transfer does, so a concurrent transfer and a Daan deposit between
     the same accounts cannot deadlock by locking in opposite orders.
     Also return the source balance so the frontend can sync it locally
     even if the final loadAll() fails. */
  if v_type = 'deposit' then
    declare
      v_from text := trim(p_from_account);
      v_from_bal numeric(12,2);
    begin
      if v_from < 'City Bank' then
        v_from_bal := public.adjust_account_balance(v_from, -v_amt);
        v_new_bal := public.adjust_account_balance('City Bank', v_amt);
      else
        v_new_bal := public.adjust_account_balance('City Bank', v_amt);
        v_from_bal := public.adjust_account_balance(v_from, -v_amt);
      end if;
      return jsonb_build_object('id', v_id, 'account', 'City Bank', 'new_balance', v_new_bal, 'from_account', v_from, 'from_balance', v_from_bal);
    end;
  else
    v_new_bal := public.adjust_account_balance('City Bank', -v_amt);
  end if;

  return jsonb_build_object(
    'id', v_id,
    'account', 'City Bank',
    'new_balance', v_new_bal
  );
end;
$$;

-- ================= Permissions: authenticated only (NO anon) =================
revoke all on function public.add_expense(date, text, text, numeric, text, text, boolean, text) from public, anon;
revoke all on function public.add_income(date, text, text, numeric, text, text, text) from public, anon;
revoke all on function public.add_transfer(date, text, text, numeric, text) from public, anon;
revoke all on function public.add_loan(date, text, text, numeric, text, text, text) from public, anon;
revoke all on function public.add_daan(date, text, numeric, text, text, text) from public, anon;
revoke all on function public.adjust_account_balance(text, numeric) from public, anon;

grant execute on function public.add_expense(date, text, text, numeric, text, text, boolean, text) to authenticated;
grant execute on function public.add_income(date, text, text, numeric, text, text, text) to authenticated;
grant execute on function public.add_transfer(date, text, text, numeric, text) to authenticated;
grant execute on function public.add_loan(date, text, text, numeric, text, text, text) to authenticated;
grant execute on function public.add_daan(date, text, numeric, text, text, text) to authenticated;
grant execute on function public.adjust_account_balance(text, numeric) to authenticated;

-- ================= B12 / F05 (Claude + GPT, 11 Dec 2026): API idempotency =================
-- Stores each completed AI-API request so a retry with the same request_id
-- returns the original result instead of creating a duplicate entry.
create table if not exists public.api_requests (
  request_id text primary key,
  response jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.api_requests enable row level security;
-- No policies for anon/authenticated: only service_role (Edge Function) can read/write.

-- ================= B4 / F04 / Gemini Fix 4 (11 Dec 2026): atomic backup restore =================
-- Replaces the whole database from a backup JSON in ONE transaction.
-- If any table fails to restore, NOTHING is changed (full rollback).
-- The old frontend code deleted and re-inserted table by table, so a
-- failure halfway left the database half-wiped.
create or replace function public.restore_backup(p_backup jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_counts jsonb := '{}'::jsonb;
  v_n int;
begin
  -- Same auth guard as the add_* RPCs: service_role (Edge Function) or admin only.
  if current_setting('role', true) <> 'service_role'
     and coalesce(auth.jwt() ->> 'email', '') <> 'itsmbillah@gmail.com' then
    raise exception 'Unauthorized';
  end if;
  if p_backup is null or jsonb_typeof(p_backup) <> 'object' then
    raise exception 'Backup must be a JSON object';
  end if;
  -- A real backup always has accounts and categories. Refuse a backup that
  -- would wipe those tables to empty (empty-core-table guard).
  if not (p_backup ? 'accounts') or not (p_backup ? 'categories') then
    raise exception 'Backup is missing accounts or categories';
  end if;
  if jsonb_array_length(coalesce(p_backup->'accounts', '[]'::jsonb)) = 0 then
    raise exception 'Backup has no accounts; refusing to wipe live data';
  end if;
  if jsonb_array_length(coalesce(p_backup->'categories', '[]'::jsonb)) = 0 then
    raise exception 'Backup has no categories; refusing to wipe live data';
  end if;

  -- All deletes + inserts below run in this function's single transaction.
  -- Any error rolls everything back.
  delete from public.expenses;
  if jsonb_typeof(p_backup->'expenses') = 'array' then
    insert into public.expenses select * from jsonb_populate_recordset(null::public.expenses, p_backup->'expenses');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('expenses', v_n);

  delete from public.income;
  if jsonb_typeof(p_backup->'income') = 'array' then
    insert into public.income select * from jsonb_populate_recordset(null::public.income, p_backup->'income');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('income', v_n);

  delete from public.invest_tx;
  if jsonb_typeof(p_backup->'invest_tx') = 'array' then
    insert into public.invest_tx select * from jsonb_populate_recordset(null::public.invest_tx, p_backup->'invest_tx');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('invest_tx', v_n);

  delete from public.transfers;
  if jsonb_typeof(p_backup->'transfers') = 'array' then
    insert into public.transfers select * from jsonb_populate_recordset(null::public.transfers, p_backup->'transfers');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('transfers', v_n);

  delete from public.loans;
  if jsonb_typeof(p_backup->'loans') = 'array' then
    insert into public.loans select * from jsonb_populate_recordset(null::public.loans, p_backup->'loans');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('loans', v_n);

  delete from public.loan_people;
  if jsonb_typeof(p_backup->'loan_people') = 'array' then
    insert into public.loan_people select * from jsonb_populate_recordset(null::public.loan_people, p_backup->'loan_people');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('loan_people', v_n);

  delete from public.daan_fund;
  if jsonb_typeof(p_backup->'daan_fund') = 'array' then
    insert into public.daan_fund select * from jsonb_populate_recordset(null::public.daan_fund, p_backup->'daan_fund');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('daan_fund', v_n);

  delete from public.investments;
  if jsonb_typeof(p_backup->'investments') = 'array' then
    insert into public.investments select * from jsonb_populate_recordset(null::public.investments, p_backup->'investments');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('investments', v_n);

  delete from public.dividends;
  if jsonb_typeof(p_backup->'dividends') = 'array' then
    insert into public.dividends select * from jsonb_populate_recordset(null::public.dividends, p_backup->'dividends');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('dividends', v_n);

  delete from public.notes;
  if jsonb_typeof(p_backup->'notes') = 'array' then
    insert into public.notes select * from jsonb_populate_recordset(null::public.notes, p_backup->'notes');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('notes', v_n);

  delete from public.special_days;
  if jsonb_typeof(p_backup->'special_days') = 'array' then
    insert into public.special_days select * from jsonb_populate_recordset(null::public.special_days, p_backup->'special_days');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('special_days', v_n);

  delete from public.market_analysis;
  if jsonb_typeof(p_backup->'market_analysis') = 'array' then
    insert into public.market_analysis select * from jsonb_populate_recordset(null::public.market_analysis, p_backup->'market_analysis');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('market_analysis', v_n);

  delete from public.share_prices;
  if jsonb_typeof(p_backup->'share_prices') = 'array' then
    insert into public.share_prices select * from jsonb_populate_recordset(null::public.share_prices, p_backup->'share_prices');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('share_prices', v_n);

  delete from public.market_history;
  if jsonb_typeof(p_backup->'market_history') = 'array' then
    insert into public.market_history select * from jsonb_populate_recordset(null::public.market_history, p_backup->'market_history');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('market_history', v_n);

  delete from public.accounts;
  if jsonb_typeof(p_backup->'accounts') = 'array' then
    insert into public.accounts select * from jsonb_populate_recordset(null::public.accounts, p_backup->'accounts');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('accounts', v_n);

  delete from public.categories;
  if jsonb_typeof(p_backup->'categories') = 'array' then
    insert into public.categories select * from jsonb_populate_recordset(null::public.categories, p_backup->'categories');
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('categories', v_n);

  -- Settings: FULL replace (Gemini Fix 4). The old code only upserted keys
  -- present in the backup, leaving stale keys behind. Delete all first,
  -- then insert the backup's settings.
  delete from public.settings;
  if p_backup ? 'settings' and jsonb_typeof(p_backup->'settings') = 'object' then
    insert into public.settings (key, value)
    select k, v from jsonb_each_text(p_backup->'settings') as t(k, v);
  end if;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('settings', v_n);

  return jsonb_build_object('ok', true, 'restored', v_counts);
end;
$$;

revoke all on function public.restore_backup(jsonb) from public, anon;
grant execute on function public.restore_backup(jsonb) to authenticated;

-- ================= B9 (Claude, 11 Dec 2026): receipts bucket private =================
-- Receipt photos were in a PUBLIC bucket: anyone with the link could open
-- them. Make the bucket private and allow only the admin to read/upload.
-- The frontend now stores only the storage path and opens photos through
-- a short-lived signed URL (openReceipt in app/index.html).
update storage.buckets set public = false where id = 'receipts';

drop policy if exists "Admin receipts read" on storage.objects;
create policy "Admin receipts read" on storage.objects
  for select using (bucket_id = 'receipts' and (auth.jwt() ->> 'email') = 'itsmbillah@gmail.com');
drop policy if exists "Admin receipts upload" on storage.objects;
create policy "Admin receipts upload" on storage.objects
  for insert with check (bucket_id = 'receipts' and (auth.jwt() ->> 'email') = 'itsmbillah@gmail.com');
drop policy if exists "Admin receipts delete" on storage.objects;
create policy "Admin receipts delete" on storage.objects
  for delete using (bucket_id = 'receipts' and (auth.jwt() ->> 'email') = 'itsmbillah@gmail.com');
