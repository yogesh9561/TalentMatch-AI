import { useCallback } from "react";
import { downloadFile } from "../api";
import { useToast } from "./Toast";

/** Authenticated file download that reports failures as a toast. */
export function useDownload() {
  const notify = useToast();
  return useCallback(
    (url: string, fallbackName: string) => {
      downloadFile(url, fallbackName).catch((e: Error) =>
        notify({ kind: "error", title: "Download failed", body: e.message }),
      );
    },
    [notify],
  );
}
