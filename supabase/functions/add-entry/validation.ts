// Pure request validation for the add-entry Edge Function.
//
// Kept separate from index.ts (which talks to Supabase) so it can be unit
// tested with plain Node: tests/add-entry-validation.test.mjs.
//
// Why this exists (2 Jan 2027): index.ts used to claim the idempotency
// request_id FIRST and validate type-specific fields afterwards. A request
// that failed validation (missing category, bad loan_type, ...) returned 400
// but left its claim row behind as {pending:true}, so a corrected retry with
// the same request_id hit 409 "already being processed" forever and the entry
// could never be saved under that id. Validating everything up front, before
// the claim, removes that trap.
//
// It also tightens field handling that used to corrupt or reject real
// entries:
// - a null / array / string JSON body crashed on body.type (unhandled 500);
// - non-string fields were String()-coerced, so an object category was saved
//   as "[object Object]";
// - account/category names were passed through untrimmed, and account names
//   must match the app exactly, so " Cash " failed in the RPC with a generic
//   500 instead of a clear 400;
// - a numeric request_id was silently ignored, quietly disabling the
//   duplicate protection the client thought it had.

export type ValidatedEntry = {
  rpc: string;
  params: Record<string, unknown>;
  requestId: string | null;
};

export type ValidationResult =
  | { ok: true; entry: ValidatedEntry }
  | { ok: false; error: string };

const LOAN_TYPES = ["Lent", "Received Back", "Borrowed", "Repayment"];
const DAAN_TYPES = ["deposit", "donation", "fee"];
const ENTRY_TYPES = ["expense", "income", "transfer", "loan", "daan"];

function fail(error: string): ValidationResult {
  return { ok: false, error };
}

// Required string field: must actually be a string, trimmed, non-empty.
function reqString(
  body: Record<string, unknown>,
  key: string,
): { value: string } | { error: string } {
  const raw = body[key];
  if (typeof raw !== "string" || !raw.trim()) {
    return { error: `${key} is required and must be a non-empty string` };
  }
  return { value: raw.trim() };
}

// Optional string field: absent/null becomes the fallback; a present value
// must be a string (numbers/objects are rejected, never String()-coerced).
function optString(
  body: Record<string, unknown>,
  key: string,
  fallback: string,
): { value: string } | { error: string } {
  const raw = body[key];
  if (raw === undefined || raw === null) return { value: fallback };
  if (typeof raw !== "string") {
    return { error: `${key} must be a string` };
  }
  return { value: raw.trim() };
}

