/* Minimal .xlsx reader / writer with no external libraries.
 * Behaves like the openpyxl calls used by the original Python app. */
(function (root) {
'use strict';

/* ---------- ZIP ---------- */
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
async function unzip(buf) {
  const u = new Uint8Array(buf), dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  let e = u.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('File is not a zip file');
  const count = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const files = new Map(), td = new TextDecoder();
  for (let i = 0; i < count; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = td.decode(u.subarray(p + 46, p + 46 + nlen));
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    files.set(name, { method, data: u.subarray(start, start + csize) });
    p += 46 + nlen + xlen + clen;
  }
  return {
    has: n => files.has(n),
    async text(n) {
      const f = files.get(n);
      if (!f) return null;
      const raw = f.method === 0 ? f.data : await pipe(f.data, new DecompressionStream('deflate-raw'));
      return new TextDecoder().decode(raw);
    }
  };
}
async function zip(entries) {
  const te = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nb = te.encode(name), data = te.encode(content);
    const comp = await pipe(data, new CompressionStream('deflate-raw'));
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, 8, true);
    lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, comp.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(lh.buffer), nb, comp);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(10, 8, true);
    ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, comp.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, nb.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nb);
    offset += 30 + nb.length + comp.length;
  }
  const csize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, csize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

/* ---------- XML helpers ---------- */
function unesc(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e];
  });
}
/* XML parsers turn CR / CRLF into LF before entities are read */
const xmlText = s => unesc(s.indexOf('\r') < 0 ? s : s.replace(/\r\n?/g, '\n'));
function attrs(s) {
  const o = {}, re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(s))) o[m[1]] = unesc(m[2] !== undefined ? m[2] : m[3]);
  return o;
}
/* drop namespace prefixes on element names (some exporters write <x:row>) */
const stripNs = x => x.replace(/<(\/?)[A-Za-z_][\w.-]*:/g, '<$1');
function richText(inner) {
  const body = inner.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '', m;
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  while ((m = re.exec(body))) out += xmlText(m[1]);
  return out;
}

/* ---------- columns, dates ---------- */
function colLetter(n) {
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = (n - 1 - r) / 26; }
  return s;
}
function colIndex(s) {
  let n = 0;
  for (const ch of s) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}
function isDateFormat(code) {
  if (!code) return false;
  const first = code.split(';')[0]
    .replace(/"[^"]*"/g, '')
    .replace(/\[(?!hh?\]|mm?\]|ss?\])[^\]]*\]/gi, '');
  return /(^|[^\\_])[dmhys]/i.test(first);
}
const pad = (n, w = 2) => String(n).padStart(w, '0');
function makeDate(serial, date1904) {
  let day = Math.floor(serial);
  const ms = Math.round((serial - day) * 86400000);
  const hh = Math.floor(ms / 3600000), mi = Math.floor(ms / 60000) % 60,
        ss = Math.floor(ms / 1000) % 60, frac = ms % 1000;
  const time = pad(hh) + ':' + pad(mi) + ':' + pad(ss) + (frac ? '.' + pad(frac, 3) + '000' : '');
  if (serial >= 0 && serial < 1 && ms < 86400000) return { date: true, serial, kind: 'time', text: time };
  if (!date1904 && serial > 0 && serial < 60) day += 1;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(epoch + day * 86400000 + ms);
  const text = pad(d.getUTCFullYear(), 4) + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + time;
  return { date: true, serial: (d.getTime() - Date.UTC(1899, 11, 30)) / 86400000, kind: 'datetime', text };
}

