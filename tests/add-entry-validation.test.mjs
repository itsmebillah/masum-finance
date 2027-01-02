// Unit tests for supabase/functions/add-entry/validation.ts
// Run: node --test tests/add-entry-validation.test.mjs   (Node 22.6+ strips types)
import test from "node:test";
import assert from "node:assert/strict";
import { validateEntry } from "../supabase/functions/add-entry/validation.ts";

const expense = {
  type: "expense",
  date: "2027-01-02",
  category: "Dining Out",
  details: "lunch",
  amount: 120.5,
  payment_method: "cash",
  account: "Cash",
};

test("valid expense maps to add_expense params", () => {
  const r = validateEntry({ ...expense, request_id: "req-1" });
  assert.equal(r.ok, true);
  assert.equal(r.entry.rpc, "add_expense");
  assert.equal(r.entry.requestId, "req-1");
  assert.deepEqual(r.entry.params, {
    p_date: "2027-01-02",
    p_category: "Dining Out",
    p_details: "lunch",
    p_amount: 120.5,
    p_payment_method: "cash",
    p_account: "Cash",
    p_is_one_time: false,
    p_doc_url: null,
  });
});

test("non-object bodies are rejected instead of crashing", () => {
  for (const body of [null, [], "expense", 42, undefined]) {
    const r = validateEntry(body);
    assert.equal(r.ok, false, JSON.stringify(body));
  }
});

test("account and category are trimmed (exact-name match in the app)", () => {
  const r = validateEntry({ ...expense, account: "  Cash  ", category: " Dining Out " });
  assert.equal(r.ok, true);
  assert.equal(r.entry.params.p_account, "Cash");
  assert.equal(r.entry.params.p_category, "Dining Out");
});

test("non-string fields are rejected, never String()-coerced", () => {
  for (const patch of [
    { category: { name: "Dining Out" } },
    { account: 123 },
    { details: ["lunch"] },
    { doc_url: { url: "x" } },
  ]) {
    const r = validateEntry({ ...expense, ...patch });
    assert.equal(r.ok, false, JSON.stringify(patch));
  }
});

test("missing or blank required fields are rejected", () => {
  for (const patch of [{ category: "" }, { category: "   " }, { account: undefined }]) {
    assert.equal(validateEntry({ ...expense, ...patch }).ok, false);
  }
});

test("is_one_time string 'false' stays false, 'true' and true are true", () => {
  assert.equal(validateEntry({ ...expense, is_one_time: "false" }).entry.params.p_is_one_time, false);
  assert.equal(validateEntry({ ...expense, is_one_time: "true" }).entry.params.p_is_one_time, true);
  assert.equal(validateEntry({ ...expense, is_one_time: true }).entry.params.p_is_one_time, true);
});

test("amount rules: positive, max 2 decimals, numeric string still ok", () => {
  assert.equal(validateEntry({ ...expense, amount: "100" }).ok, true);
  for (const amount of [0, -5, 10.999, "1,000", "abc", null, undefined, 12345678901]) {
    assert.equal(validateEntry({ ...expense, amount }).ok, false, String(amount));
  }
});

test("date must be a real calendar date", () => {
  assert.equal(validateEntry({ ...expense, date: "2026-02-30" }).ok, false);
  assert.equal(validateEntry({ ...expense, date: "02-01-2027" }).ok, false);
  assert.equal(validateEntry({ ...expense, date: "2024-02-29" }).ok, true);
});

test("request_id must be a usable string when provided", () => {
  assert.equal(validateEntry({ ...expense, request_id: 123 }).ok, false);
  assert.equal(validateEntry({ ...expense, request_id: "  " }).ok, false);
  assert.equal(validateEntry({ ...expense, request_id: "x".repeat(201) }).ok, false);
  const noId = validateEntry(expense);
  assert.equal(noId.ok, true);
  assert.equal(noId.entry.requestId, null);
});

test("transfer: same account after trimming is rejected", () => {
  const base = { type: "transfer", date: "2027-01-02", amount: 500 };
  assert.equal(validateEntry({ ...base, from_account: "Cash", to_account: " Cash " }).ok, false);
  const ok = validateEntry({ ...base, from_account: "Brac", to_account: "Cash", note: "atm" });
  assert.equal(ok.ok, true);
  assert.equal(ok.entry.rpc, "add_transfer");
  assert.equal(ok.entry.params.p_details, "atm");
});

test("loan: loan_type whitelist and required person/account", () => {
  const base = { type: "loan", date: "2027-01-02", amount: 2000, person: "Tauhid", account: "DBBL" };
  assert.equal(validateEntry({ ...base, loan_type: "lent" }).ok, false);
  assert.equal(validateEntry({ ...base, loan_type: "Lent", person: " " }).ok, false);
  const ok = validateEntry({ ...base, loan_type: "Received Back" });
  assert.equal(ok.ok, true);
  assert.equal(ok.entry.params.p_type, "Received Back");
});

test("daan: deposit requires from_account, donation does not", () => {
  const base = { type: "daan", date: "2027-01-02", amount: 20 };
  assert.equal(validateEntry({ ...base, daan_type: "deposit" }).ok, false);
  const dep = validateEntry({ ...base, daan_type: "deposit", from_account: "DBBL" });
  assert.equal(dep.ok, true);
  assert.equal(dep.entry.params.p_from_account, "DBBL");
  const don = validateEntry({ ...base, daan_type: "donation" });
  assert.equal(don.ok, true);
  assert.equal(don.entry.params.p_from_account, null);
  assert.equal(validateEntry({ ...base, daan_type: "gift" }).ok, false);
});

test("unknown type is rejected", () => {
  assert.equal(validateEntry({ ...expense, type: "refund" }).ok, false);
  assert.equal(validateEntry({ ...expense, type: 7 }).ok, false);
});
