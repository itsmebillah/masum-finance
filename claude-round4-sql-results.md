# Masum Finance — Claude Round 4 SQL Results (11 Dec 2026)

These are the results of the four SQL queries Claude asked for, plus the final
verification checks. All queries were run read-only in the Supabase SQL Editor
for project masum-finance (ref bahhyprccsdzmhwdsiod). No data was changed.

## Query 1 — Policies (38 rows)

Every one of the 17 public tables has exactly 2 policies:

- `Admin can manage <table>` — authenticated, ALL, JWT email must equal
  itsmbillah@gmail.com.
- `Temp review anon read <table>` — anon, SELECT, qual = true.

Tables: accounts, categories, expenses, income, invest_tx, transfers, loans,
loan_people, daan_fund, investments, share_prices, dividends, notes,
special_days, settings, market_analysis, market_history.

The 17 "Temp review anon read" policies are INTENTIONAL for this review.
They will be dropped when review mode is restored.

Storage (receipts bucket), 4 policies:

- Admin receipts delete — authenticated, admin email only.
- Admin receipts read — authenticated, admin email only.
- Admin receipts upload — authenticated, admin email only.
- `Authenticated users can upload receipts` — authenticated, INSERT, only
  requires bucket_id = 'receipts'. This is BROADER than intended: any
  authenticated user may upload to the receipts bucket, not only Masum.
  The admin-only upload policy already exists, so this broad policy is
  redundant. It should be dropped.

## Query 2 — Functions (7 rows, all SECURITY DEFINER with email/role guard)

- add_daan(date, text, numeric, text, text, text) — 6 args, includes p_from_account.
- add_expense(date, text, text, numeric, text, text, boolean, text).
- add_income(date, text, text, numeric, text, text, text).
- add_loan(date, text, text, numeric, text, text, text).
- add_transfer(date, text, text, numeric, text).
- adjust_account_balance(text, numeric).
- restore_backup(jsonb).

Grants: the six add_*/restore functions are granted EXECUTE to postgres,
authenticated and service_role. adjust_account_balance was granted to anon
(PUBLIC) in the earlier snapshot; it has since been revoked (see verification
below).

Important: an earlier snapshot of add_daan (read 19:33-19:38 UTC, before the
final SQL run finished) still showed the OLD body (City Bank credited before
the source debited, no from_balance return). The final verification below
confirms the CURRENT live body has the alphabetical lock order. The same
applies to restore_backup: an earlier snapshot showed the old `p_backup ?`
guards and a duplicate accounts/categories block; the current file deletes
accounts/categories ONCE each, and the verification below confirms the
jsonb_typeof guards are live.

add_income takes p_payment_method but never uses it in the body, and only
checks that the category is non-empty rather than validating it against the
categories table. The income table has NO payment_method column, so this is
a harmless unused parameter, not a bug.

## Query 3 — RLS (18 tables, all enabled)

RLS is enabled on all 18 public tables, including api_requests.

api_requests has RLS enabled but NO policies, so no anon/authenticated role
can access it through a policy. Only service_role (Edge Function) can touch
it, which is correct because only the Edge Function uses it for idempotency.

## Query 4 — Storage buckets

The receipts bucket is private (public = false). Confirmed.

## Final live verification (after the last SQL deploy, 11 Dec 2026)

1. add_daan alphabetical lock order:
   `SELECT pg_get_functiondef(oid) LIKE '%v_from < ''City Bank''%' FROM pg_proc WHERE proname='add_daan';` = **true**.
2. restore_backup jsonb_typeof array guards:
   `SELECT pg_get_functiondef(oid) LIKE '%jsonb_typeof(p_backup%' FROM pg_proc WHERE proname='restore_backup';` = **true**.
3. adjust_account_balance anon revoked:
   `SELECT proacl FROM pg_proc WHERE proname='adjust_account_balance';` =
   `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`.
   No anon entry. adjust_account_balance now has `SET search_path = public`.

## Database state (verified 11 Dec 2026, from the 6 Dec statements)

Investments:

- LHB: 37 shares, avg cost 54.42, current price 50.00.
- OLYMPIC: 15 shares, avg cost 144.31, current price 138.30.
- Shanta Amanah Shariah Fund: 746 units, avg cost 10.7238, current price 10.69
  (9 Dec NAV; the 6 Dec statement NAV 10.70 is older, do not overwrite).
- SQURPHARMA: 8 shares, avg cost 223.89, current price 213.30.

share_prices (6 rows):

- 2026-12-06: LHB 48.90, OLYMPIC 136.10, SQURPHARMA 211.80.
- 2026-12-10: LHB 50.00, OLYMPIC 138.30, SQURPHARMA 213.30.

Accounts: BRAC EPL (ODS2066) cash 30.82; Shanta Securities (S01661) cash 99.67.

Dividends: LHB 37.00 (10 Dec 2026), OLYMPIC 53.00 (29 Dec 2026),
SQURPHARMA 104.00 (14 Jan 2027).

Fixed Income Fund surrender: income row 30 Nov 2026, Refund/Cashback 3,976.18,
account Brac, details "Shanta Fixed Income Fund - closed, 1% charge".
Already recorded.

## What is still open (for the reviewer to note, not to fix unasked)

- The broad "Authenticated users can upload receipts" storage policy (see above).
- The Edge Function (supabase/functions/add-entry/index.ts) has the R5
  idempotency-claim fix in source but the redeploy status must be confirmed
  in the Supabase dashboard.
- Supabase Auth public signups are still enabled (Create Account UI was
  removed, but the Auth API can still create accounts).
- Temp review mode (password off + 17 anon SELECT policies) is still on
  and will be restored at the very end of the review.