/* ---------- shared formulas ---------- */
function shiftFormula(f, dr, dc) {
  const re = /("(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\])|(?<![A-Za-z0-9_.])(?:(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(!])|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![A-Za-z0-9_(!])|(\$?)(\d+):(\$?)(\d+)(?![A-Za-z0-9_]))/g;
  const C = (abs, c) => abs + (abs ? c : colLetter(colIndex(c) + dc));
  const R = (abs, r) => abs + (abs ? r : String(+r + dr));
  return f.replace(re, (m, skip, a1, c1, a2, r1, b1, c2, b2, c3, d1, r2, d2, r3) => {
    if (skip) return m;
    if (c1) return C(a1, c1) + R(a2, r1);
    if (c2) return C(b1, c2) + ':' + C(b2, c3);
    return R(d1, r2) + ':' + R(d2, r3);
  });
}

/* ---------- reader ---------- */
function resolvePath(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/');
  for (const p of target.split('/')) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); }
  return parts.join('/');
}
async function readWorkbook(buf) {
  const z = await unzip(buf);
  const xml = async n => { const t = await z.text(n); return t === null ? null : stripNs(t); };
  const wbXml = await xml('xl/workbook.xml');
  if (wbXml === null) throw new Error('File is not a valid Excel workbook');
  const relsXml = await xml('xl/_rels/workbook.xml.rels') || '';
  const rels = {};
  let m;
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  while ((m = relRe.exec(relsXml))) { const a = attrs(m[1]); rels[a.Id] = a; }
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wbXml);

  const shared = [];
  const ssXml = await xml('xl/sharedStrings.xml');
  if (ssXml) {
    const re = /<si>([\s\S]*?)<\/si>|<si\s*\/>/g;
    while ((m = re.exec(ssXml))) shared.push(richText(m[1] || ''));
  }

  const dateStyle = [];
  const stXml = await xml('xl/styles.xml');
  if (stXml) {
    const custom = {};
    const nf = /<numFmt\b([^>]*?)\/?>/g;
    while ((m = nf.exec(stXml))) { const a = attrs(m[1]); custom[a.numFmtId] = a.formatCode; }
    const xfs = (stXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || '';
    const xf = /<xf\b([^>]*?)\/?>/g;
    while ((m = xf.exec(xfs))) {
      const id = +(attrs(m[1]).numFmtId || 0);
      dateStyle.push(custom[id] !== undefined ? isDateFormat(custom[id]) : (id >= 14 && id <= 22) || (id >= 45 && id <= 47));
    }
  }

  const sheets = [];
  const sr = /<sheet\b([^>]*?)\/?>/g;
  while ((m = sr.exec(wbXml))) {
    const a = attrs(m[1]);
    const rid = a['r:id'] || Object.entries(a).find(([k]) => k.endsWith(':id'))?.[1];
    const rel = rels[rid];
    if (!rel || !/\/worksheet$/.test(rel.Type)) continue;
    const path = resolvePath('xl', rel.Target);
    sheets.push({ title: a.name, rows: async () => parseSheet(await xml(path), shared, dateStyle, date1904) });
  }
  return sheets;
}

function parseSheet(x, shared, dateStyle, date1904) {
  const dim = x.match(/<dimension\b[^>]*ref="(?:[A-Z]+\d+:)?([A-Z]+)(\d+)"/);
  const maxCol = dim ? colIndex(dim[1]) : null, maxRow = dim ? +dim[2] : null;
  const rows = [], masters = {};
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m, rowNo = 0;
  while ((m = rowRe.exec(x))) {
    const ra = attrs(m[1]);
    rowNo = ra.r ? +ra.r : rowNo + 1;
    if (maxRow !== null && rowNo > maxRow) break;
    const cells = [];
    let col = 0, last = 0, c;
    cellRe.lastIndex = 0;
    const body = m[2] || '';
    while ((c = cellRe.exec(body))) {
      const a = attrs(c[1]), inner = c[2] || '';
      let r = rowNo;
      if (a.r) { const p = a.r.match(/^([A-Z]+)(\d+)$/); col = colIndex(p[1]); r = +p[2]; } else col++;
      const t = a.t || 'n';
      const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
      let v = vm ? xmlText(vm[1]) : null, value = null;
      const fm = inner.match(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/);
      if (fm) {
        const fa = attrs(fm[1]);
        let text = '=' + xmlText(fm[2] || '');
        if (fa.t === 'shared') {
          if (masters[fa.si]) {
            const s = masters[fa.si];
            text = shiftFormula(s.text, r - s.r, col - s.c);
          } else if (text !== '=') masters[fa.si] = { text, r, c: col };
        }
        value = fa.t === 'array' ? { array: true, ref: fa.ref, text } : text;
      } else if (t === 'inlineStr') {
        const is = inner.match(/<is>([\s\S]*?)<\/is>/);
        value = is ? richText(is[1]) : null;
      } else if (v !== null && v !== '') {
        if (t === 's') value = shared[+v];
        else if (t === 'b') value = !!+v;
        else if (t === 'str' || t === 'e') value = v;
        else if (t === 'd') value = v.replace('T', ' ');
        else {
          let n = Number(v);
          if (!/[.eE]/.test(v) && !Number.isSafeInteger(n)) value = { bigint: true, text: v };
          else value = n;
          if (a.s && dateStyle[+a.s]) value = makeDate(n, date1904);
        }
      }
      cells[col - 1] = value;
      last = col;
    }
    while (rows.length < rowNo - 1) rows.push(new Array(maxCol || 0).fill(null));
    const width = maxCol || last;
    const out = new Array(width);
    for (let i = 0; i < width; i++) out[i] = cells[i] === undefined ? null : cells[i];
    rows[rowNo - 1] = out;
  }
  if (maxRow !== null && rows.length) while (rows.length < maxRow) rows.push(new Array(maxCol).fill(null));
  return rows;
}

/* ---------- writer ---------- */
const esc = s => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');

const BORDER = '<border><left style="thin"><color rgb="FFD1D5DB"/></left><right style="thin"><color rgb="FFD1D5DB"/></right><top style="thin"><color rgb="FFD1D5DB"/></top><bottom style="thin"><color rgb="FFD1D5DB"/></bottom><diagonal/></border>';
const DATE_FMT = { datetime: 164, time: 21 };

