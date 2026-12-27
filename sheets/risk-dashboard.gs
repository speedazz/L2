/**
 * Risk Dashboard updater (PRD Module B), for Google Apps Script.
 *
 * Works on the "Risk Dashboard" tab that already exists in the workbook. It
 * - counts margin borrowing once, from the live Tiger cash rows;
 * - adds every Tiger stock that is missing from the single-stock table;
 * - adds a currency exposure limit, check and table.
 *
 * Everything is located by its label, so this file holds no holdings, balances
 * or limits. Run previewRiskDashboard() first: it only logs. Then run
 * applyRiskDashboard(). Running it again changes nothing that is already right.
 */

const DASHBOARD_TAB = 'Risk Dashboard';
const TIGER_TAB = 'Tiger';

const LABELS = {
  drawdownLimit: 'Drawdown alert on Tiger, from its peak',
  currencyLimit: 'Max US$ + HK$ exposure, % of portfolio',
  switchDbs: 'Count DBS Group employee-scheme shares',
  endowus: 'Endowus (SRS)',
  total: 'Total counted',
  allStocks: 'All single stocks combined',
  marginCheck: 'Margin loan or borrowing, % of Tiger value',
  drawdownCheck: 'Drawdown on Tiger from its peak',
  currencyCheck: 'US$ + HK$ exposure (net of borrowing)',
  dbsTitle: 'DBS HOLDINGS',
  stocksTitle: 'SINGLE STOCKS',
  currencyTitle: 'CURRENCY EXPOSURE',
};

/** 1-based row of the first column A label starting with `label`, at or after `from`; 0 if none. */
function findRow(grid, label, from) {
  for (let r = (from || 1) - 1; r < grid.length; r++) {
    if (String(grid[r][0] || '').trim().startsWith(label)) return r + 1;
  }
  return 0;
}

function needRow(grid, label, tab) {
  const row = findRow(grid, label);
  if (!row) throw new Error(`"${label}" not found in column A of the ${tab} tab. Nothing was changed.`);
  return row;
}

/** Last row of the block starting at `first` in which column A is filled. */
function blockEnd(grid, first) {
  let r = first;
  while (r < grid.length && String(grid[r][0] || '').trim() !== '') r++;
  return r;
}

function readTiger(tiger) {
  const header = needRow(tiger, 'HOLDINGS', TIGER_TAB);
  const total = findRow(tiger, 'TOTAL', header);
  if (!total) throw new Error('No TOTAL row under HOLDINGS on the Tiger tab. Nothing was changed.');
  const holdings = [];
  for (let row = header + 1; row < total; row++) {
    // Only listed securities have an EXCHANGE:CODE in column B.
    if (/^[A-Z]+:[A-Z0-9.]+$/.test(String(tiger[row - 1][1] || '').trim())) {
      holdings.push({ row, name: String(tiger[row - 1][0]) });
    }
  }
  if (!holdings.length) throw new Error('No holdings with a Google Finance code on the Tiger tab.');
  return {
    first: header + 1,
    last: total - 1,
    holdings,
    firstListed: holdings[0].row,
    lastListed: holdings[holdings.length - 1].row,
    cash: [needRow(tiger, 'Cash - USD', TIGER_TAB), needRow(tiger, 'Cash - CNH', TIGER_TAB)],
    value: needRow(tiger, 'Tiger value now, live prices', TIGER_TAB),
    fx: needRow(tiger, 'US$ 1 = S$', TIGER_TAB),
  };
}

/**
 * Works out the edits without making them.
 * @param {Array<Array>} dash  Risk Dashboard, formulas where a cell has one, else values
 * @param {Array<Array>} tiger Tiger tab, same form
 * @return {{inserts: number[], sets: Object[]}} `inserts` are original row numbers to
 *   insert a row before, highest first. `sets` use row numbers as they are after the inserts.
 */
