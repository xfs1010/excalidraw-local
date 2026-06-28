import "@excalidraw/excalidraw/global";
import "@excalidraw/excalidraw/css";

declare global {
  interface Window {
    __EXCALIDRAW_SHA__: string | undefined;
    EXCALIDRAW_LOCAL_CONFIG:
      | {
          localStorageBackendUrl?: string;
          wsServerUrl?: string;
        }
      | undefined;
  }
}
