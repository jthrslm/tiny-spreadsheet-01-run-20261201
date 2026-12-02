// Tiny spreadsheet evaluator: implements make.fun's formula subset v1
// (generator/subject/SPEC.md) from scratch. Reads every workbook under the
// input dir, evaluates each formula cell, writes values.txt per instance.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- values ----------
// A value is a number, a string, a boolean, null (blank) or { e: code }.
const err = (code) => ({ e: code });
const isErr = (v) => v !== null && typeof v === 'object' && typeof v.e === 'string';
const DIV0 = err('#DIV/0!'), VALUE = err('#VALUE!'), REF = err('#REF!'),
  NAME = err('#NAME?'), NA = err('#N/A'), NUM = err('#NUM!'), CIRC = err('#CIRC!');

// ---------- cells ----------
const colOf = (s) => s.charCodeAt(0) - 64; // 'A' -> 1
const refText = (c, r) => String.fromCharCode(64 + c) + r;
const cellKey = (c, r) => r * 32 + c;

function constantOf(content) {
  if (content.startsWith("'")) return content.slice(1);
  if (content === 'TRUE') return true;
  if (content === 'FALSE') return false;
  if (/^-?\d+(\.\d+)?$/.test(content)) return Number(content);
  return content;
}

function readWorkbook(text) {
  const cells = new Map();
  const order = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const tab = line.indexOf('\t');
    const ref = line.slice(0, tab);
    const content = line.slice(tab + 1);
    const c = colOf(ref[0]);
    const r = Number(ref.slice(1));
    const formula = content.startsWith('=');
    cells.set(cellKey(c, r), { ref, c, r, content, formula, ast: null, value: formula ? undefined : constantOf(content) });
    order.push(ref);
  }
  return { cells, order };
}