function planRiskDashboard(dash, tiger) {
  const t = readTiger(tiger);
  const need = (label) => needRow(dash, label, DASHBOARD_TAB);

  const stocksTitle = need(LABELS.stocksTitle);
  const firstStock = stocksTitle + 2;
  const lastStock = blockEnd(dash, firstStock);
  const dbsTitle = need(LABELS.dbsTitle);
  const firstDbs = dbsTitle + 2;
  const lastDbs = stocksTitle - 1;
  const drawdownLimit = need(LABELS.drawdownLimit);
  const drawdownCheck = need(LABELS.drawdownCheck);

  const listed = new Set();
  let lastTigerStock = 0;
  for (let row = firstStock; row <= lastStock; row++) {
    const m = /^=\s*Tiger!\$?H\$?(\d+)/i.exec(String(dash[row - 1][1] || ''));
    if (m) {
      listed.add(Number(m[1]));
      lastTigerStock = row;
    }
  }
  if (!lastTigerStock) throw new Error('No Tiger-linked rows in the SINGLE STOCKS table. Nothing was changed.');
  const missing = t.holdings.filter((h) => !/\bETF\b/i.test(h.name) && !listed.has(h.row));

  const hasLimit = findRow(dash, LABELS.currencyLimit) > 0;
  const hasCheck = findRow(dash, LABELS.currencyCheck) > 0;
  const hasTable = findRow(dash, LABELS.currencyTitle) > 0;

  // New rows go inside existing blocks, so SUM ranges and colour rules stretch over them.
  const inserts = [];
  // That needs a row above and below, so never insert above the first stock.
  const anchor = Math.max(lastTigerStock, firstStock + 1);
  if (missing.length && anchor > lastStock) throw new Error('SINGLE STOCKS needs at least two rows. Nothing was changed.');
  missing.forEach(() => inserts.push(anchor));
  if (!hasCheck) inserts.push(drawdownCheck);
  if (!hasLimit) inserts.push(drawdownLimit);
  const at = (row) => row + inserts.filter((i) => i <= row).length;

  const sets = [];
  const set = (row, col, value, like) => sets.push({ row, col, value, like });
  const fx = `Tiger!$B$${t.fx}`;
  const total = `$B$${at(need(LABELS.total))}`;

  // Row numbers after the inserts. Inserting before a row puts the new one directly above it.
  const newLimit = hasLimit ? at(findRow(dash, LABELS.currencyLimit)) : at(drawdownLimit) - 1;
  const newCheck = hasCheck ? at(findRow(dash, LABELS.currencyCheck)) : at(drawdownCheck) - 1;
  const s1 = at(firstStock);
  const s2 = at(lastStock);

  // Margin: the statement loan and the negative cash rows are the same borrowing, so use one.
  const debt = t.cash.map((row) => `ABS(MIN(0,Tiger!H${row}))`).join('+');
  set(at(need(LABELS.marginCheck)), 2, `=IFERROR((${debt})/Tiger!B${t.value},0)`);

  // Missing stocks.
  const cap = `$B$${at(need('Max single stock, % of portfolio'))}`;
  const exempt = `$B$${at(need('Exempt from the single-stock cap'))}`;
  const like = at(anchor);
  missing.forEach((h, i) => {
    const r = like - missing.length + i;
    const name = h.name.replace(/\s*\(.*\)\s*$/, '');
    [
      name,
      `=Tiger!H${h.row}*${fx}`,
      '',
      `=N(B${r})+N(C${r})`,
      `=IFERROR(D${r}/${total},0)`,
      `=IF(AND(${exempt}<>"",ISNUMBER(SEARCH(${exempt},A${r}))),"yes","")`,
      `=IF(F${r}="yes","excluded by you",IF(E${r}>${cap},"BREACH","OK"))`,
    ].forEach((value, c) => set(r, c + 1, value, like));
  });

  // Say so on the tab if a later purchase is not in the table.
  const tigerH = `Tiger!H${t.firstListed}:H${t.lastListed}`;
  const gap =
    `(SUM(${tigerH})-SUMIF(Tiger!A${t.firstListed}:A${t.lastListed},"*ETF*",${tigerH}))*${fx}` +
    `-SUM(B${s1}:B${s2})`;
  set(
    at(need(LABELS.allStocks)),
    5,
    `=IF(ABS(${gap})>1,"CHECK: S$"&TEXT(ABS(${gap}),"#,##0")&" of Tiger stocks do not match the table below","Includes the exempt stock")`
  );

  // Currency of each DBS holding, typed by the owner.
  const d1 = at(firstDbs);
  const d2 = at(lastDbs);
  if (!String(dash[firstDbs - 2][4] || '').trim()) {
    set(d1 - 1, 5, 'Currency (USD / HKD / SGD)', { row: d1 - 1, col: 4 });
    for (let r = d1; r <= d2; r++) set(r, 5, '', { row: r, col: 4 });
  }

  // Currency table, one blank row below the stock table.
  const top = hasTable ? at(findRow(dash, LABELS.currencyTitle)) : s2 + 2;
  const rows = {
    usd: top + 2, hkd: top + 3, cnh: top + 4, sgd: top + 5, mixed: top + 6, unset: top + 7, total: top + 8,
  };
  const scheme = d2; // the employee-scheme shares are the last DBS row
  if (!hasTable) {
    const money = { row: s1, col: 4 };
    const pct = { row: s1, col: 5 };
    const head = { row: s1 - 1, col: 1 };
    const dbs = (code) => `SUMIF(E${d1}:E${d2 - 1},"${code}",C${d1}:C${d2 - 1})`;
    const schemeIn = `IF(LOWER($B$${at(need(LABELS.switchDbs))})="yes",C${scheme},0)`;
    const tigerUsd = `SUMIF(Tiger!G${t.first}:G${t.last},1,Tiger!H${t.first}:H${t.last})`;
    const hedged = 'SUMIF(Endowus!A:A,"*(SGD-H)*",Endowus!G:G)';
    set(top, 1, `${LABELS.currencyTitle} (listing currency, net of borrowing)`, head);
    ['Currency', 'S$', '% of portfolio', 'Note'].forEach((v, c) => set(top + 1, c + 1, v, head));
    const line = (row, label, formula, note) => {
      set(row, 1, label);
      set(row, 2, formula, money);
      set(row, 3, `=IFERROR(B${row}/${total},0)`, pct);
      set(row, 4, note);
    };
    line(rows.usd, 'US$', `=${tigerUsd}*${fx}+${dbs('USD')}`, 'US$ borrowing reduces this');
    line(rows.hkd, 'HK$', `=${dbs('HKD')}`, 'Pegged to the US$');
    line(rows.cnh, 'CNH', `=(Tiger!B${t.value}-${tigerUsd})*${fx}`, 'Tiger lines not in US$; negative = net borrowing');
    line(rows.sgd, 'S$', `=${hedged}+${dbs('SGD')}+${schemeIn}`, 'Includes S$-hedged bond funds');
    line(rows.mixed, 'Global funds, not hedged', `=B${at(need(LABELS.endowus))}-${hedged}`,
      'Mixed currencies, much of it US$; not in the US$ line');
    line(rows.unset, 'Currency not set',
      `=SUM(C${d1}:C${d2 - 1})-${dbs('USD')}-${dbs('HKD')}-${dbs('SGD')}`, 'Fill in the currency column of DBS HOLDINGS');
    line(rows.total, 'Total', `=SUM(B${rows.usd}:B${rows.unset})`, 'Should equal Total counted');
  }

  if (!hasLimit) {
    set(newLimit, 1, LABELS.currencyLimit, at(drawdownLimit));
    set(newLimit, 2, '', at(drawdownLimit));
  }
  if (!hasCheck) {
    const drawdown = at(drawdownCheck);
    set(newCheck, 1, LABELS.currencyCheck, drawdown);
    set(newCheck, 2, `=C${rows.usd}+C${rows.hkd}`, drawdown);
    set(newCheck, 3, `=IF(B${newLimit}="","",B${newLimit})`, drawdown);
    set(newCheck, 4, `=IF(C${newCheck}="","set a limit",IF(B${newCheck}>C${newCheck},"BREACH","OK"))`, drawdown);
    set(newCheck, 5,
      `=IF(ABS(B${rows.unset})>1,"CHECK: some DBS holdings have no currency","Unhedged global funds are extra; see the table below")`,
      drawdown);
  }

  return {
    inserts: inserts.sort((a, b) => b - a),
    // `like` names the cell whose format to copy; a bare row number means the same column.
    sets: sets.map((s) => ({ ...s, like: typeof s.like === 'number' ? { row: s.like, col: s.col } : s.like })),
  };
}

