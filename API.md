# Personal Finance App — AI Entry API

> **উদ্দেশ্য (Masum, 9 Dec 2026):** যেকোনো এ-আই যেনো এই অ্যাপে এন্ট্রি দিতে পারে — শুধু অ্যাপের নিজের ফর্ম দিয়ে নয়। যে এ-আই-এর কাছে API key আছে, সে এই এন্ডপয়েন্টে POST করে খরচ/আয়/ট্রান্সফার/লোন/দান যোগ করতে পারবে।

## এন্ডপয়েন্ট

```
POST https://bahhyprccsdzmhwdsiod.supabase.co/functions/v1/add-entry
```

- **Auth:** হেডার `x-api-key: <key>`। key-টা মাসুমের কাছে থাকে; সে যাকে দেবে সেই এ-আই এন্ট্রি দিতে পারবে। key ছাড়া বা ভুল key-তে `401 Unauthorized` আসবে।
- **Content-Type:** `application/json`
- **Function কোড:** `supabase/functions/add-entry/index.ts` (এই রেপোতে)।

## রিকোয়েস্ট ফরম্যাট

সব এন্ট্রিতে `type` আর `date` (YYYY-MM-DD) আর `amount` (> 0) লাগবে।

- অ্যাকাউন্ট আর ক্যাটাগরির নাম অ্যাপে যেমন আছে হুবহু তেমন লিখতে হবে, emoji সহ (যেমন `smoking 🚬`, `BRAC EPL (ODS2066) cash`)। নাম মিল না খেলে এন্ট্রি সেভ হবে না। আগে-পিছের ফাঁকা জায়গা (space) কেটে ফেলা হয়।
- `request_id` (ঐচ্ছিক, string): একই এন্ট্রি ভুল করে দুইবার যাতে না যায়, তার জন্য। একই `request_id` আবার পাঠালে আগের ফলাফলই ফিরবে (`duplicate: true`), নতুন এন্ট্রি তৈরি হবে না। ভুল এন্ট্রি ঠিক করে একই `request_id` দিয়ে আবার পাঠানো যাবে।

### 1. খরচ (expense)

```json
{
  "type": "expense",
  "date": "2026-12-09",
  "category": "Dining Out",
  "details": "lunch - bonruti",
  "amount": 16,
  "payment_method": "cash",
  "account": "Cash",
  "is_one_time": false
}
```

- `category`: বাজেটের ৮ ক্যাটাগরির যেকোনো একটা (Rent, Groceries (Personal), Groceries (Mess), Dining Out, Transport, smoking 🚬, Others, Mess Others) বা নতুন ক্যাটাগরি।
- `payment_method`: cash / Brac / Nagad / DBBL / bKash / City Bank।
- `account`: যে অ্যাকাউন্ট থেকে টাকা কাটবে (Cash, Brac, Nagad, DBBL, City Bank, bKash, Shanta Securities, BRAC EPL (ODS2066) cash)।
- `is_one_time` (ঐচ্ছিক): true হলে এই একটা এন্ট্রি বাজেট/গতির হিসাব থেকে বাদ যাবে, তবে লিস্টে থাকবে।
- `doc_url` (ঐচ্ছিক): ডকুমেন্ট/ছবির লিংক।

### 2. আয় (income)

```json
{
  "type": "income",
  "date": "2026-12-09",
  "category": "Salary",
  "details": "PTCPI Salary for November-2026",
  "amount": 27906,
  "account": "DBBL"
}
```

- `category`: Salary / Dividend / Refund / Cashback ইত্যাদি।
- `account`: যে অ্যাকাউন্টে টাকা যোগ হবে।

### 3. ট্রান্সফার (transfer)

```json
{
  "type": "transfer",
  "date": "2026-12-09",
  "from_account": "Brac",
  "to_account": "Cash",
  "amount": 3000,
  "note": "Brac to Cash"
}
```

- `from_account` আর `to_account` আলাদা হতে হবে।

### 4. লোন (loan)

```json
{
  "type": "loan",
  "loan_type": "Lent",
  "date": "2026-12-08",
  "person": "Mir Abul Hasnat",
  "amount": 2000,
  "account": "DBBL",
  "note": "NexusPay"
}
```

- `loan_type`: `Lent` (ধার দিলাম) / `Received Back` (ফেরত পেলাম) / `Borrowed` (ধার নিলাম) / `Repayment` (ফেরত দিলাম) — হুবহু এই বানান।
- `person`: ব্যক্তির নাম হুবহু (Loan Balance-এর নামের সাথে মিলতে হবে)। নতুন নাম হলে অটো তৈরি হবে।
- `doc_url` (ঐচ্ছিক): ডকুমেন্ট/ছবির লিংক।

### 5. দান (daan)

```json
{
  "type": "daan",
  "daan_type": "deposit",
  "date": "2026-12-02",
  "amount": 1000,
  "from_account": "DBBL",
  "section": "Dec daan",
  "note": "cash"
}
```

- `daan_type`: `deposit` (জমা) / `donation` (দান) / `fee` (চার্জ)।
- `from_account`: শুধু `deposit`-এর জন্য লাগবে (যে অ্যাকাউন্ট থেকে টাকা City Bank-এ যাবে)। `donation`/`fee`-তে লাগবে না।

