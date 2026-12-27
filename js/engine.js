/* TDLINX matching engine - line-for-line port of engine.py (rules R1-R24). */
(function (root) {
'use strict';
const X = root.XLSXLite;

const TDLINX_MATCH = 'TDLINX_MATCH';
const DUPLICATE_MATCH = 'DUPLICATE_MATCH';

const PLACEHOLDER_STORE_NUMS = new Set(['', '0', '00', '000', '0000', 'NA', 'N A', 'NONE', 'NULL', 'TBD', 'UNKNOWN', 'UNK']);
const GENERIC_NAME_TOKENS = new Set([
  'THE', 'AND', 'OF', 'AT', 'IN', 'STORE', 'SHOP', 'SHOPS', 'MARKET',
  'MARKETS', 'FOOD', 'FOODS', 'BAR', 'GRILL', 'CAFE', 'COFFEE', 'EXPRESS',
  'MART', 'CENTER', 'CENTRE', 'PLAZA', 'MALL', 'INC', 'LLC', 'CO', 'COMPANY',
  'LIQUOR', 'LIQUORS', 'WINE', 'WINES', 'BEER', 'GAS', 'STATION', 'FUEL',
  'DELI', 'BAKERY', 'PIZZA', 'RESTAURANT', 'HOUSE', 'CLUB', 'LOUNGE', 'DINER'
]);
const STREET_REPL = new Map(Object.entries({
  STREET: 'ST', ROAD: 'RD', AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', HIGHWAY: 'HWY',
  ROUTE: 'RTE', NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', SUITE: 'STE'
}));
const UNIT_MARKERS = new Set(['STE', 'APT', 'UNIT', 'BLDG', 'BUILDING', 'FL', 'FLOOR', 'RM', 'ROOM', 'NO', 'BOX']);

function memo(fn) {
  const cache = new Map();
  return s => { let v = cache.get(s); if (v === undefined) { v = fn(s); cache.set(s, v); } return v; };
}
/* Python str(value).strip() */
function raw(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') return String(v);
  return String(v.text).trim();
}
const normStr = memo(s => {
  if (!s) return '';
  return s.normalize('NFKD').replace(/[^\x00-\x7F]/g, '').toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ').trim();
});
const norm = v => normStr(raw(v));
const split = s => (s ? s.split(' ') : []);
const cleanStoreNum = memo(s => { const n = normStr(s); return !n || PLACEHOLDER_STORE_NUMS.has(n) ? '' : n; });
const sortedTokens = memo(s => {
  const toks = split(normStr(s)).filter(t => t.length >= 2 || /^\d+$/.test(t));
  return [...new Set(toks)].sort().join(' ');
});
const SKIP = new Set(['THE', 'AND', 'OF', 'AT', 'IN', 'STORE']);
const nameTokens = memo(s => new Set(split(normStr(s)).filter(t => t.length >= 2 && !SKIP.has(t))));
const normStreet = memo(s => split(normStr(s)).map(t => STREET_REPL.get(t) ?? t).join(' '));
const isPoBox = memo(s => {
  const n = normStreet(s);
  return !!n && /\b(?:PO\s*BOX|P\s*O\s*BOX|POST\s*OFFICE\s*BOX)\b/.test(n);
});
const zip5 = memo(s => {
  const n = normStr(s);
  if (!n) return '';
  const m = n.match(/^(\d{5})/);
  return m ? m[1] : n;
});
const baseAddr = memo(s => {
  const n = normStreet(s);
  if (!n || isPoBox(n)) return '';
  let tokens = n.split(' ');
  const i = tokens.findIndex(t => UNIT_MARKERS.has(t));
  if (i >= 0) tokens = tokens.slice(0, i);
  if (tokens.length >= 3 && /^\d+$/.test(tokens[tokens.length - 1])) tokens = tokens.slice(0, -1);
  return tokens.join(' ');
});
const addrParts = memo(s => {
  const n = normStreet(s);
  if (!n) return [null, ''];
  const m = n.match(/^(\d+)\s+(.+)$/);
  return m ? [Number(m[1]), m[2]] : [null, n];
});

function nameSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = new Set(split(a)), tb = new Set(split(b));
  const inter = (x, y) => { let n = 0; for (const v of x) if (y.has(v)) n++; return n; };
  let jacc = 0;
  if (ta.size && tb.size) { const i = inter(ta, tb); jacc = i / (ta.size + tb.size - i); }
  const bigrams = s => {
    const c = s.replace(/ /g, '');
    if (c.length < 2) return new Set(c ? [c] : []);
    const out = new Set();
    for (let i = 0; i < c.length - 1; i++) out.add(c.slice(i, i + 2));
    return out;
  };
  const ba = bigrams(a), bb = bigrams(b);
  const dice = ba.size && bb.size ? (2 * inter(ba, bb)) / (ba.size + bb.size) : 0;
  return Math.max(jacc, dice);
}

function hmapFromRow(header) {
  const d = new Map();
  (header || []).forEach((v, i) => {
    if (v !== null && v !== undefined) {
      const key = raw(v).toLowerCase();
      if (key && !d.has(key)) d.set(key, i + 1);
    }
  });
  return d;
}
function findCol(h, ...names) {
  for (const n of names) { const c = h.get(n.toLowerCase()); if (c) return c; }
  return null;
}

/* Python csv module, default dialect */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', i = 0, quoted = false, started = false;
  const n = text.length;
  const endRow = () => { if (started) row.push(field); rows.push(row); row = []; field = ''; started = false; };
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === ',') { row.push(field); field = ''; started = true; }
    else if (ch === '\r' || ch === '\n') { if (ch === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else if (ch === '"' && field === '') { quoted = true; started = true; }
    else { field += ch; started = true; }
    i++;
  }
  if (started) endRow();
  return rows;
}

function suffixOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i) : '';
}

/* file = {name, buffer: ArrayBuffer} */
async function loadTableRows(file, defaultTitle) {
  const suffix = (suffixOf(file.name) || '.xlsx').toLowerCase();
  if (suffix === '.csv') {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
    return { title: defaultTitle, rows: parseCsv(text) };
  }
  if (!['.xlsx', '.xlsm', '.xltx', '.xltm'].includes(suffix)) {
    if (suffix === '.xls') throw new Error('openpyxl does not support the old .xls file format, please use xlrd to read this file, or convert it to the more recent .xlsx file format.');
    if (suffix === '.xlsb') throw new Error('openpyxl does not support binary format .xlsb, please convert this file to .xlsx format if you want to open it with openpyxl');
    throw new Error(`openpyxl does not support ${suffix} file format, please check you can open it with Excel first. Supported formats are: .xlsx,.xlsm,.xltx,.xltm`);
  }
  const sheets = await X.readWorkbook(file.buffer);
  const cache = new Map();
  const rowsOf = async s => { if (!cache.has(s)) cache.set(s, await s.rows()); return cache.get(s); };
  let chosen = null;
  for (const s of sheets) {
    const h = hmapFromRow((await rowsOf(s))[0]);
    if (findCol(h, 'TDLINX_CODE', 'TDLinx Store Code') && findCol(h, 'USER_ID') && findCol(h, 'PROFILE_NAME')) { chosen = s; break; }
  }
  if (!chosen) {
    for (const s of sheets) {
      const h = hmapFromRow((await rowsOf(s))[0]);
      if (findCol(h, 'TDLinx Store Code', 'TDLINX_CODE') && findCol(h, 'Store Name') && findCol(h, 'Street Address')) { chosen = s; break; }
    }
  }
  if (!chosen) {
    if (sheets.length === 1) chosen = sheets[0];
    else throw new Error('Could not identify required sheet in workbook. Expected reference columns (TDLINX_CODE, USER_ID, PROFILE_NAME) or analysis columns (TDLinx Store Code, Store Name, Street Address).');
  }
  return { title: chosen.title, rows: await rowsOf(chosen) };
}

const K = (...p) => p.join('\x1f');
function push(map, key, val) { const a = map.get(key); if (a) a.push(val); else map.set(key, [val]); }