function readTab_(name) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sheet) throw new Error(`There is no "${name}" tab.`);
  const range = sheet.getDataRange();
  const values = range.getValues();
  return range.getFormulas().map((row, r) => row.map((formula, c) => formula || values[r][c]));
}

function previewRiskDashboard() {
  const plan = planRiskDashboard(readTab_(DASHBOARD_TAB), readTab_(TIGER_TAB));
  Logger.log(`Insert a row before: ${plan.inserts.join(', ') || 'none'}`);
  plan.sets.forEach((s) => Logger.log(`R${s.row}C${s.col}: ${s.value === '' ? '(blank)' : s.value}`));
}

function applyRiskDashboard() {
  const plan = planRiskDashboard(readTab_(DASHBOARD_TAB), readTab_(TIGER_TAB));
  const sheet = SpreadsheetApp.getActive().getSheetByName(DASHBOARD_TAB);
  plan.inserts.forEach((row) => sheet.insertRowBefore(row));
  const lastRow = Math.max(...plan.sets.map((s) => s.row));
  if (lastRow > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), lastRow - sheet.getMaxRows());
  plan.sets.forEach((s) => {
    const cell = sheet.getRange(s.row, s.col);
    if (s.like) {
      sheet.getRange(s.like.row, s.like.col).copyTo(cell, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    }
    cell.setValue(s.value);
  });
}
