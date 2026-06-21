import * as pdfjsLib from "pdfjs-dist";

import { getAccessToken } from "../../api/auth";
import { buildContentAssetUrl } from "../../utils/mediaUrl";

let workerConfigured = false;

const configurePdfWorker = () => {
  if (workerConfigured) return;
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.mjs",
    import.meta.url,
  ).toString();
  workerConfigured = true;
};

export const loadPdfDocument = async (sourceId: string, assetPath: string) => {
  configurePdfWorker();
  const url = buildContentAssetUrl(sourceId, assetPath);
  const token = await getAccessToken().catch(() => "");
  const httpHeaders = token ? { Authorization: `Bearer ${token}` } : {};
  return pdfjsLib.getDocument({ url, httpHeaders }).promise;
};