async function runCore(refRows, browserRows) {
  const hcCheck = browserRows.length ? hmapFromRow(browserRows[0]) : new Map();
  if (!(findCol(hcCheck, 'TDLinx Store Code', 'TDLINX_CODE') && findCol(hcCheck, 'Store Name') && findCol(hcCheck, 'Street Address'))) {
    throw new Error('Browser Duplicate workbook missing required columns: TDLinx Store Code, Store Name, Street Address.');
  }
  const hasRef = refRows.length > 0;

  const header = browserRows[0] || [];
  const helperNames = new Set(['MATCH_TYPE', 'MATCH_RULE', 'PARENT_TDLINX', 'PARENT_RED_TDLINX']);
  const keep = [];
  header.forEach((c, i) => { if (c === null || !helperNames.has(raw(c).toUpperCase())) keep.push(i); });
  const cleaned = browserRows.map(row => keep.map(i => (i < row.length ? row[i] : null)));

  const hc = cleaned.length ? hmapFromRow(cleaned[0]) : new Map();
  const tdc = findCol(hc, 'TDLinx Store Code', 'TDLINX_CODE'), namec = findCol(hc, 'Store Name'),
    addrc = findCol(hc, 'Street Address'), numc = findCol(hc, 'Store Number'), placec = findCol(hc, 'Place Name'),
    cityc = findCol(hc, 'City'), statec = findCol(hc, 'State'), zipc = findCol(hc, 'Postal Code', 'ZIP'),
    tradetypec = findCol(hc, 'Trade Type Desc', 'TRADE_TYPE', 'Trade Type'),
    tradecchc = findCol(hc, 'Trade Channel Desc', 'TRADE_CHANNEL', 'Trade Channel'),
    subchc = findCol(hc, 'Sub Channel Desc', 'SUB_CHANNEL', 'Sub Channel'),
    modc = findCol(hc, 'Modified Date', 'DATE_MODIFIED'),
    statusc = findCol(hc, 'Store Status', 'STORE_STATUS', 'Status');

  const owners = new Map();
  if (hasRef) {
    const hr = hmapFromRow(refRows[0]);
    const rt = findCol(hr, 'TDLINX_CODE', 'TDLinx Store Code'), ru = findCol(hr, 'USER_ID'), rp = findCol(hr, 'PROFILE_NAME');
    const missing = [['TDLINX_CODE', rt], ['USER_ID', ru], ['PROFILE_NAME', rp]].filter(x => !x[1]).map(x => x[0]);
    if (missing.length) throw new Error('Matches To Review workbook missing columns: ' + missing.join(', '));
    const seen = new Set();
    for (let i = 1; i < refRows.length; i++) {
      const row = refRows[i];
      const td = norm(row[rt - 1]);
      if (!td) continue;
      const u = raw(row[ru - 1]), p = raw(row[rp - 1]);
      const key = K(td, u, p);
      if (!seen.has(key)) { seen.add(key); push(owners, td, [u, p]); }
    }
  }

  const baseCol = cleaned.length ? cleaned[0].length : 0;
  const H_TYPE = baseCol + 1, H_RULE = baseCol + 2, H_PARENT = baseCol + 3;
  const outBrowser = cleaned.map(r => r.slice());
  outBrowser[0][H_TYPE - 1] = 'MATCH_TYPE';
  outBrowser[0][H_RULE - 1] = 'MATCH_RULE';
  outBrowser[0][H_PARENT - 1] = 'PARENT_TDLINX';
  const rowStyle = new Map();

  const data = new Map();
  const tdlinxRows = [];
  const excluded = new Set();

  for (let rIdx = 2; rIdx <= cleaned.length; rIdx++) {
    const row = cleaned[rIdx - 1];
    const cell = c => (c ? raw(row[c - 1]) : '');
    if (normStr(cell(statusc)) === 'DUP') excluded.add(rIdx);
    const addrRaw = cell(addrc), nameRaw = cell(namec);
    const [house, street] = addrParts(addrRaw);
    const name = normStr(nameRaw), compact = name.replace(/ /g, '');
    const z = zip5(cell(zipc));
    const v = {
      td: normStr(cell(tdc)), name, compact: compact.length >= 3 ? compact : '',
      sorted: sortedTokens(nameRaw), tokens: nameTokens(nameRaw),
      addr: normStreet(addrRaw), base: baseAddr(addrRaw), num: cleanStoreNum(cell(numc)),
      place: normStr(cell(placec)), city: normStr(cell(cityc)), state: normStr(cell(statec)),
      zip: z, zip3: z.length >= 3 ? z.slice(0, 3) : '', poBox: isPoBox(addrRaw), house, street
    };
    data.set(rIdx, v);
    if (hasRef && !excluded.has(rIdx) && v.td && owners.has(v.td)) {
      tdlinxRows.push(rIdx);
      outBrowser[rIdx - 1][H_TYPE - 1] = TDLINX_MATCH;
      outBrowser[rIdx - 1][H_RULE - 1] = TDLINX_MATCH;
      rowStyle.set(rIdx, 'red');
    }
  }

  const parents = hasRef ? tdlinxRows : [...data.keys()].filter(r => !excluded.has(r));
  const parentSet = new Set(tdlinxRows);

  const ix = {};
  for (const n of ['numName', 'addrZip', 'identity', 'cityStreetHouse', 'nameBase', 'baseZip', 'nameCsz', 'compactCsz',
    'numZip', 'numCityState', 'sortedZip', 'sortedAddr', 'nameStateHouse', 'nameZip', 'zip', 'nameZip3',
    'placeStateName', 'compactStateHouse', 'base', 'nameState']) ix[n] = new Map();

  for (const [r, v] of data) {
    if (excluded.has(r)) continue;
    const house = v.house !== null;
    if (v.num && v.name) push(ix.numName, K(v.num, v.name), r);
    if (v.addr && v.zip) push(ix.addrZip, K(v.addr, v.zip), r);
    if (v.name && v.addr && v.city && v.state) push(ix.identity, K(v.name, v.addr, v.city, v.state), r);
    if (v.city && v.street && house) push(ix.cityStreetHouse, K(v.city, v.street, v.house), r);
    if (v.name && v.base) push(ix.nameBase, K(v.name, v.base), r);
    if (v.base && v.zip) push(ix.baseZip, K(v.base, v.zip), r);
    if (v.name && v.city && v.state && v.zip) push(ix.nameCsz, K(v.name, v.city, v.state, v.zip), r);
    if (v.compact && v.city && v.state && v.zip) push(ix.compactCsz, K(v.compact, v.city, v.state, v.zip), r);
    if (v.num && v.zip) push(ix.numZip, K(v.num, v.zip), r);
    if (v.num && v.city && v.state) push(ix.numCityState, K(v.num, v.city, v.state), r);
    if (v.sorted && v.zip) push(ix.sortedZip, K(v.sorted, v.zip), r);
    if (v.sorted && v.addr) push(ix.sortedAddr, K(v.sorted, v.addr), r);
    if (v.name && v.state && house) push(ix.nameStateHouse, K(v.name, v.state, v.house), r);
    if (v.name && v.zip) push(ix.nameZip, K(v.name, v.zip), r);
    if (v.zip && (v.tokens.size || v.compact)) push(ix.zip, v.zip, r);
    if (v.name && v.zip3) push(ix.nameZip3, K(v.name, v.zip3), r);
    if (v.place && v.state && v.name) push(ix.placeStateName, K(v.place, v.state, v.name), r);
    if (v.compact && v.state && house) push(ix.compactStateHouse, K(v.compact, v.state, v.house), r);
    if (v.base) push(ix.base, v.base, r);
    if (v.name && v.state) push(ix.nameState, K(v.name, v.state), r);
  }

  const pairs = [];
  const dupes = new Map();
  const DELTAS = [-2, -1, 0, 1, 2];

  for (const pr of parents) {
    const p = data.get(pr);
    const cand = new Set();
    const add = (m, key) => { const a = m.get(key); if (a) for (const r of a) cand.add(r); };
    const house = p.house !== null;
    if (p.num && p.name) add(ix.numName, K(p.num, p.name));
    if (p.addr && p.zip) add(ix.addrZip, K(p.addr, p.zip));
    if (p.name && p.addr && p.city && p.state) add(ix.identity, K(p.name, p.addr, p.city, p.state));
    if (p.city && p.street && house) for (const d of DELTAS) add(ix.cityStreetHouse, K(p.city, p.street, p.house + d));
    if (p.name && p.base) add(ix.nameBase, K(p.name, p.base));
    if (p.base && p.zip) add(ix.baseZip, K(p.base, p.zip));
    if (p.name && p.city && p.state && p.zip) add(ix.nameCsz, K(p.name, p.city, p.state, p.zip));
    if (p.compact && p.city && p.state && p.zip) add(ix.compactCsz, K(p.compact, p.city, p.state, p.zip));
    if (p.num && p.zip) add(ix.numZip, K(p.num, p.zip));
    if (p.num && p.city && p.state) add(ix.numCityState, K(p.num, p.city, p.state));
    if (p.sorted && p.zip) add(ix.sortedZip, K(p.sorted, p.zip));
    if (p.sorted && p.addr) add(ix.sortedAddr, K(p.sorted, p.addr));
    if (p.name && p.state && house) for (const d of DELTAS) add(ix.nameStateHouse, K(p.name, p.state, p.house + d));
    if (p.name && p.zip) add(ix.nameZip, K(p.name, p.zip));
    if (p.zip && (p.tokens.size || p.compact)) add(ix.zip, p.zip);
    if (p.name && p.zip3) add(ix.nameZip3, K(p.name, p.zip3));
    if (p.place && p.state && p.name) add(ix.placeStateName, K(p.place, p.state, p.name));
    if (p.compact && p.state && house) for (const d of DELTAS) add(ix.compactStateHouse, K(p.compact, p.state, p.house + d));
    if (p.base) add(ix.base, p.base);
    if (p.name && p.state) add(ix.nameState, K(p.name, p.state));

    for (const r of [...cand].sort((a, b) => a - b)) {
      if (r === pr || (hasRef && parentSet.has(r)) || excluded.has(r)) continue;
      if (!hasRef && r < pr) continue;
      const rules = applyRules(p, data.get(r));
      if (rules.length) {
        pairs.push([pr, r, rules]);
        let info = dupes.get(r);
        if (!info) dupes.set(r, (info = { rules: new Set(), parents: new Set() }));
        for (const x of rules) info.rules.add(x);
        info.parents.add(p.td || `ROW_${pr}`);
      }
    }
  }

  for (const [r, info] of dupes) {
    outBrowser[r - 1][H_TYPE - 1] = DUPLICATE_MATCH;
    outBrowser[r - 1][H_RULE - 1] = [...info.rules].sort().join(',');
    outBrowser[r - 1][H_PARENT - 1] = [...info.parents].sort().join(',');
    rowStyle.set(r, 'orange');
  }

  const heads = ['PAIR_ID', 'TYPE', 'USER_ID', 'PROFILE_NAME', 'PARENT_TDLINX', 'RECORD_TDLINX', 'STORE_NAME',
    'STORE_NUMBER', 'STREET_ADDRESS', 'PLACE_NAME', 'CITY', 'STATE', 'POSTAL_CODE', 'TRADE_TYPE',
    'TRADE_CHANNEL', 'SUB_CHANNEL', 'MODIFIED_DATE', 'MATCH_RULE', 'CSV_ROW'];
  const summary = [heads];
  const sumStyle = [null];

  const grouped = new Map();
  for (const [pr, r, rules] of pairs) push(grouped, pr, [r, rules]);

  const val = (r, c) => (c ? raw(cleaned[r - 1][c - 1]) : '');
  const modVal = r => (modc ? cleaned[r - 1][modc - 1] : '');
  const fields = r => [val(r, tdc), val(r, namec), val(r, numc), val(r, addrc), val(r, placec), val(r, cityc),
    val(r, statec), val(r, zipc), val(r, tradetypec), val(r, tradecchc), val(r, subchc), modVal(r)];

  let pairId = 0;
  for (const pr of parents) {
    const matches = grouped.get(pr);
    if (!matches) continue;
    pairId++;
    const p = data.get(pr);
    const ownerRows = (hasRef && owners.get(p.td)) || [['', '']];
    const label = p.td || `ROW_${pr}`;
    for (const [user, profile] of ownerRows) {
      summary.push([pairId, hasRef ? TDLINX_MATCH : 'PARENT', user, profile, label, ...fields(pr),
        hasRef ? TDLINX_MATCH : 'PARENT_RECORD', pr]);
      sumStyle.push(hasRef ? 'red' : 'headfill');
      const seen = new Set();
      for (const [r, rules] of matches) {
        if (seen.has(r)) continue;
        seen.add(r);
        summary.push([pairId, DUPLICATE_MATCH, user, profile, label, ...fields(r), rules.join(','), r]);
        sumStyle.push('orange');
      }
    }
  }

  const sheets = [];
  if (hasRef) {
    const refMax = refRows[0].length || 1;
    sheets.push({ name: 'Matches To Review', rows: refRows, maxCol: refMax, grid: false,
      widths: Object.fromEntries(Array.from({ length: refMax }, (_, i) => [i + 1, 18])),
      style: r => (r === 1 ? 'head' : 'plain') });
  }
  sheets.push({ name: 'Dupe Browser', rows: outBrowser, maxCol: H_PARENT, grid: true,
    widths: Object.fromEntries(Array.from({ length: H_PARENT }, (_, i) => [i + 1, i + 1 >= H_TYPE ? 38 : 16])),
    style: r => (r === 1 ? 'head' : rowStyle.get(r) || 'plain') });
  const sumWidths = [10, 18, 18, 22, 21, 18, 30, 16, 32, 22, 20, 18, 14, 24, 28, 28, 20, 42, 10];
  sheets.push({ name: 'Summary', rows: summary, maxCol: 19, grid: false,
    widths: Object.fromEntries(sumWidths.map((w, i) => [i + 1, w])),
    style: r => (r === 1 ? 'head' : sumStyle[r - 1]) });

  const bytes = await X.writeWorkbook(sheets, hasRef ? 1 : 0);
  return { bytes, tdlinxRows: tdlinxRows.length, duplicateRows: dupes.size, pairGroups: pairId };
}

