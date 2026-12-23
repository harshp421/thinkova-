export const BACKEND_URL = "";

/** Browser requests use the same-origin API gateway. */
export function getApiUrl(path: string): string {
  return "/" + path.replace(/^\/+/, "");
}