export function validateEntry(body: unknown): ValidationResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return fail("Request body must be a JSON object");
  }
  const b = body as Record<string, unknown>;

  const type = typeof b.type === "string" ? b.type.trim().toLowerCase() : "";
  if (!ENTRY_TYPES.includes(type)) {
    return fail("type must be expense / income / transfer / loan / daan");
  }

  // Date must be a real calendar date, not just the right shape
  // (2026-02-30 must not slip through). Unchanged from the F05 fix.
  const date = typeof b.date === "string" ? b.date.trim() : "";
  const dateObj = new Date(`${date}T00:00:00.000Z`);
  const validDate =
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(dateObj.getTime()) &&
    dateObj.toISOString().slice(0, 10) === date;
  if (!validDate) return fail("Invalid calendar date. Use YYYY-MM-DD.");

  // Amount: positive, at most 2 decimals, inside numeric(12,2).
  // A numeric string ("100") stays accepted, as before.
  const amountText = String(b.amount ?? "").trim();
  const validAmountFormat = /^\d{1,10}(\.\d{1,2})?$/.test(amountText);
  const cents = validAmountFormat ? Math.round(Number(amountText) * 100) : NaN;
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 999999999999) {
    return fail("Amount must be positive and within the supported limit.");
  }
  const amount = cents / 100;

  // request_id is optional, but when sent it must be usable: silently
  // ignoring a malformed one would disable duplicate protection without
  // telling the client.
  let requestId: string | null = null;
  if (b.request_id !== undefined && b.request_id !== null) {
    if (typeof b.request_id !== "string" || !b.request_id.trim()) {
      return fail("request_id must be a non-empty string when provided");
    }
    requestId = b.request_id.trim();
    if (requestId.length > 200) {
      return fail("request_id must be at most 200 characters");
    }
  }

  if (type === "expense" || type === "income") {
    const category = reqString(b, "category");
    if ("error" in category) return fail(category.error);
    const account = reqString(b, "account");
    if ("error" in account) return fail(account.error);
    const details = optString(b, "details", "");
    if ("error" in details) return fail(details.error);

    if (type === "expense") {
      const method = optString(b, "payment_method", "cash");
      if ("error" in method) return fail(method.error);
      const docUrl = optString(b, "doc_url", "");
      if ("error" in docUrl) return fail(docUrl.error);
      return {
        ok: true,
        entry: {
          rpc: "add_expense",
          requestId,
          params: {
            p_date: date,
            p_category: category.value,
            p_details: details.value,
            p_amount: amount,
            p_payment_method: method.value || "cash",
            p_account: account.value,
            // A string "false" must NOT become true (B12, 11 Dec 2026).
            p_is_one_time: b.is_one_time === true || b.is_one_time === "true",
            p_doc_url: docUrl.value || null,
          },
        },
      };
    }

    const note = optString(b, "note", "");
    if ("error" in note) return fail(note.error);
    const method = optString(b, "payment_method", "");
    if ("error" in method) return fail(method.error);
    return {
      ok: true,
      entry: {
        rpc: "add_income",
        requestId,
        params: {
          p_date: date,
          p_category: category.value,
          p_details: details.value,
          p_amount: amount,
          p_payment_method: method.value,
          p_account: account.value,
          p_note: note.value,
        },
      },
    };
  }

  if (type === "transfer") {
    const from = reqString(b, "from_account");
    if ("error" in from) return fail(from.error);
    const to = reqString(b, "to_account");
    if ("error" in to) return fail(to.error);
    // Compare AFTER trimming: "Cash" vs " Cash " is the same account.
    if (from.value === to.value) {
      return fail("from and to accounts must differ");
    }
    const note = optString(b, "note", "");
    if ("error" in note) return fail(note.error);
    const details = optString(b, "details", "");
    if ("error" in details) return fail(details.error);
    return {
      ok: true,
      entry: {
        rpc: "add_transfer",
        requestId,
        params: {
          p_date: date,
          p_from_account: from.value,
          p_to_account: to.value,
          p_amount: amount,
          p_details: note.value || details.value,
        },
      },
    };
  }

  if (type === "loan") {
    const rawType = b.loan_type ?? b.subtype;
    const loanType = typeof rawType === "string" ? rawType.trim() : "";
    if (!LOAN_TYPES.includes(loanType)) {
      return fail("loan_type must be Lent / Received Back / Borrowed / Repayment");
    }
    const person = reqString(b, "person");
    if ("error" in person) return fail(person.error);
    const account = reqString(b, "account");
    if ("error" in account) return fail(account.error);
    const note = optString(b, "note", "");
    if ("error" in note) return fail(note.error);
    const docUrl = optString(b, "doc_url", "");
    if ("error" in docUrl) return fail(docUrl.error);
    return {
      ok: true,
      entry: {
        rpc: "add_loan",
        requestId,
        params: {
          p_date: date,
          p_person: person.value,
          p_type: loanType,
          p_amount: amount,
          p_account: account.value,
          p_note: note.value,
          p_doc_url: docUrl.value || null,
        },
      },
    };
  }

  // type === "daan"
  const rawDaanType = b.daan_type ?? b.subtype ?? "deposit";
  const daanType =
    typeof rawDaanType === "string" ? rawDaanType.trim().toLowerCase() : "";
  if (!DAAN_TYPES.includes(daanType)) {
    return fail("daan type must be deposit / donation / fee");
  }
  // A deposit debits a source account and credits City Bank (B2).
  let fromAccount: string | null = null;
  if (daanType === "deposit") {
    const from = reqString(b, "from_account");
    if ("error" in from) {
      return fail("from_account is required for a daan deposit");
    }
    fromAccount = from.value;
  }
  const section = optString(b, "section", "");
  if ("error" in section) return fail(section.error);
  const note = optString(b, "note", "");
  if ("error" in note) return fail(note.error);
  return {
    ok: true,
    entry: {
      rpc: "add_daan",
      requestId,
      params: {
        p_date: date,
        p_type: daanType,
        p_amount: amount,
        p_section: section.value,
        p_note: note.value,
        p_from_account: fromAccount,
      },
    },
  };
}
