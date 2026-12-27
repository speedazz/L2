// Run: node --test tests/risk-dashboard.test.js
// All names and numbers here are made up.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../sheets/risk-dashboard.gs'), 'utf8');
const { planRiskDashboard, LABELS } = new Function(`${source}; return { planRiskDashboard, LABELS };`)();

const tiger = [
  ['Tiger value now, live prices (US$)', '=H11'],
  ['US$ 1 = S$ (live)', 1.3],
  ['Margin loan at last statement (US$)', -500],
  ['HOLDINGS'],
  ['Alpha (A)', 'NYSE:AAA'],
  ['Beta', 'NYSE:BBB'],
  ['Gamma ETF', 'SHE:123'],
  ['Cash fund', '(type NAV)'],
  ['Cash - USD', ''],
  ['Cash - CNH (negative = loan)', ''],
  ['TOTAL'],
];

const dashboard = () => [
  ['Max single stock, % of portfolio', 0.1],
  ['Drawdown alert on Tiger, from its peak', 0.2],
  ['Exempt from the single-stock cap (company name)', ''],
  ['Count DBS Group employee-scheme shares in the % calculations? (yes / no)', 'no'],
  ['Endowus (SRS)', '=Endowus!B8'],
  ['Total counted', '=SUM(B4:B5)'],
  ['All single stocks combined', '=SUM(E18:E19)'],
  ['Margin loan or borrowing, % of Tiger value', '=(ABS(Tiger!B3)+ABS(Tiger!H9))/Tiger!B1'],
  ['Drawdown on Tiger from its peak (time-weighted)', ''],
  [''],
  ['DBS HOLDINGS (type the S$ value)'],
  ['Holding', 'Type', 'Value', 'Updated'],
  ['Delta', 'Single stock', 100],
  ['Scheme shares', 'Single stock', 200],
  ['SINGLE STOCKS'],
  ['Company'],
  ['Alpha', '=Tiger!H5*Tiger!$B$2'],
  ['Delta', '', '=C13'],
];

const cell = (plan, row, col) => plan.sets.filter((s) => s.row === row && s.col === col).at(-1)?.value;
const rowOf = (plan, label) => plan.sets.find((s) => s.col === 1 && String(s.value).startsWith(label)).row;

test('margin counts the live cash rows once and ignores the statement loan', () => {
  const plan = planRiskDashboard(dashboard(), tiger);
  assert.equal(cell(plan, 9, 2), '=IFERROR((ABS(MIN(0,Tiger!H9))+ABS(MIN(0,Tiger!H10)))/Tiger!B1,0)');
});

test('adds the missing stock but not the ETF', () => {
  const plan = planRiskDashboard(dashboard(), tiger);
  const row = rowOf(plan, 'Beta');
  assert.equal(row, 20);
  assert.equal(cell(plan, row, 2), '=Tiger!H6*Tiger!$B$2');
  assert.match(cell(plan, row, 5), /\/\$B\$7,/);
  assert.ok(!plan.sets.some((s) => String(s.value).startsWith('Gamma')));
});

test('inserts bottom-up so earlier row numbers stay valid', () => {
  assert.deepEqual(planRiskDashboard(dashboard(), tiger).inserts, [18, 9, 2]);
});

test('currency check reads the new limit and is unset while the limit is blank', () => {
  const plan = planRiskDashboard(dashboard(), tiger);
  const limit = rowOf(plan, LABELS.currencyLimit);
  const check = rowOf(plan, LABELS.currencyCheck);
  assert.equal(limit, 2);
  assert.equal(check, 10);
  assert.equal(cell(plan, limit, 2), '');
  assert.equal(cell(plan, check, 3), '=IF(B2="","",B2)');
  assert.match(cell(plan, check, 4), /set a limit/);
});

test('a second run inserts nothing and leaves typed cells alone', () => {
  const plan = planRiskDashboard(dashboard(), tiger);
  const grid = dashboard();
  plan.inserts.forEach((row) => grid.splice(row - 1, 0, ['']));
  plan.sets.forEach((s) => {
    while (grid.length < s.row) grid.push(['']);
    grid[s.row - 1][s.col - 1] = s.value;
  });
  const again = planRiskDashboard(grid, tiger);
  assert.deepEqual(again.inserts, []);
  again.sets.forEach((s) => assert.equal(grid[s.row - 1][s.col - 1], s.value));
  assert.equal(again.sets.length, 2);
});

test('stops before planning anything if a label is missing', () => {
  assert.throws(() => planRiskDashboard(dashboard().slice(1), tiger), /Nothing was changed/);
});
