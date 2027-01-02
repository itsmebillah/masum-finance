// Personal Finance App - AI Entry API (Supabase Edge Function)
// Function name: add-entry
// URL: https://bahhyprccsdzmhwdsiod.supabase.co/functions/v1/add-entry
//
// Auth: header `x-api-key: <key>`. Validated against secret FINANCE_API_KEY.
// Uses transactional Postgres RPCs (`add_expense`, `add_income`, `add_transfer`,
// `add_loan`, `add_daan`) via service_role so every entry + balance update
// executes atomically in a single database transaction.

import { validateEntry } from "./validation.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-api-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const API_KEY = Deno.env.get("FINANCE_API_KEY") ?? "";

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

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  /* Validate EVERYTHING before claiming the idempotency request_id
     (2 Jan 2027). The old order claimed first and validated type-specific
     fields inside the try block; those 400 returns left the claim row as
     {pending:true} forever, so a corrected retry with the same request_id
     always hit 409 and the entry could never be saved under that id.
     See validation.ts for the full field rules. */
  const validated = validateEntry(body);
  if (!validated.ok) return json({ ok: false, error: validated.error }, 400);
  const { rpc, params, requestId } = validated.entry;

  /* B12 / F05 (Claude + GPT, 11 Dec 2026): idempotency. If the AI client
     sends a request_id and retries after a timeout, the same entry must
     not be created twice. The api_requests table stores each completed
     request; a repeat returns the original result. Clients that do not
     send request_id are unaffected. */
  async function lookupRequest(id: string) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/api_requests?request_id=eq.${encodeURIComponent(id)}&select=response`, {
      headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY },
    });
    if (!res.ok) return null;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length ? rows[0].response : null;
  }
  /* GPT Round 4 (Low): the old check-then-insert had a race, two parallel
     retries with the same request_id could both pass the lookup before
     either stored a response, and both would write money. Claim the id
     FIRST with a pending row (unique primary key). Only the request that
     creates the row proceeds; the other gets the stored response or a
     409 to retry.
     2 Jan 2027: a failed claim REQUEST (network/DB error) is now told apart
     from "someone else holds the claim". The old code treated both as
     not-claimed and answered 409 "already being processed" even when no
     request existed at all, which sends the client into a pointless retry
     loop against a server problem. */
  async function claimRequest(id: string): Promise<"claimed" | "exists" | "error"> {
    let res: Response;
    try {
      res = await fetch(`${SUPABASE_URL}/rest/v1/api_requests`, {
        method: "POST",
        headers: {
          apikey: SERVICE_KEY,
          Authorization: "Bearer " + SERVICE_KEY,
          "Content-Type": "application/json",
          Prefer: "return=representation,resolution=ignore-duplicates",
        },
        body: JSON.stringify({ request_id: id, response: { pending: true } }),
      });
    } catch (e) {
      console.error("add-entry claim failed:", e);
      return "error";
    }
    if (!res.ok) {
      console.error("add-entry claim failed:", res.status, (await res.text()).slice(0, 200));
      return "error";
    }
    const rows = await res.json().catch(() => null);
    return Array.isArray(rows) && rows.length > 0 ? "claimed" : "exists";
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
    const claim = await claimRequest(requestId);
    if (claim === "error") {
      return json({ ok: false, error: "Entry could not be saved. Please retry or contact the administrator." }, 503);
    }
    if (claim === "exists") {
      const prev = await lookupRequest(requestId);
      if (prev && !(prev as Record<string, unknown>).pending) {
        return json({ ...(prev as Record<string, unknown>), duplicate: true });
      }
      return json({ ok: false, error: "This request is already being processed. Please retry in a moment." }, 409);
    }
  }

  try {
    const result = await callRpc(rpc, params);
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
