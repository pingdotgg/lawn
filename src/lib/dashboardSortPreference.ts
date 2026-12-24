import type { DashboardSort } from "./dashboardSort";

export const DASHBOARD_SORT_STORAGE_KEY = "lawn:dashboard-sort";

type SortStorage = Pick<Storage, "getItem" | "setItem">;

function parseDashboardSort(value: unknown): DashboardSort | undefined {
  return value === "alphabetical" || value === "last-uploaded" ? value : undefined;
}

export function readDashboardSortPreference(storage?: SortStorage): DashboardSort {
  try {
    const store = storage ?? window.localStorage;
    return parseDashboardSort(store.getItem(DASHBOARD_SORT_STORAGE_KEY)) ?? "last-uploaded";
  } catch {
    return "last-uploaded";
  }
}

export function writeDashboardSortPreference(sort: DashboardSort, storage?: SortStorage) {
  try {
    (storage ?? window.localStorage).setItem(DASHBOARD_SORT_STORAGE_KEY, sort);
  } catch {
    // Storage can be unavailable (private mode, quota); sorting still works in-memory.
  }
}