// ---------- tokenizer ----------
function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if (ch >= '0' && ch <= '9') {
      let j = i;
      while (j < src.length && src[j] >= '0' && src[j] <= '9') j++;
      if (src[j] === '.' && src[j + 1] >= '0' && src[j + 1] <= '9') {
        j++;
        while (j < src.length && src[j] >= '0' && src[j] <= '9') j++;
      }
      toks.push({ t: 'num', v: Number(src.slice(i, j)) });
      i = j; continue;
    }
    if (ch === '"') {
      let j = i + 1, s = '';
      while (j < src.length) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') { s += '"'; j += 2; }
          else { j++; break; }
        } else { s += src[j]; j++; }
      }
      toks.push({ t: 'str', v: s });
      i = j; continue;
    }
    if (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      let j = i;
      if (src[j] === '$') j++;
      const letterAt = j;
      while (j < src.length && /[A-Za-z0-9_.$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      const refMatch = /^\$?([A-Z])\$?([1-9]\d{0,2})$/.exec(word.toUpperCase());
      const next = src[j];
      if (refMatch && next !== '(' && !(next && /[A-Za-z0-9_.]/.test(next))) {
        toks.push({ t: 'ref', c: colOf(refMatch[1]), r: Number(refMatch[2]) });
      } else {
        toks.push({ t: 'word', v: word.replaceAll('$', '').toUpperCase() });
      }
      void letterAt;
      i = j; continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') { toks.push({ t: 'op', v: two }); i += 2; continue; }
    toks.push({ t: 'op', v: ch });
    i++;
  }
  return toks;
}

// ---------- parser ----------
// Precedence (loose to tight): comparison, &, + -, * /, ^ (left assoc),
// postfix %, prefix sign (tighter than ^), primary.
function parse(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (v) => { if (toks[p] && toks[p].t === 'op' && toks[p].v === v) { p++; return true; } return false; };

  function parseComparison() {
    let left = parseConcat();
    while (peek() && peek().t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) {
      const op = toks[p++].v;
      left = { k: 'bin', op, a: left, b: parseConcat() };
    }
    return left;
  }
  function parseConcat() {
    let left = parseAdd();
    while (eat('&')) left = { k: 'bin', op: '&', a: left, b: parseAdd() };
    return left;
  }
  function parseAdd() {
    let left = parseMul();
    for (;;) {
      if (eat('+')) left = { k: 'bin', op: '+', a: left, b: parseMul() };
      else if (eat('-')) left = { k: 'bin', op: '-', a: left, b: parseMul() };
      else return left;
    }
  }
  function parseMul() {
    let left = parsePow();
    for (;;) {
      if (eat('*')) left = { k: 'bin', op: '*', a: left, b: parsePow() };
      else if (eat('/')) left = { k: 'bin', op: '/', a: left, b: parsePow() };
      else return left;
    }
  }
  function parsePow() {
    let left = parsePercent();
    while (eat('^')) left = { k: 'bin', op: '^', a: left, b: parsePercent() };
    return left;
  }
  function parsePercent() {
    let node = parseSign();
    while (eat('%')) node = { k: 'pct', a: node };
    return node;
  }
  function parseSign() {
    if (eat('-')) return { k: 'neg', a: parseSign() };
    if (eat('+')) return { k: 'pos', a: parseSign() };
    return parsePrimary();
  }
  function parsePrimary() {
    const tok = toks[p++];
    if (!tok) return { k: 'name' };
    if (tok.t === 'num') return { k: 'num', v: tok.v };
    if (tok.t === 'str') return { k: 'str', v: tok.v };
    if (tok.t === 'ref') {
      if (eat(':')) {
        const end = toks[p++];
        return { k: 'range', c1: Math.min(tok.c, end.c), r1: Math.min(tok.r, end.r), c2: Math.max(tok.c, end.c), r2: Math.max(tok.r, end.r) };
      }
      return { k: 'ref', c: tok.c, r: tok.r };
    }
    if (tok.t === 'word') {
      if (eat('(')) {
        const args = [];
        if (!eat(')')) {
          for (;;) {
            args.push(parseComparison());
            if (eat(',')) continue;
            eat(')');
            break;
          }
        }
        return { k: 'call', name: tok.v, args };
      }
      if (tok.v === 'TRUE') return { k: 'bool', v: true };
      if (tok.v === 'FALSE') return { k: 'bool', v: false };
      return { k: 'name' };
    }
    if (tok.t === 'op' && tok.v === '(') {
      const inner = parseComparison();
      eat(')');
      return inner;
    }
    return { k: 'name' };
  }
  return parseComparison();
}

// Every ref/range a formula names (for the circular-reference graph).
function namedCells(node, refs, rects) {
  if (!node) return;
  if (node.k === 'ref') refs.push(node);
  else if (node.k === 'range') rects.push(node);
  else if (node.k === 'bin') { namedCells(node.a, refs, rects); namedCells(node.b, refs, rects); }
  else if (node.k === 'pct' || node.k === 'neg' || node.k === 'pos') namedCells(node.a, refs, rects);
  else if (node.k === 'call') for (const a of node.args) namedCells(a, refs, rects);
}

// ---------- coercions ----------
const NUM_TEXT = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(%?)\s*$/;
function toNum(v) {
  if (typeof v === 'number') return v;
  if (v === null) return 0;
  if (isErr(v)) return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const m = NUM_TEXT.exec(v);
  if (!m) return VALUE;
  return m[2] === '%' ? Number(m[1]) / 100 : Number(m[1]);
}
function numText(n) {
  if (n === 0) return '0';
  return String(Number(n.toPrecision(15)));
}
function toText(v) {
  if (typeof v === 'string') return v;
  if (v === null) return '';
  if (isErr(v)) return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return numText(v);
}
function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (v === null) return false;
  if (isErr(v)) return v;
  if (typeof v === 'number') return v !== 0;
  const up = v.toUpperCase();
  if (up === 'TRUE') return true;
  if (up === 'FALSE') return false;
  return VALUE;
}
const toInt = (v) => { const n = toNum(v); return isErr(n) ? n : Math.trunc(n); };
const fin = (x) => (Number.isFinite(x) ? (x === 0 ? 0 : x) : NUM);

// ---------- dates (proleptic Gregorian, Excel serials) ----------
function daysFromCivil(y, m, d) {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function civilFromDays(z) {
  const zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: m <= 2 ? y + 1 : y, m, d };
}
const EPOCH = daysFromCivil(1899, 12, 30);
const SERIAL_MIN = 61, SERIAL_MAX = 2958465;

