export const TOKEN_MANAGER_PATH = "/tokens";

const DEFAULT_INSTANTDB_APP_URL = TOKEN_MANAGER_PATH;

export const INSTANTDB_APP_URL =
  import.meta.env.VITE_INSTANTDB_APP_URL?.trim() || DEFAULT_INSTANTDB_APP_URL;

export const RMMBR_API_URL =
  import.meta.env.VITE_RMMBR_API_URL?.trim() || "https://rmmbr.net";