/* sheets: [{name, rows:[[value]], style(r,c)->'plain'|'head'|'red'|'orange', widths:{col:w}, grid, maxCol}] */
async function writeWorkbook(sheets, activeIndex) {
  const look = {
    plain: { font: 0, fill: 0, align: '' },
    head: { font: 3, fill: 4, align: '<alignment horizontal="center" wrapText="1"/>' },
    headfill: { font: 1, fill: 4, align: '' },
    red: { font: 1, fill: 2, align: '' },
    orange: { font: 2, fill: 3, align: '' }
  };
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], xfIndex = new Map();
  function xfId(style, fmt) {
    const key = style + '|' + fmt;
    let id = xfIndex.get(key);
    if (id === undefined) {
      const s = look[style];
      id = xfs.length;
      xfs.push(`<xf numFmtId="${fmt}" fontId="${s.font}" fillId="${s.fill}" borderId="1" xfId="0"${s.align ? ' applyAlignment="1">' + s.align + '</xf>' : '/>'}`);
      xfIndex.set(key, id);
    }
    return id;
  }
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const entries = [], names = [];

  sheets.forEach((sh, i) => {
    const nRows = Math.max(sh.rows.length, 1), nCols = sh.maxCol;
    const letters = [];
    for (let c = 1; c <= nCols; c++) letters.push(colLetter(c));
    const out = [];
    for (let r = 0; r < nRows; r++) {
      const row = sh.rows[r] || [];
      let line = `<row r="${r + 1}">`;
      const width = Math.max(nCols, row.length);
      for (let c = 0; c < width; c++) {
        const v = row[c];
        const ref = (letters[c] || colLetter(c + 1)) + (r + 1);
        const fmt = v && v.date ? DATE_FMT[v.kind] : 0;
        const s = c < nCols ? xfId(sh.style(r + 1, c + 1), fmt) : 0;
        const a = `<c r="${ref}" s="${s}"`;
        if (v === null || v === undefined || v === '') line += a + '/>';
        else if (typeof v === 'number') line += Number.isFinite(v) ? `${a}><v>${v}</v></c>` : a + '/>';
        else if (typeof v === 'boolean') line += `${a} t="b"><v>${v ? 1 : 0}</v></c>`;
        else if (typeof v === 'object') {
          if (v.date) line += `${a}><v>${v.serial}</v></c>`;
          else if (v.bigint) line += `${a}><v>${v.text}</v></c>`;
          else line += `${a}><f t="array" ref="${v.ref}">${esc(v.text.slice(1))}</f><v></v></c>`;
        } else if (v.length > 1 && v[0] === '=') line += `${a}><f>${esc(v.slice(1))}</f><v></v></c>`;
        else if (/^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)$/.test(v)) line += `${a} t="e"><v>${v}</v></c>`;
        else line += `${a} t="inlineStr"><is><t xml:space="preserve">${esc(v.slice(0, 32767))}</t></is></c>`;
      }
      out.push(line + '</row>');
    }
    let cols = '';
    for (let c = 1; c <= nCols; c++) if (sh.widths[c]) cols += `<col min="${c}" max="${c}" width="${sh.widths[c]}" customWidth="1"/>`;
    const ref = `A1:${colLetter(nCols)}${nRows}`;
    names.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(sh.name)}'!$A$1:$${colLetter(nCols)}$${nRows}</definedName>`);
    entries.push([`xl/worksheets/sheet${i + 1}.xml`,
      `${head}<worksheet xmlns="${ns}"><dimension ref="${ref}"/><sheetViews><sheetView${sh.grid ? '' : ' showGridLines="0"'}${i === activeIndex ? ' tabSelected="1"' : ''} topLeftCell="A1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr baseColWidth="8" defaultRowHeight="15"/>${cols ? '<cols>' + cols + '</cols>' : ''}<sheetData>${out.join('')}</sheetData><autoFilter ref="${ref}"/><pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/></worksheet>`]);
  });

  const fill = c => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/></patternFill></fill>`;
  const styles = `${head}<styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd h:mm:ss"/></numFmts><fonts count="4"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font><font><color rgb="FFFFFFFF"/></font><font><color rgb="FF111827"/></font><font><b val="1"/><color rgb="FFFFFFFF"/></font></fonts><fills count="5"><fill><patternFill/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FFFF0000')}${fill('FFFFA500')}${fill('FF123B7A')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${BORDER}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  entries.push(
    ['xl/styles.xml', styles],
    ['xl/workbook.xml', `${head}<workbook xmlns="${ns}" xmlns:r="${rns}"><bookViews><workbookView activeTab="${activeIndex}"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${names.join('')}</definedNames><calcPr calcId="124519" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${rns}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${rns}/styles" Target="styles.xml"/></Relationships>`],
    ['_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rns}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}</Types>`]
  );
  return zip(entries);
}

root.XLSXLite = { readWorkbook, writeWorkbook, colLetter };
})(typeof self !== 'undefined' ? self : globalThis);