// ---------- comparison ----------
function typeRank(v) { return typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2; }
function compareVals(a, b) {
  // returns -1/0/1, or an error value
  if (isErr(a)) return a;
  if (isErr(b)) return b;
  if (a === null && b === null) return 0;
  if (a === null) a = typeof b === 'number' ? 0 : typeof b === 'string' ? '' : false;
  if (b === null) b = typeof a === 'number' ? 0 : typeof a === 'string' ? '' : false;
  const ra = typeRank(a), rb = typeRank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (typeof a === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string') {
    const x = a.toLowerCase(), y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a === b ? 0 : a === false ? -1 : 1;
}

// ---------- evaluator ----------
function makeEvaluator(wb) {
  const { cells } = wb;
  for (const cell of cells.values()) {
    if (cell.formula) cell.ast = parse(cell.content.slice(1));
  }
  // circular references: Tarjan over the static reference graph
  const formulas = [...cells.values()].filter((x) => x.formula);
  const deps = new Map();
  for (const f of formulas) {
    const refs = [], rects = [];
    namedCells(f.ast, refs, rects);
    const out = new Set();
    for (const s of refs) {
      const g = cells.get(cellKey(s.c, s.r));
      if (g && g.formula) out.add(g);
    }
    for (const q of rects) {
      for (const g of formulas) {
        if (g.c >= q.c1 && g.c <= q.c2 && g.r >= q.r1 && g.r <= q.r2) out.add(g);
      }
    }
    deps.set(f, [...out]);
  }
  const circular = new Set();
  {
    let counter = 0;
    const idx = new Map(), low = new Map(), stack = [], onStack = new Set();
    const visit = (v) => {
      idx.set(v, counter); low.set(v, counter); counter++;
      stack.push(v); onStack.add(v);
      for (const w of deps.get(v)) {
        if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); }
        else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
      }
      if (low.get(v) === idx.get(v)) {
        const comp = [];
        let w;
        do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
        if (comp.length > 1 || deps.get(v).includes(v)) for (const x of comp) circular.add(x);
      }
    };
    for (const f of formulas) if (!idx.has(f)) visit(f);
  }

  function cellValue(c, r) {
    const x = cells.get(cellKey(c, r));
    if (!x) return null;
    if (!x.formula) return x.value;
    if (circular.has(x)) return CIRC;
    if (x.value === undefined) {
      const v = ev(x.ast);
      x.value = v === null ? 0 : v;
    }
    return x.value;
  }

  function rangeCells(node) {
    const out = [];
    for (let r = node.r1; r <= node.r2; r++) {
      for (let c = node.c1; c <= node.c2; c++) out.push(cellValue(c, r));
    }
    return out;
  }
  // For a *reference* argument: list of values, or null when it is not a ref/range.
  function refValues(node) {
    if (node.k === 'ref') return [cellValue(node.c, node.r)];
    if (node.k === 'range') return rangeCells(node);
    return null;
  }
  function refRect(node) {
    if (node.k === 'ref') return { c1: node.c, r1: node.r, c2: node.c, r2: node.r };
    if (node.k === 'range') return node;
    return null;
  }

  function ev(node) {
    switch (node.k) {
      case 'num': return node.v;
      case 'str': return node.v;
      case 'bool': return node.v;
      case 'name': return NAME;
      case 'ref': return cellValue(node.c, node.r);
      case 'range': return VALUE;
      case 'pct': { const n = toNum(ev(node.a)); return isErr(n) ? n : fin(n / 100); }
      case 'neg': { const n = toNum(ev(node.a)); return isErr(n) ? n : fin(-n); }
      case 'pos': return ev(node.a);
      case 'bin': return evBin(node);
      case 'call': return evCall(node);
      default: return VALUE;
    }
  }

  function evBin(node) {
    const op = node.op;
    const a = ev(node.a);
    if (isErr(a)) return a;
    const b = ev(node.b);
    if (isErr(b)) return b;
    if (op === '&') {
      const ta = toText(a); if (isErr(ta)) return ta;
      const tb = toText(b); if (isErr(tb)) return tb;
      return ta + tb;
    }
    if (['=', '<>', '<', '>', '<=', '>='].includes(op)) {
      const cmp = compareVals(a, b);
      if (isErr(cmp)) return cmp;
      switch (op) {
        case '=': return cmp === 0;
        case '<>': return cmp !== 0;
        case '<': return cmp < 0;
        case '>': return cmp > 0;
        case '<=': return cmp <= 0;
        case '>=': return cmp >= 0;
      }
    }
    const na = toNum(a); if (isErr(na)) return na;
    const nb = toNum(b); if (isErr(nb)) return nb;
    switch (op) {
      case '+': return fin(na + nb);
      case '-': return fin(na - nb);
      case '*': return fin(na * nb);
      case '/': return nb === 0 ? DIV0 : fin(na / nb);
      case '^': {
        if (na === 0 && nb === 0) return NUM;
        if (na === 0 && nb < 0) return DIV0;
        const p = Math.pow(na, nb);
        return Number.isNaN(p) ? NUM : fin(p);
      }
    }
    return VALUE;
  }

  // lookup over a list of values (row-major), spec's three types
  function lookup(value, list, type) {
    let found = -1;
    for (let i = 0; i < list.length; i++) {
      const cell = list[i];
      if (cell === null || isErr(cell) || typeof cell !== typeof value) continue;
      const cmp = compareVals(cell, value);
      if (type === 0) { if (cmp === 0) return i; }
      else if (type === 1) { if (cmp > 0) break; found = i; }
      else { if (cmp < 0) break; found = i; }
    }
    return found;
  }

  function aggNumbers(args) {
    // returns { nums } or an error value
    const nums = [];
    for (const arg of args) {
      const vals = refValues(arg);
      if (vals) {
        for (const v of vals) {
          if (isErr(v)) return v;
          if (typeof v === 'number') nums.push(v);
        }
      } else {
        const v = ev(arg);
        if (isErr(v)) return v;
        const n = toNum(v);
        if (isErr(n)) return n;
        nums.push(n);
      }
    }
    return { nums };
  }

  function evCall(node) {
    const name = node.name;
    const args = node.args;
    switch (name) {
      case 'SUM': case 'AVERAGE': case 'MIN': case 'MAX': {
        const got = aggNumbers(args);
        if (isErr(got)) return got;
        const { nums } = got;
        if (name === 'SUM' || name === 'AVERAGE') {
          let s = 0;
          for (const n of nums) s += n;
          if (!Number.isFinite(s)) return NUM;
          if (name === 'SUM') return fin(s);
          return nums.length === 0 ? DIV0 : fin(s / nums.length);
        }
        if (nums.length === 0) return 0;
        return name === 'MIN' ? Math.min(...nums) : Math.max(...nums);
      }
      case 'COUNT': {
        let count = 0;
        for (const arg of args) {
          const vals = refValues(arg);
          if (vals) {
            for (const v of vals) if (typeof v === 'number') count++;
          } else {
            const v = ev(arg);
            if (typeof v === 'number' || typeof v === 'boolean') count++;
            else if (typeof v === 'string' && !isErr(toNum(v))) count++;
          }
        }
        return count;
      }
      case 'IF': {
        if (args.length < 2 || args.length > 3) return VALUE;
        const cond = toBool(ev(args[0]));
        if (isErr(cond)) return cond;
        if (cond) return ev(args[1]);
        return args.length === 3 ? ev(args[2]) : false;
      }
      case 'VLOOKUP': {
        if (args.length < 3 || args.length > 4) return VALUE;
        const value = ev(args[0]);
        if (isErr(value)) return value;
        if (value === null) return NA;
        const rect = refRect(args[1]);
        if (!rect) return VALUE;
        const col = toInt(ev(args[2]));
        if (isErr(col)) return col;
        let approx = true;
        if (args.length === 4) {
          approx = toBool(ev(args[3]));
          if (isErr(approx)) return approx;
        }
        if (col < 1) return VALUE;
        if (col > rect.c2 - rect.c1 + 1) return REF;
        const firstCol = [];
        for (let r = rect.r1; r <= rect.r2; r++) firstCol.push(cellValue(rect.c1, r));
        const at = lookup(value, firstCol, approx ? 1 : 0);
        if (at < 0) return NA;
        return cellValue(rect.c1 + col - 1, rect.r1 + at);
      }
      case 'INDEX': {
        if (args.length < 2 || args.length > 3) return VALUE;
        const rect = refRect(args[0]);
        if (!rect) return VALUE;
        const height = rect.r2 - rect.r1 + 1, width = rect.c2 - rect.c1 + 1;
        let row, col;
        if (args.length === 2) {
          const n = toInt(ev(args[1]));
          if (isErr(n)) return n;
          if (height === 1 && width > 1) { row = 1; col = n; }
          else { row = n; col = 1; }
        } else {
          row = toInt(ev(args[1]));
          if (isErr(row)) return row;
          col = toInt(ev(args[2]));
          if (isErr(col)) return col;
        }
        if (row < 1 || col < 1) return VALUE;
        if (row > height || col > width) return REF;
        return cellValue(rect.c1 + col - 1, rect.r1 + row - 1);
      }
      case 'MATCH': {
        if (args.length < 2 || args.length > 3) return VALUE;
        const value = ev(args[0]);
        if (isErr(value)) return value;
        if (value === null) return NA;
        const rect = refRect(args[1]);
        if (!rect) return VALUE;
        let type = 1;
        if (args.length === 3) {
          const t = toInt(ev(args[2]));
          if (isErr(t)) return t;
          type = Math.sign(t);
        }
        if (rect.r2 > rect.r1 && rect.c2 > rect.c1) return NA;
        const list = [];
        for (let r = rect.r1; r <= rect.r2; r++) {
          for (let c = rect.c1; c <= rect.c2; c++) list.push(cellValue(c, r));
        }
        const at = lookup(value, list, type);
        return at < 0 ? NA : at + 1;
      }
      case 'CONCAT': {
        let out = '';
        for (const arg of args) {
          const vals = refValues(arg);
          if (vals) {
            for (const v of vals) {
              if (isErr(v)) return v;
              out += toText(v);
            }
          } else {
            const v = ev(arg);
            if (isErr(v)) return v;
            out += toText(v);
          }
        }
        return out;
      }
      case 'LEFT': case 'RIGHT': {
        if (args.length < 1 || args.length > 2) return VALUE;
        const t = toText(ev(args[0]));
        if (isErr(t)) return t;
        let n = 1;
        if (args.length === 2) {
          n = toInt(ev(args[1]));
          if (isErr(n)) return n;
        }
        if (n < 0) return VALUE;
        return name === 'LEFT' ? t.slice(0, n) : t.slice(Math.max(0, t.length - n));
      }
      case 'LEN': {
        if (args.length !== 1) return VALUE;
        const t = toText(ev(args[0]));
        return isErr(t) ? t : t.length;
      }
      case 'DATE': {
        if (args.length !== 3) return VALUE;
        const y = toInt(ev(args[0])); if (isErr(y)) return y;
        const m = toInt(ev(args[1])); if (isErr(m)) return m;
        const d = toInt(ev(args[2])); if (isErr(d)) return d;
        if (y < 1900 || y > 9999) return NUM;
        const totalMonths = y * 12 + (m - 1);
        const yy = Math.floor(totalMonths / 12);
        const mm = totalMonths - yy * 12 + 1;
        const serial = daysFromCivil(yy, mm, 1) + (d - 1) - EPOCH;
        return serial < SERIAL_MIN || serial > SERIAL_MAX ? NUM : serial;
      }
      case 'YEAR': case 'MONTH': case 'DAY': {
        if (args.length !== 1) return VALUE;
        const n = toNum(ev(args[0]));
        if (isErr(n)) return n;
        const serial = Math.floor(n);
        if (serial < SERIAL_MIN || serial > SERIAL_MAX) return NUM;
        const date = civilFromDays(EPOCH + serial);
        return name === 'YEAR' ? date.y : name === 'MONTH' ? date.m : date.d;
      }
      default:
        return NAME;
    }
  }

  return { cellValue };
}

// ---------- output ----------
function formatValue(v) {
  if (isErr(v)) return v.e;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === null) return '0';
  return String(v === 0 ? 0 : v);
}

const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(IN).sort()) {
  const text = readFileSync(join(IN, id, 'workbook.txt'), 'utf8');
  const wb = readWorkbook(text);
  const sheet = makeEvaluator(wb);
  const lines = [];
  for (const ref of wb.order) {
    const cell = wb.cells.get(cellKey(colOf(ref[0]), Number(ref.slice(1))));
    if (cell.formula) lines.push(`${ref}\t${formatValue(sheet.cellValue(cell.c, cell.r))}\n`);
  }
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'values.txt'), lines.join(''));
}
