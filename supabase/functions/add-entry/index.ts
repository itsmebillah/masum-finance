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

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ ok: false, error: "date must be YYYY-MM-DD" }, 400);
  if (!(amount > 0)) return json({ ok: false, error: "amount must be > 0" }, 400);

  try {
    let result: Record<string, unknown> | null = null;

    if (type === "expense") {
      if (!body.category) return json({ ok: false, error: "category is required" }, 400);
      if (!body.account) return json({ ok: false, error: "account is required" }, 400);
      result = await callRpc("add_expense", {
        p_date: date,
        p_category: String(body.category),
        p_details: String(body.details || ""),
        p_amount: amount,
        p_payment_method: String(body.payment_method || "cash"),
        p_account: String(body.account),
        p_is_one_time: !!body.is_one_time,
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
      result = await callRpc("add_daan", {
        p_date: date,
        p_type: dtype,
        p_amount: amount,
        p_section: String(body.section || ""),
        p_note: String(body.note || ""),
      });
    } else {
      return json({ ok: false, error: "type must be expense / income / transfer / loan / daan" }, 400);
    }

    const id = result && typeof result.id === "string" ? result.id : null;
    return json({ ok: true, id });
  } catch (e) {
    const msg = String(e && (e as Error).message ? (e as Error).message : e);
    return json({ ok: false, error: msg }, 500);
  }
});
