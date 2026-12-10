// Personal Finance App - AI Entry API (Supabase Edge Function)
// Function name: add-entry
// URL: https://bahhyprccsdzmhwdsiod.supabase.co/functions/v1/add-entry
//
// Auth: header `x-api-key: <key>`. Validated against secret FINANCE_API_KEY.
// Uses transactional Postgres RPCs (`add_expense`, `add_income`, `add_transfer`,
// `add_loan`, `add_daan`) via service_role so every entry + balance update
// executes atomically in a single database transaction.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-api-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const API_KEY = Deno.env.get("FINANCE_API_KEY") ?? "";

const round2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

async function callRpc(fnName: string, params: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const pgMsg = parsed && typeof parsed.message === "string" ? parsed.message : text.slice(0, 200);
    throw new Error(`${fnName} -> ${res.status} ${pgMsg}`);
  }
  return parsed;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  if (!API_KEY) return json({ ok: false, error: "API key not configured on server" }, 500);

  const key = req.headers.get("x-api-key") || "";
  if (key !== API_KEY) return json({ ok: false, error: "Unauthorized: bad or missing x-api-key" }, 401);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "Supabase not configured on server" }, 500);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const type = String(body.type || "").toLowerCase();
  const amount = round2(body.amount);
  const date = String(body.date || "");

  /* GPT F05 (11 Dec 2026): validate that the date is a real calendar date
     (not just the right shape) and that the amount is a positive number
     with at most 2 decimals inside the database numeric(12,2) range. */
  const dateObj = new Date(`${date}T00:00:00.000Z`);
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(dateObj.getTime()) && dateObj.toISOString().slice(0, 10) === date;
  if (!validDate) return json({ ok: false, error: "Invalid calendar date. Use YYYY-MM-DD." }, 400);
  const amountText = String(body.amount ?? "").trim();
  const validAmountFormat = /^\d{1,10}(\.\d{1,2})?$/.test(amountText);
  const cents = validAmountFormat ? Math.round(Number(amountText) * 100) : NaN;
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 999999999999) {
    return json({ ok: false, error: "Amount must be positive and within the supported limit." }, 400);
  }

  /* B12 / F05 (Claude + GPT, 11 Dec 2026): idempotency. If the AI client
     sends a request_id and retries after a timeout, the same entry must
     not be created twice. The api_requests table stores each completed
     request; a repeat returns the original result. Clients that do not
     send request_id are unaffected. */
  const requestId = typeof body.request_id === "string" && body.request_id.trim() ? body.request_id.trim() : null;
  async function lookupRequest(id: string) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/api_requests?request_id=eq.${encodeURIComponent(id)}&select=response`, {
      headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY },
    });
    if (!res.ok) return null;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length ? rows[0].response : null;
  }
  /* GPT Round 4 (Low): the old check-then-insert had a race — two parallel
     retries with the same request_id could both pass the lookup before
     either stored a response, and both would write money. Claim the id
     FIRST with a pending row (unique primary key). Only the request that
     creates the row proceeds; the other gets the stored response or a
     409 to retry. */
  async function claimRequest(id: string): Promise<boolean> {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/api_requests`, {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: "Bearer " + SERVICE_KEY,
        "Content-Type": "application/json",
        Prefer: "return=representation,resolution=ignore-duplicates",
      },
      body: JSON.stringify({ request_id: id, response: { pending: true } }),
    });
    if (!res.ok) return false;
    const rows = await res.json().catch(() => null);
    return Array.isArray(rows) && rows.length > 0;
  }
  async function updateRequest(id: string, response: Record<string, unknown>) {
    await fetch(`${SUPABASE_URL}/rest/v1/api_requests?request_id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: "Bearer " + SERVICE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ response }),
    });
  }
  async function deleteRequest(id: string) {
    await fetch(`${SUPABASE_URL}/rest/v1/api_requests?request_id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY },
    });
  }
  if (requestId) {
    const claimed = await claimRequest(requestId);
    if (!claimed) {
      const prev = await lookupRequest(requestId);
      if (prev && !(prev as Record<string, unknown>).pending) {
        return json({ ...(prev as Record<string, unknown>), duplicate: true });
      }
      return json({ ok: false, error: "This request is already being processed. Please retry in a moment." }, 409);
    }
  }

  try {
    let result: Record<string, unknown> | null = null;

    if (type === "expense") {
      if (!body.category) return json({ ok: false, error: "category is required" }, 400);
      if (!body.account) return json({ ok: false, error: "account is required" }, 400);
      /* B12 (Claude, 11 Dec 2026): a string "false" must NOT become true.
         The old !!body.is_one_time turned the string "false" into true,
         marking a normal expense as one-time. */
      result = await callRpc("add_expense", {
        p_date: date,
        p_category: String(body.category),
        p_details: String(body.details || ""),
        p_amount: amount,
        p_payment_method: String(body.payment_method || "cash"),
        p_account: String(body.account),
        p_is_one_time: body.is_one_time === true || body.is_one_time === "true",
        p_doc_url: body.doc_url ? String(body.doc_url) : null,
      });
    } else if (type === "income") {
      if (!body.category) return json({ ok: false, error: "category is required" }, 400);
      if (!body.account) return json({ ok: false, error: "account is required" }, 400);
      result = await callRpc("add_income", {
        p_date: date,
        p_category: String(body.category),
        p_details: String(body.details || ""),
        p_amount: amount,
        p_payment_method: String(body.payment_method || ""),
        p_account: String(body.account),
        p_note: body.note ? String(body.note) : "",
      });
    } else if (type === "transfer") {
      if (!body.from_account || !body.to_account) {
        return json({ ok: false, error: "from_account and to_account are required" }, 400);
      }
      if (body.from_account === body.to_account) {
        return json({ ok: false, error: "from and to accounts must differ" }, 400);
      }
      result = await callRpc("add_transfer", {
        p_date: date,
        p_from_account: String(body.from_account),
        p_to_account: String(body.to_account),
        p_amount: amount,
        p_details: String(body.note ?? body.details ?? ""),
      });
    } else if (type === "loan") {
      const lt = String(body.loan_type || body.subtype || "");
      if (!["Lent", "Received Back", "Borrowed", "Repayment"].includes(lt)) {
        return json({ ok: false, error: "loan_type must be Lent / Received Back / Borrowed / Repayment" }, 400);
      }
      if (!body.person) return json({ ok: false, error: "person is required" }, 400);
      if (!body.account) return json({ ok: false, error: "account is required" }, 400);
      result = await callRpc("add_loan", {
        p_date: date,
        p_person: String(body.person),
        p_type: lt,
        p_amount: amount,
        p_account: String(body.account),
        p_note: String(body.note || ""),
        p_doc_url: body.doc_url ? String(body.doc_url) : null,
      });
    } else if (type === "daan") {
      const dtype = String(body.daan_type || body.subtype || "deposit");
      if (!["deposit", "donation", "fee"].includes(dtype)) {
        return json({ ok: false, error: "daan type must be deposit / donation / fee" }, 400);
      }
      /* B2 (Claude, 11 Dec 2026): a deposit needs a source account. The
         RPC debits the source and credits City Bank. */
      if (dtype === "deposit" && !body.from_account) {
        return json({ ok: false, error: "from_account is required for a daan deposit" }, 400);
      }
      result = await callRpc("add_daan", {
        p_date: date,
        p_type: dtype,
        p_amount: amount,
        p_section: String(body.section || ""),
        p_note: String(body.note || ""),
        p_from_account: dtype === "deposit" ? String(body.from_account) : null,
      });
    } else {
      return json({ ok: false, error: "type must be expense / income / transfer / loan / daan" }, 400);
    }

    const id = result && typeof result.id === "string" ? result.id : null;
    const out = { ok: true, id };
    if (requestId) await updateRequest(requestId, out);
    return json(out);
  } catch (e) {
    /* GPT Round 4: release the idempotency claim on failure so a retry
       with the same request_id can proceed instead of hitting a 409. */
    if (requestId) await deleteRequest(requestId);
    /* B12 / GPT F05 (11 Dec 2026): do not expose internal database error
       messages in the public response. The detail stays in the server
       logs; the client gets a generic message. */
    console.error("add-entry failed:", e);
    return json({ ok: false, error: "Entry could not be saved. Please retry or contact the administrator." }, 500);
  }
});
