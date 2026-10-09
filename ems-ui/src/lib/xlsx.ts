import ExcelJS from "exceljs";
import { columnHeader as headText, rawNumber, type RawColumn, type RawRow } from "@/lib/queries";

const IST = "Asia/Kolkata";

/** "YYYY-MM-DD HH:MM:SS" in IST (sv-SE renders exactly that shape). */
function istStamp(v: unknown): string {
  return new Date(v as string).toLocaleString("sv-SE", { timeZone: IST });
}

/** Excel number format for a given decimal count, with a thousands separator. */
function numFmt(dec: number): string {
  return dec <= 0 ? "#,##0" : `#,##0.${"0".repeat(dec)}`;
}

// Palette (ARGB, alpha first). Brand is the app's --brand (#3482ae).
const BRAND = "FF3482AE";
const WHITE = "FFFFFFFF";
const INK = "FF1A202C";
const MUTED = "FF6B7280";
const ZEBRA = "FFF4F8FB";
const GRID = "FFE2E8F0";

const THIN = { style: "thin" as const, color: { argb: GRID } };
const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN };

export interface StyledXlsxOpts {
  columns: readonly RawColumn[];
  rows: RawRow[];
  sheetName: string;
  /** Big title banner (row 1). */
  title: string;
  /** Context line under the title (row 2) — window, meters, etc. */
  subtitle?: string;
  /** When the query hit its row cap, note it at the foot. */
  capped?: boolean;
  cap?: number;
  /** Wording for that note, when "truncated at N rows" is not what happened. */
  capNote?: string;
  /** Rows to set in grey italics — figures the reader should not take at face
      value, the way the on-screen table greys them. */
  mutedRow?: (row: RawRow) => boolean;
}

/**
 * Build a presentation-grade .xlsx from a column spec + rows: a title/subtitle
 * banner, a bold brand-coloured header, frozen header + first column, column
 * auto-filters, zebra striping, thin gridlines, right-aligned numbers with clean
 * number formats, and auto-sized columns. Shared by every spreadsheet export so
 * they all look the same.
 */
export async function buildStyledXlsx(opts: StyledXlsxOpts): Promise<Buffer> {
  const { columns, rows, sheetName, title, subtitle, capped, cap, capNote, mutedRow } = opts;
  const ncol = columns.length;

  const wb = new ExcelJS.Workbook();
  wb.creator = "Rucha EMS";
  wb.created = new Date();

  const HEADER_ROW = 3; // row 1 title, row 2 subtitle, row 3 column header
  const ws = wb.addWorksheet(sheetName, {
    views: [{ state: "frozen", xSplit: 1, ySplit: HEADER_ROW }],
  });

  // --- Title + subtitle banner ------------------------------------------------
  ws.mergeCells(1, 1, 1, ncol);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { bold: true, size: 14, color: { argb: INK } };
  titleCell.alignment = { vertical: "middle" };
  ws.getRow(1).height = 22;

  ws.mergeCells(2, 1, 2, ncol);
  const subCell = ws.getCell(2, 1);
  subCell.value = subtitle ?? "";
  subCell.font = { italic: true, size: 10, color: { argb: MUTED } };
  subCell.alignment = { vertical: "middle" };
  ws.getRow(2).height = 16;

  // --- Column header ----------------------------------------------------------
  const header = ws.getRow(HEADER_ROW);
  header.height = 20;
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = headText(c);
    cell.font = { bold: true, size: 11, color: { argb: WHITE } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND } };
    cell.alignment = {
      vertical: "middle",
      horizontal: c.kind === "num" ? "right" : "left",
    };
    cell.border = BORDER;
  });

  // --- Data rows --------------------------------------------------------------
  rows.forEach((row, r) => {
    const xlRow = ws.getRow(HEADER_ROW + 1 + r);
    const zebra = r % 2 === 1;
    const muted = mutedRow?.(row) ?? false;
    columns.forEach((c, i) => {
      const cell = xlRow.getCell(i + 1);
      const v = row[c.col];
      if (c.kind === "time") {
        cell.value = istStamp(v);
        cell.alignment = { horizontal: "left" };
      } else if (c.kind === "text") {
        cell.value = v == null ? "" : String(v);
        cell.alignment = { horizontal: "left" };
      } else {
        const n = rawNumber(c, v);
        cell.value = n; // real number — keep full precision, format for display
        cell.numFmt = numFmt(c.decimals ?? 1);
        cell.alignment = { horizontal: "right" };
      }
      cell.font = muted
        ? { size: 10, italic: true, color: { argb: MUTED } }
        : { size: 10, color: { argb: INK } };
      cell.border = BORDER;
      if (zebra) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ZEBRA } };
      }
    });
  });

  // --- Auto-filter over the header + data ------------------------------------
  const lastDataRow = HEADER_ROW + rows.length;
  ws.autoFilter = {
    from: { row: HEADER_ROW, column: 1 },
    to: { row: Math.max(lastDataRow, HEADER_ROW), column: ncol },
  };

  // --- Column widths from header + a sample of the data ----------------------
  const sample = rows.slice(0, 200);
  columns.forEach((c, i) => {
    let w = headText(c).length;
    for (const row of sample) {
      const v = row[c.col];
      let len: number;
      if (c.kind === "time") len = 19;
      else if (c.kind === "text") len = v == null ? 1 : String(v).length;
      else {
        const n = rawNumber(c, v);
        len = n == null ? 1 : n.toFixed(c.decimals ?? 1).length + 1;
      }
      if (len > w) w = len;
    }
    // Floor of 10 (not 9): ExcelJS silently drops a width of 9 — it collides with
    // Excel's ~8.43 default column width — leaving the column un-sized.
    ws.getColumn(i + 1).width = Math.min(Math.max(w + 2, 10), 34);
  });

  // --- Cap note at the foot ---------------------------------------------------
  if (capped) {
    const note = ws.getCell(lastDataRow + 2, 1);
    note.value =
      capNote ?? `Truncated at ${cap?.toLocaleString() ?? ""} rows — narrow the range for the full set.`;
    note.font = { italic: true, size: 10, color: { argb: MUTED } };
  }

  const buf = await wb.xlsx.writeBuffer();
  return buf as Buffer;
}
