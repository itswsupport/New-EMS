"use client";

import { useRouter } from "next/navigation";
import { DataGrid, type GridColDef, type GridRenderCellParams } from "@mui/x-data-grid";
import * as XLSX from "xlsx";
import type { DataCell, DataColumn, DataRow } from "@/lib/datatable";

// Kept in sync with PLANT_COOKIE in @/lib/plant (that file imports next/headers,
// so a client component can't import it).
const PLANT_COOKIE = "ems_plant";

/**
 * MUI X Data Grid, themed to the app (see MuiProvider). Pages keep passing the
 * same `{ columns, rows }` shape — each cell is `{ t: text, v: sortValue }`, so
 * the grid sorts/filters on `v` (numeric columns get numeric operators) and
 * renders the pre-formatted `t`. Toolbar gives quick search, per-column filters,
 * column show/hide and density. When `exportName` is set, an Export Excel button
 * writes the full table to `.xlsx` (SheetJS) — numeric columns export as numbers.
 */
export default function DataTable({
  columns,
  rows,
  initialPageSize = 25,
  filterable = true,
  initialSortKey,
  initialDir = "asc",
  exportName,
  rowPlantIds,
  rowHeight,
}: {
  columns: DataColumn[];
  rows: DataRow[];
  initialPageSize?: number;
  filterable?: boolean;
  initialSortKey?: string;
  initialDir?: "asc" | "desc";
  exportName?: string;
  /** Aligned to `rows`: when provided, clicking a row switches the active plant to
      that id and opens /data (a null entry makes that row non-clickable). */
  rowPlantIds?: (string | null)[];
  /** Override the (compact) row height — e.g. to give chip-styled cells room. */
  rowHeight?: number;
}) {
  const router = useRouter();
  const gridColumns: GridColDef[] = columns.map((c) => {
    const numeric = c.align === "right";
    return {
      field: c.key,
      headerName: c.label,
      flex: 1,
      minWidth: numeric ? 90 : 130,
      type: numeric ? "number" : "string",
      headerAlign: c.align ?? "left",
      align: c.align ?? "left",
      filterable,
      valueGetter: (value) => (value as DataCell | undefined)?.v ?? null,
      renderCell: (params: GridRenderCellParams) => {
        const cell = params.row[c.key] as DataCell | undefined;
        const text = cell?.t ?? "—";
        const cls = `${c.preserveCase ? "normal-case" : ""} ${cell?.cls ?? ""}`.trim();
        return cls ? <span className={cls}>{text}</span> : text;
      },
    };
  });

  const gridRows = rows.map((r, i) => ({ id: i, ...r }));

  const visible = Math.min(Math.max(rows.length, 1), initialPageSize);
  const height = Math.min(640, 150 + visible * (rowHeight ?? 36));

  const exportExcel = () => {
    const header = columns.map((c) => c.label);
    const body = rows.map((r) =>
      columns.map((c) => {
        const cell = r[c.key];
        if (!cell) return "";
        // Numeric columns export as real numbers; text/time as their display value.
        return c.align === "right" && typeof cell.v === "number" ? cell.v : cell.t;
      }),
    );
    const ws = XLSX.utils.aoa_to_sheet([header, ...body]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Data");
    XLSX.writeFile(wb, `${exportName ?? "export"}.xlsx`);
  };

  return (
    <div>
      {exportName && (
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={exportExcel}
            className="inline-flex items-center gap-1.5 bg-brand text-white px-3 py-1.5 rounded-sm text-[11px] hover:opacity-90"
          >
            ⤓ Export Excel
          </button>
        </div>
      )}
      <div style={{ width: "100%", height }}>
        <DataGrid
          rows={gridRows}
          columns={gridColumns}
          density="compact"
          rowHeight={rowHeight}
          showToolbar={filterable}
          disableColumnMenu={!filterable}
          disableRowSelectionOnClick
          onRowClick={
            rowPlantIds
              ? (params) => {
                  const pid = rowPlantIds[Number(params.id)];
                  if (!pid) return;
                  document.cookie = `${PLANT_COOKIE}=${encodeURIComponent(pid)};path=/;max-age=31536000`;
                  router.push("/data");
                }
              : undefined
          }
          pageSizeOptions={[10, 25, 50, 100]}
          initialState={{
            pagination: { paginationModel: { pageSize: initialPageSize, page: 0 } },
            ...(initialSortKey
              ? { sorting: { sortModel: [{ field: initialSortKey, sort: initialDir }] } }
              : {}),
          }}
          sx={{
            "& .MuiDataGrid-cell:focus, & .MuiDataGrid-cell:focus-within": { outline: "none" },
            "& .MuiDataGrid-columnHeader:focus, & .MuiDataGrid-columnHeader:focus-within": {
              outline: "none",
            },
            ...(rowPlantIds ? { "& .MuiDataGrid-row": { cursor: "pointer" } } : {}),
          }}
        />
      </div>
    </div>
  );
}
