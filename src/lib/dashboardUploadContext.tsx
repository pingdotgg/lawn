import { createContext, useContext } from "react";
import type { Id } from "@convex/_generated/dataModel";

export type DashboardUploadContextValue = {
  requestUpload: (files: File[]) => void;
  requestVersionUpload: (
    sourceVideoId: Id<"videos">,
    versionStackId: Id<"videos">,
    projectId: Id<"projects">,
    file: File,
  ) => void;
};

export const DashboardUploadContext = createContext<DashboardUploadContextValue | null>(null);

export function useDashboardUploadContext() {
  const value = useContext(DashboardUploadContext);
  if (!value) {
    throw new Error(
      "useDashboardUploadContext must be used within DashboardUploadContext.Provider",
    );
  }
  return value;
}
