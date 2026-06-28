type LocalRuntimeConfig = NonNullable<Window["EXCALIDRAW_LOCAL_CONFIG"]>;

const runtimeConfig = (): LocalRuntimeConfig =>
  window.EXCALIDRAW_LOCAL_CONFIG ?? {};

const trimConfigValue = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

export const getLocalStorageBackendBaseUrl = () =>
  trimConfigValue(runtimeConfig().localStorageBackendUrl) ||
  trimConfigValue(import.meta.env.VITE_APP_LOCAL_STORAGE_BACKEND_URL);

export const getCollabWsServerUrl = () =>
  trimConfigValue(runtimeConfig().wsServerUrl) ||
  trimConfigValue(import.meta.env.VITE_APP_WS_SERVER_URL);
