// Personal Finance App - AI Entry API (Supabase Edge Function)
// Function name: add-entry
// URL: https://bahhyprccsdzmhwdsiod.supabase.co/functions/v1/add-entry
//
// Purpose (Masum, 9 Dec 2026): let ANY AI assistant add entries - expense,
// income, transfer, loan, daan - not just the app's own forms. Any AI that
// has the API key can POST here. The key stays with Masum.
//
// Auth: header `x-api-key: <key>`. The key is stored as the Edge Function
// secret FINANCE_API_KEY (never in code, never in chat). Wrong/missing key
// -> 401. No other auth is needed; the function uses the service_role key
// (secret SUPABASE_SERVICE_ROLE_KEY) server-side, so RLS is bypassed only
// after the API key check passes.
//
// Deploy: Supabase Dashboard -> Edge Functions -> Create "add-entry", paste
// this file, set secrets FINANCE_API_KEY + SUPABASE_SERVICE_ROLE_KEY, Deploy.
// (Supabase CLI alternative: `supabase functions deploy add-entry --no-verify-jwt`)
// The function writes to the SAME tables the app uses and updates account
// balances EXACTLY like the app's entry forms do (see app/index.html
// submitEntry + updateAccount). Keep them in sync.
//
// Request: POST, Content-Type: application/json
//   { "type": "expense"|"income"|"transfer"|"loan"|"daan", ...fields }
// Response: { "ok": true, "id": "<new row id>" } or
//   { "ok": false, "error": "<message>" } with HTTP 400/401/500.
//
// Fields per type (same names as the app forms):
//   expense:  date, category, details, amount, payment_method, account,
//             is_one_time (bool, optional), doc_url (optional)
//   income:   date, category, details, amount, account
//   transfer: date, from_account, to_account, amount, note (optional)
//   loan:     date, type ("Lent"|"Received Back"|"Borrowed"|"Repayment"),
//             person, amount, account, note (optional), doc_url (optional)
//   daan:     date, type ("deposit"|"donation"|"fee"), amount,
//             section (optional), note (optional)
//
// Balance rules (mirror the app):
//   expense -> account -= amount
//   income  -> account += amount
//   transfer -> from -= amount, to += amount
//   loan    -> Lent/Repayment: account -= amount; Borrowed/Received Back:
//              account += amount. New person gets a loan_people row (0/0).
//   daan    -> deposit: City Bank += amount; donation/fee: City Bank -= amount

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-api-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const API_KEY = Deno.env.get("FINANCE_API_KEY") ?? "";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

