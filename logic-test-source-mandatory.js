// Logic test: mandatory source + auto-sync of account balances (Masum, 9 Dec 2026).
// Runs the REAL inline script from app/index.html in a vm sandbox with a mock
// DOM + in-memory mock Supabase, seeded with the real December 2026 data.
// Usage: node logic-test-source-mandatory.js
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync(__dirname + '/app/index.html', 'utf-8');
const m = html.match(/<script>\n([\s\S]*?)<\/script>/);
if (!m) { console.error('FAIL: inline script not found'); process.exit(1); }
const appScript = m[1];

let failures = 0;
function eq2(a, b) { return Math.round(Number(a) * 100) === Math.round(Number(b) * 100); }
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* ---------- mock DOM ---------- */
function mockEl() {
  return {
    value: '', innerHTML: '', textContent: '', disabled: false, checked: false,
    dataset: {}, style: {}, children: [], onclick: null, onchange: null,
    classList: { _s: new Set(), add(c){ this._s.add(c); }, remove(c){ this._s.delete(c); }, toggle(c, f){ if (f === undefined) f = !this._s.has(c); f ? this._s.add(c) : this._s.delete(c); }, contains(c){ return this._s.has(c); } },
    addEventListener(){}, appendChild(c){ this.children.push(c); return c; },
    remove(){}, scrollIntoView(){}, focus(){}
  };
}
const elRegistry = new Map();
const mockDocument = {
  querySelector(sel) { if (!elRegistry.has(sel)) elRegistry.set(sel, mockEl()); return elRegistry.get(sel); },
  querySelectorAll() { return []; },
  createElement() { return mockEl(); },
  addEventListener() {}
};

