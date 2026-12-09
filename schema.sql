-- Personal Finance App - Supabase schema (Phase 1 + Phase 3)
-- Project: masum-finance (NEW project, Singapore, Free plan)
-- Run in Supabase SQL Editor after the project is created.
-- Money uses numeric(12,2). Dates are plain dates (Asia/Dhaka, no time).
-- RLS: only itsmbillah@gmail.com (authenticated) can read/write.

-- ================= Accounts =================
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  balance numeric(12,2) not null default 0,
  note text default '',
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ================= Categories (budget + one-time marking) =================
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  monthly_budget numeric(12,2) not null default 0,
  -- true = happens only once a month (fixed/shared cost): tracked in the
  -- budget like any category, but NEVER triggers a pace alert.
  -- Masum can toggle this in the app (Budget Settings).
  is_fixed boolean not null default false,
  kind text not null default 'expense', -- 'expense' | 'income'
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

-- ================= Expenses =================
create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  category text not null,
  details text not null default '',
  amount numeric(12,2) not null,
  payment_method text not null default 'cash', -- cash | brac | nagad | dbbl | bkash | city bank ...
  account text not null default 'Cash',
  note text default '',
  -- true = this single entry is one-time: excluded from budget/pace.
  is_one_time boolean not null default false,
  doc_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists expenses_date_idx on public.expenses (date);
create index if not exists expenses_category_idx on public.expenses (category);

-- ================= Income =================
create table if not exists public.income (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  category text not null,
  details text not null default '',
  amount numeric(12,2) not null,
  account text not null default '',
  note text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists income_date_idx on public.income (date);

-- ================= Transfers =================
create table if not exists public.transfers (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  from_account text not null,
  to_account text not null,
  amount numeric(12,2) not null,
  note text default '',
  created_at timestamptz not null default now()
);
create index if not exists transfers_date_idx on public.transfers (date);

-- ================= Invest transactions (SIP / share purchases) =================
create table if not exists public.invest_tx (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  category text not null,
  details text not null default '',
  amount numeric(12,2) not null,
  account text not null default '',
  doc_url text,
  created_at timestamptz not null default now()
);
create index if not exists invest_tx_date_idx on public.invest_tx (date);

-- ================= Loans =================
create table if not exists public.loans (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  -- 'lent' (Masum lent money), 'repayment' (got money back),
  -- 'borrowed' (Masum borrowed), 'repaid' (Masum paid back)
  type text not null,
  person text not null,
  amount numeric(12,2) not null,
  account text not null default '',
  note text default '',
  doc_url text,
  created_at timestamptz not null default now()
);
create index if not exists loans_person_idx on public.loans (person);
create index if not exists loans_date_idx on public.loans (date);

-- People with opening balances (loan balance = opening + loan movements).
-- A person can have BOTH sides (e.g. Sazzad Vai appears in both Sheet
-- sections): opening_owed_to_you = what they owed Masum before the Loan
-- tab starts; opening_you_owe = what Masum owed them.
create table if not exists public.loan_people (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  opening_owed_to_you numeric(12,2) not null default 0,
  opening_you_owe numeric(12,2) not null default 0,
  created_at timestamptz not null default now()
);

-- ================= Daan Fund (fully separate) =================
create table if not exists public.daan_fund (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  -- 'deposit' | 'donation' | 'fee' | 'adjustment'
  type text not null,
  amount numeric(12,2) not null,
  section text not null default '',
  note text default '',
  created_at timestamptz not null default now()
);
create index if not exists daan_fund_date_idx on public.daan_fund (date);

-- ================= Investments =================
create table if not exists public.investments (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  symbol text,
  shares numeric(12,4) not null default 0,
  avg_cost numeric(12,4),
  current_price numeric(12,4),
  cash_balance numeric(12,2) not null default 0,
  kind text not null default 'share', -- 'share' | 'fund' | 'sip'
  note text default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.share_prices (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  symbol text not null,
  price numeric(12,2) not null,
  created_at timestamptz not null default now()
);
create index if not exists share_prices_symbol_date_idx on public.share_prices (symbol, date);

create table if not exists public.dividends (
  id uuid primary key default gen_random_uuid(),
  company text not null,
  amount numeric(12,2) not null,
  gross_amount numeric(12,2),
  tax numeric(12,2),
  payment_date date,
  status text not null default 'upcoming', -- 'upcoming' | 'received'
  note text default '',
  created_at timestamptz not null default now()
);

-- ================= Notes / Special Days / Settings =================
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.special_days (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  title text not null,
  type text not null default 'Birthday',
  note text default '',
  created_at timestamptz not null default now()
);

create table if not exists public.settings (
  key text primary key,
  value text not null default '',
  updated_at timestamptz not null default now()
);

-- ================= Market (Phase 3) =================
create table if not exists public.market_analysis (
  id uuid primary key default gen_random_uuid(),
  symbol text not null,
  sessions int,
  verdict text,
  is_halal boolean,
  updated_at timestamptz not null default now()
);

create table if not exists public.market_history (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  symbol text not null,
  open numeric(12,2),
  high numeric(12,2),
  low numeric(12,2),
  close numeric(12,2),
  volume numeric(18,2)
);
create index if not exists market_history_symbol_date_idx on public.market_history (symbol, date);

-- ================= RLS: only Masum =================
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.expenses enable row level security;
alter table public.income enable row level security;
alter table public.invest_tx enable row level security;
alter table public.transfers enable row level security;
alter table public.loans enable row level security;
alter table public.loan_people enable row level security;
alter table public.daan_fund enable row level security;
alter table public.investments enable row level security;
alter table public.share_prices enable row level security;
alter table public.dividends enable row level security;
alter table public.notes enable row level security;
alter table public.special_days enable row level security;
alter table public.settings enable row level security;
alter table public.market_analysis enable row level security;
alter table public.market_history enable row level security;

-- One policy per table: admin (Masum) full access. No public access.
do $$
declare t text;
begin
  foreach t in array array[
    'accounts','categories','expenses','income','invest_tx','transfers','loans',
    'loan_people','daan_fund','investments','share_prices','dividends',
    'notes','special_days','settings','market_analysis','market_history'
  ] loop
    execute format(
      'drop policy if exists "Admin can manage %1$s" on public.%1$s',
      t);
    execute format(
      'create policy "Admin can manage %1$s" on public.%1$s ' ||
      'for all to authenticated ' ||
      'using ((auth.jwt() ->> ''email'') = ''itsmbillah@gmail.com'') ' ||
      'with check ((auth.jwt() ->> ''email'') = ''itsmbillah@gmail.com'')',
      t);
  end loop;
end $$;
