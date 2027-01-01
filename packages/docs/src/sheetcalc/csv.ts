// Reads and writes delimited text.
import { DocError } from '../json.js';
import { typed } from '../sheet/format.js';
import { asText, isFormula, SHEET_LIMITS, trim, type Cell } from '../sheet/model.js';
import { addr } from '../sheet/refs.js';
import type { Grid } from '../sheet/values.js';

function guess(text: string): string {
  const head = text.slice(0, 5000).split(/\r?\n/u)[0]!.replace(/"[^"]*"/gu, '');
  let [best, n] = [',', 0];
  for (const d of ['\t', ',', ';', '|']) {
    const k = head.split(d).length - 1;
    if (k > n) [best, n] = [d, k];
  }
  return best;
}

/** Splits delimited text into fields. */
export function split(text: string, sep = guess(text)): string[][] {
  const s = text.replace(/^\uFEFF/u, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let quoted = false;
  let count = 0;
  const end = (): void => {
    row.push(f);
    f = '';
    if (++count > SHEET_LIMITS.cells) throw new DocError('invalid', `A workbook holds at most ${SHEET_LIMITS.cells} cells`);
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch !== '"') f += ch;
      else if (s[i + 1] === '"') {
        f += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && f === '') quoted = true;
    else if (ch === sep) end();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      end();
      rows.push(row);
      row = [];
    } else f += ch;
  }
  if (f !== '' || row.length) {
    end();
    rows.push(row);
  }
  return rows;
}

export interface CsvImport {
  rows: Cell[][];
  /** What was left out or changed. */
  notes: string[];
}

/** Cells from a CSV file. Formulas in it stay text. */
export function readCsv(text: string): CsvImport {
  let kept = 0;
  const rows = split(text).map((r) => {
    if (r.length > SHEET_LIMITS.width) throw new DocError('invalid', `A tab holds at most ${SHEET_LIMITS.width} columns`);
    return r.map((f) => {
      if (isFormula(f)) {
        kept++;
        return asText(f);
      }
      return f[0] === "'" ? asText(f) : typed(f);
    });
  });
  return { rows: trim(rows), notes: kept ? [`${kept} ${kept === 1 ? 'cell that looks' : 'cells that look'} like a formula came in as text`] : [] };
}

/** Joins fields into delimited text. */
export const join = (rows: string[][], sep = ','): string =>
  rows.map((r) => r.map((f) => (f.includes(sep) || /["\r\n]/u.test(f) ? `"${f.replace(/"/gu, '""')}"` : f)).join(sep)).join('\r\n');

/** A computed tab as CSV. Text that another spreadsheet would run is quoted. */
export function writeCsv(g: Grid): string {
  const w = g.values.reduce((n, r) => Math.max(n, r.length), 0);
  const rows = g.values.map((r, i) =>
    Array.from({ length: w }, (_, c) => {
      const v = r[c] ?? null;
      if (v === null) return g.errors?.[addr(i, c)] ?? '';
      if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
      if (typeof v === 'number') return String(v);
      return /^[=+\-@\t\r]/u.test(v) && !/^[-+]?\d[\d.]*$/u.test(v) ? `'${v}` : v;
    }),
  );
  return rows.length ? `${join(rows)}\r\n` : '';
}