function applyRules(p, d) {
  const rules = [];
  if (p.num && p.name && p.num === d.num && p.name === d.name) rules.push('R1_STORE_NUMBER_AND_NAME');
  if (p.addr && p.zip && p.addr === d.addr && p.zip === d.zip && !(p.poBox && d.poBox)) rules.push('R2_ADDRESS_AND_POSTAL');
  if (p.name && p.addr && p.city && p.state && p.name === d.name && p.addr === d.addr && p.city === d.city && p.state === d.state) rules.push('R3_STORE_IDENTITY');
  if (p.td && d.td && p.td !== d.td && p.name && p.addr && p.zip && p.name === d.name && p.addr === d.addr && p.zip === d.zip) rules.push('R4_DIFFERENT_TDLINX_SAME_STORE');

  let shared = false;
  for (const t of p.tokens) if (d.tokens.has(t)) { shared = true; break; }
  const compactOverlap = !!(p.compact && d.compact && (d.compact.includes(p.compact) || p.compact.includes(d.compact)));
  const overlapOk = shared || compactOverlap;

  if (p.name && d.name && p.name !== d.name && p.addr && p.zip && p.addr === d.addr && p.zip === d.zip) {
    rules.push(!overlapOk && !(p.num && p.num === d.num) ? 'R5_MULTI_TENANT_SAME_LOCATION' : 'R5_DIFFERENT_NAME_SAME_LOCATION');
  }

  const bothHouse = p.house !== null && d.house !== null;
  const gap = bothHouse ? Math.abs(p.house - d.house) : Infinity;
  const variant = !!((p.name && d.name && p.name !== d.name && (d.name.includes(p.name) || p.name.includes(d.name)))
    || (p.compact && d.compact && p.compact !== d.compact && (d.compact.includes(p.compact) || p.compact.includes(d.compact))));
  if (variant && p.city && p.city === d.city && p.street && p.street === d.street && gap <= 2) rules.push('R6_NAME_VARIANT_NEARBY_ADDRESS');

  const sameState = !p.state || !d.state || p.state === d.state;
  const sameCityIf = !p.city || !d.city || p.city === d.city;
  const sameZipIf = !p.zip || !d.zip || p.zip === d.zip;
  if (p.name && p.name === d.name && p.base && p.base === d.base && sameState && sameCityIf && sameZipIf) rules.push('R7_SAME_STORE_BASE_ADDRESS');

  const sameCsz = !!(p.city && p.state && p.zip && p.city === d.city && p.state === d.state && p.zip === d.zip);
  const sameNameSpace = !!((p.name && p.name === d.name) || (p.compact && p.compact === d.compact));
  if (sameCsz && sameNameSpace) rules.push('R8_NAME_CITY_STATE_ZIP');

  const streetPrefix = !!(p.street && d.street && (p.street.startsWith(d.street) || d.street.startsWith(p.street)));
  const partialAddr = !!(p.addr && d.addr && p.addr !== d.addr && (
    (p.street && p.street === d.street && gap <= 5)
    || (p.house !== null && p.house === d.house && streetPrefix)
    || ((p.house === null || d.house === null) && ((p.street && p.street === d.street) || (p.base && p.base === d.base)))
  ));
  if (sameCsz && sameNameSpace && partialAddr) rules.push('R9_SAME_NAME_PARTIAL_ADDR_CITY_STATE_ZIP');

  const sameNumLoc = !!(p.num && p.num === d.num && ((p.zip && p.zip === d.zip) || (p.city && p.state && p.city === d.city && p.state === d.state)));
  if (sameNumLoc) rules.push('R10_STORE_NUM_LOCATION');

  if (overlapOk && p.city && p.state && p.city === d.city && p.state === d.state && p.street && p.street === d.street && gap <= 1) rules.push('R11_STREET_HOUSE_NAME_OVERLAP');
  if (p.sorted && p.sorted === d.sorted && ((p.zip && p.zip === d.zip) || (p.addr && p.addr === d.addr))) rules.push('R12_SORTED_NAME_ADDR_OR_ZIP');
  if (overlapOk && p.base && p.base === d.base && p.zip && p.zip === d.zip) rules.push('R13_BASE_ADDR_ZIP_NAME_OVERLAP');

  if (p.name && p.name === d.name && p.state && p.state === d.state && gap <= 2 && streetPrefix && !(p.poBox && d.poBox)) rules.push('R14_SAME_NAME_STATE_STREET');
  if (p.name && p.zip && p.name === d.name && p.zip === d.zip) rules.push('R15_STORE_NAME_AND_POSTAL');

  let distinctive = false;
  for (const t of p.tokens) if (!GENERIC_NAME_TOKENS.has(t) && d.tokens.has(t)) { distinctive = true; break; }
  const substr = !!((p.name && d.name && p.name.length >= 5 && d.name.includes(p.name))
    || (p.name && d.name && d.name.length >= 5 && p.name.includes(d.name)));
  const partialName = !!(p.name && d.name && p.name !== d.name && (distinctive || compactOverlap || substr));
  if (partialName && p.zip && p.zip === d.zip) rules.push('R16_PARTIAL_NAME_AND_POSTAL');

  let oneDigit = false;
  if (p.zip.length === 5 && d.zip.length === 5) {
    let diff = 0;
    for (let i = 0; i < 5; i++) if (p.zip[i] !== d.zip[i]) diff++;
    oneDigit = diff === 1;
  }
  const partialZip = !!(p.zip && d.zip && p.zip !== d.zip && ((p.zip3 && p.zip3 === d.zip3) || oneDigit));
  if (p.name && p.name === d.name && partialZip) rules.push('R17_STORE_NAME_AND_PARTIAL_POSTAL');
  if (partialName && partialZip && ((p.state && d.state && p.state === d.state) || (gap <= 2 && streetPrefix))) rules.push('R18_PARTIAL_NAME_AND_PARTIAL_POSTAL_SAME_STREET');
  if (p.num && d.num && p.num === d.num && partialZip && sameState) rules.push('R19_STORE_NUM_AND_PARTIAL_POSTAL');
  if (p.name && d.name && p.name === d.name && p.place && d.place && p.place === d.place && p.state && d.state && p.state === d.state) rules.push('R20_STORE_NAME_AND_PLACE_NAME');
  if (p.compact && d.compact && p.compact === d.compact && p.state && d.state && p.state === d.state && gap <= 2 && streetPrefix && !(p.poBox && d.poBox)) rules.push('R21_COMPACT_NAME_AND_PARTIAL_ADDR_STATE');
  if (p.name && d.name && p.name !== d.name && p.base && d.base && p.base === d.base && p.zip && d.zip && p.zip === d.zip
    && !(p.poBox && d.poBox) && nameSimilarity(p.name, d.name) >= 0.72) rules.push('R22_FUZZY_NAME_SAME_BASE_ADDR_ZIP');
  if (p.name && p.state && p.name === d.name && p.state === d.state) rules.push('R23_STORE_NAME_AND_STATE');
  if (partialName && p.state && d.state && p.state === d.state) rules.push('R24_PARTIAL_NAME_AND_STATE');
  return rules.sort();
}

async function processWorkbook(matchesFile, browserFile) {
  const ref = await loadTableRows(matchesFile, 'Matches To Review');
  const browser = await loadTableRows(browserFile, 'Dupe Browser');
  return runCore(ref.rows, browser.rows);
}

root.TDOEngine = { processWorkbook };
})(typeof self !== 'undefined' ? self : globalThis);