## উদাহরণ (curl)

```bash
curl -X POST https://bahhyprccsdzmhwdsiod.supabase.co/functions/v1/add-entry \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR-API-KEY" \
  -d '{"type":"expense","date":"2026-12-09","category":"Dining Out","details":"lunch - bonruti","amount":16,"payment_method":"cash","account":"Cash"}'
```

## রেসপন্স

সফল হলে (HTTP 200):

```json
{ "ok": true, "id": "<new row uuid>" }
```

ভুল হলে:

```json
{ "ok": false, "error": "<কারণ>" }
```

- `401` — API key ভুল বা দেওয়া হয়নি।
- `400` — ফরম্যাট ভুল (তারিখ YYYY-MM-DD না, amount 0 বা নেগেটিভ, জরুরি ফিল্ড নেই, অ্যাকাউন্ট দুটো একই, loan_type/daan_type ভুল)।
- `500` — সার্ভারের সমস্যা (বা অ্যাকাউন্টের নাম ভুল হলে "Account not found")।

## ব্যালেন্সের নিয়ম (অ্যাপের ফর্মের মতোই)

এই API অ্যাপের ফর্মের মতোই অ্যাকাউন্ট ব্যালেন্স আপডেট করে — একই টেবিলে লেখে, একই নিয়মে:

| এন্ট্রি | ব্যালেন্স |
|---|---|
| expense | account থেকে amount কাটে |
| income | account-এ amount যোগ হয় |
| transfer | from থেকে কাটে, to-তে যোগ হয় |
| loan: Lent / Repayment | account থেকে amount কাটে |
| loan: Borrowed / Received Back | account-এ amount যোগ হয় |
| daan: deposit | City Bank-এ amount যোগ হয় |
| daan: donation / fee | City Bank থেকে amount কাটে |

লোনের ব্যালেন্স আলাদা করে টাইপ করা যায় না — লোন এন্ট্রি থেকেই হিসাব হয় (opening + movements), অ্যাপের মতো। দান খরচ না, বাজেটেও না — পুরো আলাদা।

## ডেপ্লয় (মাসুম/parent agent করবে, ব্রাউজার থেকে)

1. Supabase Dashboard → প্রজেক্ট `masum-finance` → **Edge Functions** → **Create a new function**, নাম `add-entry` → `supabase/functions/add-entry/index.ts`-এর কোড পেস্ট করে **Deploy**।
2. **Secrets** সেট করুন (Edge Functions → Manage secrets বা Settings → Edge Functions):
   - `FINANCE_API_KEY` = মাসুমের API key (এই key-টাই মাসুম যেকোনো এ-আইকে দেবে)।
   - `SUPABASE_SERVICE_ROLE_KEY` = প্রজেক্টের service_role key (Settings → API থেকে)।
   - `SUPABASE_URL` = `https://bahhyprccsdzmhwdsiod.supabase.co` (সাধারণত অটো সেট থাকে; না থাকলে সেট করুন)।
3. যাচাই: উপরের curl দিয়ে একটা ছোট এন্ট্রি (যেমন 1 টাকার test) দিয়ে দেখুন `{"ok":true}` আসে কি না, তারপর Supabase Table Editor-এ দেখুন রো ঢুকেছে কি না। **টেস্ট এন্ট্রি পরে মুছে ফেলুন।**
4. CLI দিয়ে করতে চাইলে: `supabase functions deploy add-entry --no-verify-jwt` তারপর `supabase secrets set FINANCE_API_KEY=... SUPABASE_SERVICE_ROLE_KEY=...`।

**নিরাপত্তা:** `FINANCE_API_KEY` আর `SUPABASE_SERVICE_ROLE_KEY` কখনো চ্যাটে, ফাইলে, বা অ্যাপের কোডে লিখবেন না। key শুধু মাসুমের কাছে থাকবে; service_role key শুধু Edge Function-এর secret-এ থাকবে।

## বিকল্প পদ্ধতি: সরাসরি Supabase REST API (সুপারিশ করা হয় না)

Supabase-এর PostgREST API (`https://bahhyprccsdzmhwdsiod.supabase.co/rest/v1/<table>`) দিয়ে সরাসরি লেখা যায়, কিন্তু RLS চালু আছে — শুধু `itsmbillah@gmail.com` হিসেবে লগইন করা (Supabase Auth JWT) ইউজারই লিখতে পারে। তার মানে এ-আইকে মাসুমের অ্যাপের পাসওয়ার্ড দিতে হবে, যা নিরাপদ নয়। তাই **Edge Function + API key-ই সঠিক পদ্ধতি**; REST পদ্ধতি শুধু তখনই ব্যবহার করুন যখন Edge Function এখনো ডেপ্লয় হয়নি এবং মাসুম নিজে সরাসরি লগইন করে লিখছেন। টেবিল আর কলামের নাম `schema.sql`-এ আছে।

## আরো তথ্য

- মূল প্ল্যান: `PLAN.md`। ফিচার স্পেসিফিকেশন: `FEATURE-SPEC.md`।
- স্কিমা: `schema.sql` (17 টেবিল, RLS শুধু itsmbillah@gmail.com)।
- অ্যাপ: `app/index.html` + `app/config.js` (anon key শুধু, পাবলিক)।
