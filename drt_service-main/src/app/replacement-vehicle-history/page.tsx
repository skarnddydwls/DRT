"use client";

import { useMemo, useRef, useState, useCallback, useEffect } from "react";
import Grid from "@/components/Grid";
import GridCsvButton from "@/components/GridCsvButton";
import { FilterForm } from "@/components/ui/FilterForm";
import { replacementVehicleColumnDefs } from "@/features/replacement-vehicle-history/columnDefs";
import {
  defaultReplacementFields,
  replacementVehicleFields,
} from "@/features/replacement-vehicle-history/fieldconfig";
import type {
  ReplacementVehicleFilters,
  ReplacementVehicleRow,
} from "@/types/replacement-vehicle-history";
import { getReplacementVehicleHistoryList } from "@/lib/api/replacementVehicle";

export default function ReplacementHistoryPage() {
  const gridRef = useRef(null);

  const [filters, setFilters] = useState<ReplacementVehicleFilters>(
    defaultReplacementFields
  );
  const [allRows, setAllRows] = useState<ReplacementVehicleRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error,setError]=useState("");
  const requestVersion=useRef(0);

  const columnDefs = useMemo(() => replacementVehicleColumnDefs, []);

  const fetchData = useCallback(async (searchFilters: ReplacementVehicleFilters) => {
      const version=++requestVersion.current;
      setLoading(true);
      setError("");
  
      try {
        const rows = await getReplacementVehicleHistoryList(searchFilters);
        if(version===requestVersion.current)setAllRows(rows);
      }
      catch (error) {
        if(version===requestVersion.current){setAllRows([]);setError(error instanceof Error?error.message:"대차 이력을 불러오지 못했습니다.");}
      }
      finally {
        if(version===requestVersion.current)setLoading(false);
      }
    }, []);

    useEffect(() => {
      fetchData(defaultReplacementFields);
    }, [fetchData]);

    const handleSearch = (newFilters: ReplacementVehicleFilters) => {
      setFilters(newFilters);
      void fetchData(newFilters);
    };

    const rowData = useMemo(() => {
      return allRows.filter((row) => {
        const matchDate = filters.replacementDate
          ? String(row.replace_dtm ?? "").startsWith(filters.replacementDate)
          : true;
        return matchDate;
      });
    }, [allRows, filters]);

  return (
    <section>
      {/* 페이지 제목 */}
      <div className="mb-6">
        <h1 className="text-[28px] font-bold tracking-tight">대차정보 이력</h1>
        <p className="mt-1 text-sm text-gray-500">대차정보 이력을 조회합니다.</p>
      </div>

      <div className="rounded-xl border bg-white p-6 shadow-sm">
        <GridCsvButton gridRef={gridRef} fileName="대차이력" disabled={loading || rowData.length === 0} />
        {error&&<p role="alert" className="my-3 text-sm text-red-600">{error}</p>}
        <FilterForm<ReplacementVehicleFilters>
          fields={replacementVehicleFields}
          defaultValues={defaultReplacementFields}
          values={filters}
          onSearch={handleSearch}
          className="mb-4"
        />

        <div className="relative" style={{ height: "calc(100vh - 400px)" }}>
          {loading && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center rounded-xl bg-white/75 backdrop-blur-[1px]">
              <div className="mb-3 h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
              <p className="text-sm font-semibold text-gray-700">데이터를 불러오는 중...</p>
            </div>
          )}
          <Grid
            rowData={rowData}
            columnDefs={columnDefs}
            gridRef={gridRef}
            gridOptions={{
              localeText:{noRowsToShow:"조회된 대차 이력이 없습니다."},
              onGridReady: (params) => {
                params.api?.sizeColumnsToFit();
              },
              onGridSizeChanged: (params) => {
                params.api?.sizeColumnsToFit();
              },
            }}
            height="100%"
            enableNumberColoring={true}
          />
        </div>
      </div>
    </section>
  );
}
