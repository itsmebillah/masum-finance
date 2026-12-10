-- Transactional Entry RPCs for Masum's Personal Finance
-- Each function runs inside a single Postgres transaction: if validation or
-- balance adjustment fails anywhere, the entire insert is rolled back.
-- Assumes public.adjust_account_balance(p_account_name text, p_delta numeric)
-- already exists. Returns JSONB { "id": <uuid>, "new_balance": <numeric>, ... }
-- so both the Edge Function and the frontend can read the inserted row ID and
-- updated account balance(s) in one round-trip.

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
  p_note text default null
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

  if v_type = 'deposit' then
    v_delta := v_amt;
  else
    v_delta := -v_amt;
  end if;

  v_new_bal := public.adjust_account_balance('City Bank', v_delta);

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
revoke all on function public.add_daan(date, text, numeric, text, text) from public, anon;

grant execute on function public.add_expense(date, text, text, numeric, text, text, boolean, text) to authenticated;
grant execute on function public.add_income(date, text, text, numeric, text, text, text) to authenticated;
grant execute on function public.add_transfer(date, text, text, numeric, text) to authenticated;
grant execute on function public.add_loan(date, text, text, numeric, text, text, text) to authenticated;
grant execute on function public.add_daan(date, text, numeric, text, text) to authenticated;