async function rest(method, table, body, query = "") {
  const res = await fetch(SUPABASE_URL + "/rest/v1/" + table + query, {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(method + " " + table + " -> " + res.status + " " + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}

async function updateAccount(name, delta) {
  // Atomic server-side increment (Gemini audit 1.1): the old GET-balance /
  // compute / PATCH lost updates when two requests overlapped (caused a real
  // 40 BDT Cash error). The RPC updates balance = balance + delta in one
  // atomic statement and throws if the account does not exist.
  const res = await fetch(SUPABASE_URL + "/rest/v1/rpc/adjust_account_balance", {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({ p_account_name: name, p_delta: round2(delta) }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error("adjust_account_balance -> " + res.status + " " + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}

async function accountExists(name) {
  const rows = await rest("GET", "accounts", null, "?name=eq." + encodeURIComponent(name) + "&select=id");
  return !!(rows && rows.length);
}

async function categoryExists(name) {
  const rows = await rest("GET", "categories", null, "?name=eq." + encodeURIComponent(name) + "&select=id");
  return !!(rows && rows.length);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  if (!API_KEY) return json({ ok: false, error: "API key not configured on server" }, 500);
  const key = req.headers.get("x-api-key") || "";
  if (key !== API_KEY) return json({ ok: false, error: "Unauthorized: bad or missing x-api-key" }, 401);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "Supabase not configured on server" }, 500);

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }
  const type = String(body.type || "").toLowerCase();
  // Gemini audit 2.6: round the amount to 2 decimals up front so the stored
  // row and the balance delta can never disagree by a fraction of a paisa.
  const amount = round2(Number(body.amount));
  const date = String(body.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ ok: false, error: "date must be YYYY-MM-DD" }, 400);
  if (!(amount > 0)) return json({ ok: false, error: "amount must be > 0" }, 400);

  try {
    let inserted;
    if (type === "expense") {
      if (!body.category) return json({ ok: false, error: "category is required" }, 400);
      if (!body.account) return json({ ok: false, error: "account is required" }, 400);
      // Gemini audit 1.2/2.6: validate BEFORE inserting, so a bad account or
      // category cannot leave an orphaned row with no balance update.
      if (!(await accountExists(body.account))) return json({ ok: false, error: "account not found: " + body.account }, 400);
      if (!(await categoryExists(body.category))) return json({ ok: false, error: "category not found: " + body.category }, 400);
      inserted = await rest("POST", "expenses", {
        date,
        category: body.category,
        details: body.details || "",
        amount,
        payment_method: body.payment_method || "cash",
        account: body.account,
        is_one_time: !!body.is_one_time,
        doc_url: body.doc_url || null,
      });
      await updateAccount(body.account, -amount);
    } else if (type === "income") {
      if (!body.category) return json({ ok: false, error: "category is required" }, 400);
      if (!body.account) return json({ ok: false, error: "account is required" }, 400);
      if (!(await accountExists(body.account))) return json({ ok: false, error: "account not found: " + body.account }, 400);
      if (!(await categoryExists(body.category))) return json({ ok: false, error: "category not found: " + body.category }, 400);
      inserted = await rest("POST", "income", {
        date,
        category: body.category,
        details: body.details || "",
        amount,
        account: body.account,
      });
      await updateAccount(body.account, amount);
    } else if (type === "transfer") {
      if (!body.from_account || !body.to_account) return json({ ok: false, error: "from_account and to_account are required" }, 400);
      if (body.from_account === body.to_account) return json({ ok: false, error: "from and to accounts must differ" }, 400);
      // Gemini audit 1.2: check BOTH accounts exist before inserting. The old
      // code debited from_account and only then discovered a bad to_account,
      // so the money vanished from from_account with no credit anywhere.
      if (!(await accountExists(body.from_account))) return json({ ok: false, error: "from_account not found: " + body.from_account }, 400);
      if (!(await accountExists(body.to_account))) return json({ ok: false, error: "to_account not found: " + body.to_account }, 400);
      inserted = await rest("POST", "transfers", {
        date,
        from_account: body.from_account,
        to_account: body.to_account,
        amount,
        note: body.note || "",
      });
      await updateAccount(body.from_account, -amount);
      await updateAccount(body.to_account, amount);
    } else if (type === "loan") {
      // Loan subtype lives in `loan_type` (the top-level `type` is "loan").
      const lt = String(body.loan_type || body.subtype || "");
      if (!["Lent", "Received Back", "Borrowed", "Repayment"].includes(lt)) return json({ ok: false, error: "loan_type must be Lent / Received Back / Borrowed / Repayment" }, 400);
      if (!body.person) return json({ ok: false, error: "person is required" }, 400);
      if (!body.account) return json({ ok: false, error: "account is required" }, 400);
      if (!(await accountExists(body.account))) return json({ ok: false, error: "account not found: " + body.account }, 400);
      inserted = await rest("POST", "loans", {
        date,
        type: lt,
        person: body.person,
        amount,
        account: body.account,
        note: body.note || "",
        doc_url: body.doc_url || null,
      });
      // Gemini audit 2.6: match the person case-insensitively so "Arif Bhai"
      // and "arif bhai" do not create duplicate loan_people rows.
      const people = await rest("GET", "loan_people", null, "?name=ilike." + encodeURIComponent(body.person) + "&select=id");
      if (!people || !people.length) {
        await rest("POST", "loan_people", { name: body.person, opening_owed_to_you: 0, opening_you_owe: 0 });
      }
      const ltl = lt.toLowerCase();
      const delta = (ltl === "lent" || ltl === "repayment") ? -amount : amount;
      await updateAccount(body.account, delta);
    } else if (type === "daan") {
      const dtype = String(body.daan_type || body.subtype || "deposit");
      if (!["deposit", "donation", "fee"].includes(dtype)) return json({ ok: false, error: "daan type must be deposit / donation / fee" }, 400);
      inserted = await rest("POST", "daan_fund", {
        date,
        type: dtype,
        amount,
        section: body.section || "",
        note: body.note || "",
      });
      await updateAccount("City Bank", dtype === "deposit" ? amount : -amount);
    } else {
      return json({ ok: false, error: "type must be expense / income / transfer / loan / daan" }, 400);
    }
    const id = inserted && inserted[0] ? inserted[0].id : null;
    return json({ ok: true, id });
  } catch (e) {
    return json({ ok: false, error: String(e && e.message ? e.message : e) }, 500);
  }
});