/* ---------- mock Supabase (in-memory) ---------- */
function seedDB() {
  const id = (n) => 'id-' + n;
  const accounts = [
    { id: id('a1'), name: 'Cash', balance: 4226, note: '', sort_order: 1 },
    { id: id('a2'), name: 'Brac', balance: 342.37, note: '', sort_order: 2 },
    { id: id('a3'), name: 'Nagad', balance: 66.75, note: '', sort_order: 3 },
    { id: id('a4'), name: 'DBBL', balance: 31291, note: '', sort_order: 4 },
    { id: id('a5'), name: 'City Bank', balance: 1172.78, note: '', sort_order: 5 },
    { id: id('a6'), name: 'bKash', balance: 0.47, note: '', sort_order: 6 },
    { id: id('a7'), name: 'Shanta Securities (S01661)', balance: 99.67, note: '', sort_order: 7 },
    { id: id('a8'), name: 'BRAC EPL (ODS2066)', balance: 30.82, note: '', sort_order: 8 }
  ];
  const cats = [
    ['Rent', 3000, true], ['Groceries (Personal)', 1500, false], ['Groceries (Mess)', 2500, true],
    ['Dining Out', 2000, false], ['Transport', 1000, false], ['smoking 🚬', 500, false],
    ['Others', 1600, false], ['Mess Others', 900, true]
  ].map(([name, budget, is_fixed], i) => ({ id: id('c' + i), name, monthly_budget: budget, is_fixed, kind: 'expense', sort_order: i + 1 }));
  // Dec 2026 expenses, real totals: Rent 3000, Mess 880, Dining 436, Transport 125.83,
  // smoking 180, Groceries(Personal) 250, Others 70  =>  total 4,941.83
  const exp = (d, category, details, amount, account) => ({ id: id('e' + Math.random().toString(36).slice(2, 8)), date: d, category, details, amount, payment_method: 'cash', account, is_one_time: false, doc_url: null });
  const expenses = [
    exp('2026-12-09', 'Rent', 'house rent', 3000, 'Cash'),
    exp('2026-12-09', 'Mess Others', 'mess others - dust, net, electric, bua', 880, 'Cash'),
    exp('2026-12-08', 'Dining Out', 'lunch', 100, 'Cash'),
    exp('2026-12-09', 'Dining Out', 'lunch - bonruti', 16, 'Cash'),
    exp('2026-12-09', 'Dining Out', 'dinner', 320, 'Cash'),
    exp('2026-12-09', 'Transport', 'rickshaw', 125.83, 'Cash'),
    exp('2026-12-08', 'smoking 🚬', 'cigarette', 20, 'Cash'),
    exp('2026-12-09', 'smoking 🚬', 'cigarette', 10, 'Cash'),
    exp('2026-12-09', 'smoking 🚬', 'cigarette x15', 150, 'Cash'),
    exp('2026-12-08', 'Groceries (Personal)', 'empty water bottle', 10, 'Cash'),
    exp('2026-12-08', 'Groceries (Personal)', 'water card recharge', 100, 'Brac'),
    exp('2026-12-09', 'Groceries (Personal)', 'banana egg', 140, 'Cash'),
    exp('2026-12-09', 'Others', 'sandow genji', 70, 'Cash')
  ];
  return {
    accounts, categories: cats, expenses,
    income: [
      { id: id('i1'), date: '2026-12-09', category: 'Salary', details: 'PTCPI Salary for November-2026', amount: 27906, account: 'DBBL' },
      { id: id('i2'), date: '2026-12-08', category: 'Dividend', details: 'LHB cash dividend (net after 15% tax, gross 37.00)', amount: 31.45, account: 'Brac' }
    ],
    invest_tx: [], transfers: [], loans: [], loan_people: [],
    daan_fund: [
      { id: id('d1'), date: '2026-12-02', type: 'deposit', amount: 1000, section: 'Monthly', note: '' },
      { id: id('d2'), date: '2026-12-02', type: 'deposit', amount: 400, section: 'Monthly', note: '' },
      { id: id('d3'), date: '2026-12-07', type: 'fee', amount: 115, section: '', note: 'City Bank card fee' },
      { id: id('d4'), date: '2026-12-08', type: 'donation', amount: 160, section: 'Skill Development', note: '' }
    ],
    investments: [], dividends: [], notes: [], special_days: [], market_analysis: [],
    settings: [
      { key: 'salary', value: '28000' }, { key: 'daily_auto', value: '20' },
      { key: 'sip_day', value: '15' }, { key: 'sip_amount', value: '2000' },
      { key: 'sip_fund', value: 'Shanta Amanah Shariah Fund' },
      { key: 'profile_dob', value: '1998-06-04' }, { key: 'profile_name', value: 'Masum' }
    ]
  };
}
const DB = seedDB();
function makeQuery(table) {
  const q = {
    _op: null, _payload: null, _eq: [], _order: null,
    select() { this._op = 'select'; return this; },
    insert(row) { this._op = 'insert'; this._payload = row; return this; },
    update(patch) { this._op = 'update'; this._payload = patch; return this; },
    upsert(row) { this._op = 'upsert'; this._payload = row; return this; },
    eq(col, val) { this._eq.push([col, val]); return this; },
    order(col, opts) { this._order = [col, opts && opts.ascending]; return this; },
    then(resolve) {
      try { resolve(this._exec()); } catch (e) { resolve({ data: null, error: e }); }
    },
    _exec() {
      const rows = DB[table] || (DB[table] = []);
      if (this._op === 'select') {
        let out = rows.slice();
        for (const [c, v] of this._eq) out = out.filter((r) => String(r[c]) === String(v));
        if (this._order) { const [c, asc] = this._order; out.sort((a, b) => String(a[c]) < String(b[c]) ? (asc ? -1 : 1) : String(a[c]) > String(b[c]) ? (asc ? 1 : -1) : 0); }
        return { data: out, error: null };
      }
      if (this._op === 'insert') {
        const row = { ...this._payload, id: this._payload.id || ('id-' + Math.random().toString(36).slice(2, 10)) };
        rows.push(row);
        return { data: [row], error: null };
      }
      if (this._op === 'update') {
        let t = rows;
        for (const [c, v] of this._eq) t = t.filter((r) => String(r[c]) === String(v));
        t.forEach((r) => Object.assign(r, this._payload));
        return { data: t, error: null };
      }
      if (this._op === 'upsert') {
        const idx = rows.findIndex((r) => r.key === this._payload.key);
        if (idx >= 0) Object.assign(rows[idx], this._payload); else rows.push({ ...this._payload });
        return { data: [this._payload], error: null };
      }
      return { data: [], error: null };
    }
  };
  return q;
}
const mockSb = {
  auth: {
    getSession: async () => ({ data: { session: null } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signInWithPassword: async () => ({ data: {}, error: null }),
    signUp: async () => ({ data: {}, error: null }),
    signOut: async () => ({ error: null })
  },
  from: (table) => makeQuery(table)
};

/* ---------- sandbox + run the real app script ---------- */
const sandbox = {
  document: mockDocument,
  console, setTimeout,
  FINANCE_CONFIG: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'test-anon-key' }
};
sandbox.window = sandbox;
sandbox.supabase = { createClient: () => mockSb };
vm.createContext(sandbox);
vm.runInContext(appScript, sandbox);

// helper to run code inside the app context
function inCtx(code) { return vm.runInContext(code, sandbox); }
function setField(sel, val) { inCtx(`document.querySelector('${sel}').value = ${JSON.stringify(val)}`); }
function setCheck(sel, val) { inCtx(`document.querySelector('${sel}').checked = ${!!val}`); }
function lastToast() {
  const root = mockDocument.querySelector('#toastRoot');
  if (!root.children.length) return '';
  return root.children[root.children.length - 1].textContent || '';
}
function acctBal(name) { const a = DB.accounts.find((x) => x.name === name); return a ? Number(a.balance) : null; }

(async () => {
  await inCtx('loadAll()');
  // force the selected month to Dec 2026 so assertions are date-independent
  inCtx(`S.selectedMonth = '2026-12'; renderAll();`);

  // ---- 1. form HTML: source is mandatory on every form ----
  for (const t of ['expense', 'income', 'transfer', 'loan', 'daan']) {
    inCtx(`entryType = '${t}'; renderEntryForm();`);
    const formHtml = mockDocument.querySelector('#entryForm').innerHTML;
    if (t === 'daan') {
      check('daan form shows fixed source City Bank', formHtml.includes('City Bank (দান ফান্ড)'), formHtml.slice(0, 80));
    } else if (t === 'transfer') {
      check('transfer form: from required + placeholder', formHtml.includes('id="f_from" required') && formHtml.includes('সোর্স বাছুন...'));
      check('transfer form: to required + placeholder', formHtml.includes('id="f_to" required') && formHtml.includes('সোর্স বাছুন...'));
    } else {
      check(t + ' form: account required + placeholder', formHtml.includes('id="f_account" required') && formHtml.includes('সোর্স বাছুন...'));
    }
  }
  check('expense form: one-time checkbox present', (() => { inCtx(`entryType='expense'; renderEntryForm();`); return mockDocument.querySelector('#entryForm').innerHTML.includes('id="f_onetime"'); })());

  // ---- 2. expense WITHOUT source is blocked ----
  inCtx(`entryType='expense'; renderEntryForm();`);
  setField('#f_date', '2026-12-09'); setField('#f_category', 'Mess Others'); setField('#f_details', 'test no source');
  setField('#f_amount', '880'); setField('#f_method', 'cash'); setField('#f_account', ''); setCheck('#f_onetime', false);
  const expBefore = DB.expenses.length, cashBefore = acctBal('Cash');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('expense without source: blocked (no row inserted)', DB.expenses.length === expBefore, 'rows ' + expBefore + ' -> ' + DB.expenses.length);
  check('expense without source: Cash unchanged', acctBal('Cash') === cashBefore, 'Cash ' + cashBefore);
  check('expense without source: Bengali message shown', lastToast().includes('সোর্স (অ্যাকাউন্ট) দিতে হবে'), lastToast());

  // ---- 3. expense WITH source Cash 880: Cash auto-decreases ----
  setField('#f_account', 'Cash');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('expense with source: row inserted', DB.expenses.length === expBefore + 1);
  check('expense with source: Cash auto-decreased by 880', acctBal('Cash') === cashBefore - 880, 'Cash ' + cashBefore + ' -> ' + acctBal('Cash'));
  check('expense with source: success toast', lastToast().includes('এন্ট্রি হয়েছে'), lastToast());

  // ---- 4. income WITH source DBBL 27906: DBBL auto-increases ----
  inCtx(`entryType='income'; renderEntryForm();`);
  setField('#f_date', '2026-12-09'); setField('#f_category', 'Salary'); setField('#f_details', 'test salary');
  setField('#f_amount', '27906'); setField('#f_account', '');
  const incBefore = DB.income.length, dbblBefore = acctBal('DBBL');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('income without source: blocked', DB.income.length === incBefore && acctBal('DBBL') === dbblBefore);
  setField('#f_account', 'DBBL');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('income with source: DBBL auto-increased by 27906', acctBal('DBBL') === dbblBefore + 27906, 'DBBL ' + dbblBefore + ' -> ' + acctBal('DBBL'));

  // ---- 5. transfer Brac -> Cash 300: Brac down, Cash up ----
  inCtx(`entryType='transfer'; renderEntryForm();`);
  setField('#f_date', '2026-12-09'); setField('#f_amount', '300'); setField('#f_details', 'test transfer');
  setField('#f_from', ''); setField('#f_to', 'Cash');
  const trBefore = DB.transfers.length, bracBefore = acctBal('Brac'), cashMid = acctBal('Cash');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('transfer without from: blocked', DB.transfers.length === trBefore && acctBal('Brac') === bracBefore);
  setField('#f_from', 'Brac'); setField('#f_to', 'Brac');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('transfer same account: blocked', DB.transfers.length === trBefore);
  setField('#f_to', 'Cash');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('transfer: Brac auto-decreased by 300', eq2(acctBal('Brac'), bracBefore - 300), 'Brac ' + bracBefore + ' -> ' + acctBal('Brac'));
  check('transfer: Cash auto-increased by 300', acctBal('Cash') === cashMid + 300, 'Cash ' + cashMid + ' -> ' + acctBal('Cash'));

  // ---- 6. loan Lent 2000 from Cash: Cash down; no person / no source blocked ----
  inCtx(`entryType='loan'; renderEntryForm();`);
  setField('#f_date', '2026-12-09'); setField('#f_type', 'Lent'); setField('#f_person', '');
  setField('#f_amount', '2000'); setField('#f_account', 'Cash');
  const loanBefore = DB.loans.length, cashBeforeLoan = acctBal('Cash');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('loan without person: blocked', DB.loans.length === loanBefore);
  setField('#f_person', 'Test Person'); setField('#f_account', '');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('loan without source: blocked', DB.loans.length === loanBefore && acctBal('Cash') === cashBeforeLoan);
  setField('#f_account', 'Cash');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('loan Lent: Cash auto-decreased by 2000', acctBal('Cash') === cashBeforeLoan - 2000, 'Cash ' + cashBeforeLoan + ' -> ' + acctBal('Cash'));
  check('loan Lent: loan_people auto-created', DB.loan_people.some((p) => p.name === 'Test Person'));

  // ---- 7. daan deposit 1400: City Bank up (source is fixed City Bank) ----
  inCtx(`entryType='daan'; renderEntryForm();`);
  setField('#f_date', '2026-12-09'); setField('#f_type', 'deposit'); setField('#f_amount', '1400');
  setField('#f_details', 'Monthly'); setField('#f_note', 'test');
  const daanBefore = DB.daan_fund.length, cityBefore = acctBal('City Bank');
  await inCtx(`submitEntry({preventDefault(){}})`);
  check('daan deposit: City Bank auto-increased by 1400', eq2(acctBal('City Bank'), cityBefore + 1400), 'City Bank ' + cityBefore + ' -> ' + acctBal('City Bank'));
  check('daan deposit: row inserted', DB.daan_fund.length === daanBefore + 1);

  // ---- 8. V34 rule intact (full totals; pace personal-only) ----
  // re-select Dec 2026 (the test entries above are all Dec 2026, so totals shift;
  // recompute expected: seeded 4941.83 + test expense 880 = 5821.83)
  inCtx(`S.selectedMonth = '2026-12';`);
  const C = inCtx('compute()');
  check('V34: budgetTotal is FULL 13000', C.budgetTotal === 13000, 'got ' + C.budgetTotal);
  check('V34: budgetSpent is FULL total (seeded 4941.83 + test 880)', C.budgetSpent === 5821.83, 'got ' + C.budgetSpent);
  check('V34: budgetRemaining = 13000 - spent', C.budgetRemaining === 13000 - 5821.83, 'got ' + C.budgetRemaining);
  check('V34: personalExpense excludes fixed + one-time', C.personalExpense === 1061.83 + 0, 'got ' + C.personalExpense + ' (test expense was Mess Others=fixed, so excluded)');
  const fixedAlerts = C.paceAlerts.filter((a) => ['Rent', 'Groceries (Mess)', 'Mess Others'].includes(a.category));
  check('V34: NO pace alert for any fixed category', fixedAlerts.length === 0, JSON.stringify(C.paceAlerts));
  check('V34: pace alerts (if any) are personal only', C.paceAlerts.every((a) => !['Rent', 'Groceries (Mess)', 'Mess Others'].includes(a.category)));
  if (C.pace) {
    check('V34: pace projection uses personal expense, budget is personal budget 6600', C.pace.budget === 6600 && C.pace.projected === Math.round(C.personalExpense / C.dayN * C.dim), 'projected ' + C.pace.projected + ' budget ' + C.pace.budget);
  } else {
    console.log('NOTE  pace is null (selected month is not the current month in this VM date); pace-alert checks above still apply to paceAlerts=[]');
  }

  // ---- 9. one-time marking still works ----
  check('one-time: per-expense checkbox exists in expense form', (() => { inCtx(`entryType='expense'; renderEntryForm();`); return mockDocument.querySelector('#entryForm').innerHTML.includes('id="f_onetime"'); })());
  check('one-time: Budget Settings has is_fixed toggle', html.includes('data-fixed='));
  // a one-time personal expense must NOT count in personalExpense
  inCtx(`entryType='expense'; renderEntryForm();`);
  setField('#f_date', '2026-12-09'); setField('#f_category', 'Dining Out'); setField('#f_details', 'one-time test');
  setField('#f_amount', '500'); setField('#f_method', 'cash'); setField('#f_account', 'Cash'); setCheck('#f_onetime', true);
  await inCtx(`submitEntry({preventDefault(){}})`);
  const C2 = inCtx('compute()');
  check('one-time: 500 one-time Dining Out NOT in personalExpense', C2.personalExpense === C.personalExpense, 'personalExpense ' + C.personalExpense + ' -> ' + C2.personalExpense);
  check('one-time: but it IS in totalExpense (still tracked)', C2.totalExpense === C.totalExpense + 500, 'totalExpense ' + C.totalExpense + ' -> ' + C2.totalExpense);

  // ---- 10. the original Cash bug scenario (rent 3000 + mess 880) ----
  // Fresh mini-check: starting Cash 4226, rent 3000 + mess 880 in cash => 346.
  // (The Sheet showed 4226 because Accounts never auto-synced; the app must not.)
  const cashAfterAll = acctBal('Cash');
  console.log('INFO  Cash after all test entries: ' + cashAfterAll + ' (seeded 4226, minus test expense 880, plus transfer 300, minus loan 2000, minus one-time 500 = ' + (4226 - 880 + 300 - 2000 - 500) + ')');
  check('Cash bug scenario: every cash entry moved the Cash balance (no silent skip)', cashAfterAll === 4226 - 880 + 300 - 2000 - 500);

  console.log('\n' + (failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'));
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('TEST CRASHED:', e); process.exit(1); });
