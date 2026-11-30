import {
  CaptureUpdateAction,
  getSceneVersion,
  restoreElements,
  zoomToFitBounds,
  reconcileElements,
} from "@excalidraw/excalidraw";
import { ErrorDialog } from "@excalidraw/excalidraw/components/ErrorDialog";
import { APP_NAME, cloneJSON, EVENT, toBrandedType } from "@excalidraw/common";
import {
  IDLE_THRESHOLD,
  ACTIVE_THRESHOLD,
  UserIdleState,
  assertNever,
  debounce,
  isDevEnv,
  isTestEnv,
  preventUnload,
  resolvablePromise,
  throttleRAF,
} from "@excalidraw/common";
import { decryptData } from "@excalidraw/excalidraw/data/encryption";
import { fileSave } from "@excalidraw/excalidraw/data/filesystem";
import { getVisibleSceneBounds } from "@excalidraw/element";
import { newElementWith } from "@excalidraw/element";
import { isImageElement, isInitializedImageElement } from "@excalidraw/element";
import { AbortError } from "@excalidraw/excalidraw/errors";
import { t } from "@excalidraw/excalidraw/i18n";
import { withBatchedUpdates } from "@excalidraw/excalidraw/reactUtils";

import throttle from "lodash.throttle";
import { PureComponent } from "react";

import { bumpElementVersions } from "@excalidraw/excalidraw/data/restore";

import type {
  ReconciledExcalidrawElement,
  RemoteExcalidrawElement,
} from "@excalidraw/excalidraw/data/reconcile";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type {
  ExcalidrawElement,
  FileId,
  InitializedExcalidrawImageElement,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
  SocketId,
  Collaborator,
  Gesture,
  UserToFollow,
} from "@excalidraw/excalidraw/types";
import type { Mutable, ValueOf } from "@excalidraw/common/utility-types";

import { appJotaiStore, atom } from "../app-jotai";
import {
  CURSOR_SYNC_TIMEOUT,
  FILE_UPLOAD_MAX_BYTES,
  FIREBASE_STORAGE_PREFIXES,
  INITIAL_SCENE_UPDATE_TIMEOUT,
  LOAD_IMAGES_TIMEOUT,
  WS_SUBTYPES,
  SYNC_FULL_SCENE_INTERVAL_MS,
  WS_EVENTS,
} from "../app_constants";
import {
  generateCollaborationLinkData,
  getCollaborationLink,
  getSyncableElements,
} from "../data";
import {
  encodeFilesForUpload,
  FileManager,
  updateStaleImageStatuses,
} from "../data/FileManager";
import { fileStatusStore } from "../data/fileStatusStore";
import { LocalData } from "../data/LocalData";
import { LocalCanvasStorage } from "../data/localCanvasStorage";
import {
  isSavedToFirebase,
  loadFilesFromFirebase,
  loadFromFirebase,
  saveFilesToFirebase,
  saveToFirebase,
} from "../data/firebase";
import {
  importUsernameFromLocalStorage,
  saveUsernameToLocalStorage,
} from "../data/localStorage";
import { getCollabWsServerUrl } from "../localConfig";

import { collabErrorIndicatorAtom } from "./CollabError";
import Portal from "./Portal";
import {
  listRoomRecovery,
  loadRoomRecovery,
  saveRoomRecovery,
} from "./roomRecovery";

import type {
  SocketUpdateDataSource,
  SyncableExcalidrawElement,
} from "../data";

export const collabAPIAtom = atom<CollabAPI | null>(null);
export const isCollaboratingAtom = atom(false);
export const isOfflineAtom = atom(
  typeof navigator !== "undefined" && !navigator.onLine,
);

const OFFLINE_STATUS_DEBOUNCE_TIMEOUT = 1000;

const isRoomImagePlaceholder = (element: ExcalidrawElement) =>
  !element.isDeleted && isImageElement(element) && !element.fileId;

const hasUnconfirmedRoomImages = (elements: readonly ExcalidrawElement[]) =>
  elements.some(
    (element) =>
      !element.isDeleted &&
      isImageElement(element) &&
      (!element.fileId || element.status !== "saved"),
  );

interface CollabState {
  errorMessage: string | null;
  /** errors related to saving */
  dialogNotifiedErrors: Record<string, boolean>;
  username: string;
  activeRoomLink: string | null;
}

export const activeRoomLinkAtom = atom<string | null>(null);
export const userToFollowAtom = atom<UserToFollow | null>(null);

type CollabInstance = InstanceType<typeof Collab>;

export interface CollabAPI {
  getRoomSaveStatus: CollabInstance["getRoomSaveStatus"];
  listRecoveryCopies: CollabInstance["listRecoveryCopies"];
  downloadRecoveryCopy: CollabInstance["downloadRecoveryCopy"];
  /** function so that we can access the latest value from stale callbacks */
  isCollaborating: () => boolean;
  onPointerUpdate: CollabInstance["onPointerUpdate"];
  startCollaboration: CollabInstance["startCollaboration"];
  stopCollaboration: CollabInstance["stopCollaboration"];
  syncElements: CollabInstance["syncElements"];
  fetchImageFilesFromFirebase: CollabInstance["fetchImageFilesFromFirebase"];
  setUsername: CollabInstance["setUsername"];
  getUsername: CollabInstance["getUsername"];
  getActiveRoomLink: CollabInstance["getActiveRoomLink"];
  setCollabError: CollabInstance["setErrorDialog"];
  setUserToFollow: CollabInstance["setUserToFollow"];
}

interface CollabProps {
  excalidrawAPI: ExcalidrawImperativeAPI;
}

class Collab extends PureComponent<CollabProps, CollabState> {
  portal: Portal;
  fileManager: FileManager;
  excalidrawAPI: CollabProps["excalidrawAPI"];
  activeIntervalId: number | null;
  idleTimeoutId: number | null;

  private socketInitializationTimer?: number;
  private createdRoom = false;
  private lastBroadcastedOrReceivedSceneVersion: number = -1;
  private collaborators = new Map<SocketId, Collaborator>();
  private receivedVersions = new Map<string, number>();
  private confirmedLocalVersions = new Map<string, number>();
  /** the socket ids of the users following the current user */
  private followedBy = new Set<SocketId>();

  constructor(props: CollabProps) {
    super(props);
    this.state = {
      errorMessage: null,
      dialogNotifiedErrors: {},
      username: importUsernameFromLocalStorage() || "",
      activeRoomLink: null,
    };
    this.portal = new Portal(this);
    this.excalidrawAPI = props.excalidrawAPI;
    this.fileManager = this.createFileManager();
    this.activeIntervalId = null;
    this.idleTimeoutId = null;
  }

  private createFileManager = () =>
    new FileManager({
      onFileStatusChange: fileStatusStore.updateStatuses.bind(fileStatusStore),
      getFiles: async (fileIds) => {
        const { roomId, roomKey } = this.portal;
        if (!roomId || !roomKey) {
          throw new AbortError();
        }

        return loadFilesFromFirebase(`files/rooms/${roomId}`, roomKey, fileIds);
      },
      saveFiles: async ({ addedFiles }) => {
        if (!addedFiles.size) {
          return { savedFiles: new Map(), erroredFiles: new Map() };
        }
        const { roomId, roomKey } = this.portal;
        if (!roomId || !roomKey) {
          throw new AbortError();
        }

        const { savedFiles, erroredFiles } = await saveFilesToFirebase({
          prefix: `${FIREBASE_STORAGE_PREFIXES.collabFiles}/${roomId}`,
          files: await encodeFilesForUpload({
            files: addedFiles,
            encryptionKey: roomKey,
            maxBytes: FILE_UPLOAD_MAX_BYTES,
          }),
        });

        return {
          savedFiles: savedFiles.reduce(
            (acc: Map<FileId, BinaryFileData>, id) => {
              const fileData = addedFiles.get(id);
              if (fileData) {
                acc.set(id, fileData);
              }
              return acc;
            },
            new Map(),
          ),
          erroredFiles: erroredFiles.reduce(
            (acc: Map<FileId, BinaryFileData>, id) => {
              const fileData = addedFiles.get(id);
              if (fileData) {
                acc.set(id, fileData);
              }
              return acc;
            },
            new Map(),
          ),
        };
      },
    });

  private onUmmount: (() => void) | null = null;

  componentDidMount() {
    window.addEventListener(EVENT.BEFORE_UNLOAD, this.beforeUnload);
    window.addEventListener("online", this.onOfflineStatusChange);
    window.addEventListener("offline", this.onOfflineStatusChange);
    window.addEventListener(EVENT.UNLOAD, this.onUnload);

    const unsubOnUserFollow = this.excalidrawAPI.onUserFollow((payload) => {
      this.setUserToFollow(
        payload.action === "FOLLOW" ? payload.userToFollow : null,
      );
    });
    const throttledRelayUserViewportBounds = throttleRAF(
      this.relayVisibleSceneBounds,
    );
    const unsubOnScrollChange = this.excalidrawAPI.onScrollChange(() =>
      throttledRelayUserViewportBounds(),
    );
    this.onUmmount = () => {
      unsubOnUserFollow();
      unsubOnScrollChange();
    };

    this.onOfflineStatusToggle();

    const collabAPI: CollabAPI = {
      getRoomSaveStatus: this.getRoomSaveStatus,
      listRecoveryCopies: this.listRecoveryCopies,
      downloadRecoveryCopy: this.downloadRecoveryCopy,
      isCollaborating: this.isCollaborating,
      onPointerUpdate: this.onPointerUpdate,
      startCollaboration: this.startCollaboration,
      syncElements: this.syncElements,
      fetchImageFilesFromFirebase: this.fetchImageFilesFromFirebase,
      stopCollaboration: this.stopCollaboration,
      setUsername: this.setUsername,
      getUsername: this.getUsername,
      getActiveRoomLink: this.getActiveRoomLink,
      setCollabError: this.setErrorDialog,
      setUserToFollow: this.setUserToFollow,
    };

    appJotaiStore.set(collabAPIAtom, collabAPI);

    if (isTestEnv() || isDevEnv()) {
      window.collab = window.collab || ({} as Window["collab"]);
      Object.defineProperties(window, {
        collab: {
          configurable: true,
          value: this,
        },
      });
    }
  }

  onOfflineStatusToggle = () => {
    appJotaiStore.set(isOfflineAtom, !window.navigator.onLine);
  };

  onOfflineStatusChange = debounce(
    this.onOfflineStatusToggle,
    OFFLINE_STATUS_DEBOUNCE_TIMEOUT,
  );

  componentWillUnmount() {
    window.removeEventListener("online", this.onOfflineStatusChange);
    window.removeEventListener("offline", this.onOfflineStatusChange);
    this.onOfflineStatusChange.cancel();
    window.removeEventListener(EVENT.BEFORE_UNLOAD, this.beforeUnload);
    window.removeEventListener(EVENT.UNLOAD, this.onUnload);
    window.removeEventListener(EVENT.POINTER_MOVE, this.onPointerMove);
    window.removeEventListener(
      EVENT.VISIBILITY_CHANGE,
      this.onVisibilityChange,
    );
    if (this.activeIntervalId) {
      window.clearInterval(this.activeIntervalId);
      this.activeIntervalId = null;
    }
    if (this.idleTimeoutId) {
      window.clearTimeout(this.idleTimeoutId);
      this.idleTimeoutId = null;
    }
    this.onUmmount?.();
  }

  isCollaborating = () => appJotaiStore.get(isCollaboratingAtom)!;

  private setIsCollaborating = (isCollaborating: boolean) => {
    appJotaiStore.set(isCollaboratingAtom, isCollaborating);
  };

  private onUnload = () => {
    this.destroySocketClient({ isUnload: true });
  };

  private hasRoomScene = () =>
    this.createdRoom || this.portal.socketInitialized;

  private beforeUnload = withBatchedUpdates((event: BeforeUnloadEvent) => {
    const elements = this.getSceneElementsIncludingDeleted();
    const syncableElements = getSyncableElements(elements);

    if (
      this.isCollaborating() &&
      this.hasRoomScene() &&
      (this.fileManager.shouldPreventUnload(syncableElements) ||
        hasUnconfirmedRoomImages(elements) ||
        !isSavedToFirebase(this.portal, syncableElements))
    ) {
      // this won't run in time if user decides to leave the site, but
      //  the purpose is to run in immediately after user decides to stay
      this.saveCollabRoomToFirebase(syncableElements);

      if (import.meta.env.VITE_APP_DISABLE_PREVENT_UNLOAD !== "true") {
        preventUnload(event);
      } else {
        console.warn(
          "preventing unload disabled (VITE_APP_DISABLE_PREVENT_UNLOAD)",
        );
      }
    }
  });

  saveCollabRoomToFirebase = async (
    syncableElements: readonly SyncableExcalidrawElement[],
  ) => {
    const socket = this.portal.socket;
    if (
      syncableElements.some(isRoomImagePlaceholder) ||
      this.getSceneElementsIncludingDeleted().some(isRoomImagePlaceholder)
    ) {
      return false;
    }
    syncableElements = cloneJSON(syncableElements);
    try {
      const storedElements = await saveToFirebase(
        this.portal,
        syncableElements,
        this.excalidrawAPI.getAppState(),
      );

      if (socket !== this.portal.socket) {
        return false;
      }
      this.resetErrorIndicator();

      const confirmed =
        storedElements ??
        (isSavedToFirebase(this.portal, syncableElements)
          ? syncableElements
          : []);
      const submitted = new Map(
        syncableElements.map((element) => [element.id, element]),
      );
      for (const item of confirmed) {
        const local = submitted.get(item.id);
        if (
          local &&
          local.version === item.version &&
          local.versionNonce === item.versionNonce
        ) {
          this.confirmedLocalVersions.set(item.id, item.versionNonce);
        }
      }
      if (this.isCollaborating() && storedElements) {
        if (!(await this.receiveRoomScene(storedElements))) {
          return false;
        }
      }
      return true;
    } catch (error: any) {
      if (socket !== this.portal.socket) {
        return false;
      }
      const errorMessage = /is longer than.*?bytes/.test(error.message)
        ? t("errors.collabSaveFailed_sizeExceeded")
        : t("errors.collabSaveFailed");

      if (
        !this.state.dialogNotifiedErrors[errorMessage] ||
        !this.isCollaborating()
      ) {
        this.setErrorDialog(errorMessage);
        this.setState({
          dialogNotifiedErrors: {
            ...this.state.dialogNotifiedErrors,
            [errorMessage]: true,
          },
        });
      }

      if (this.isCollaborating()) {
        this.setErrorIndicator(errorMessage);
      }

      console.error(error);
      return false;
    }
  };

  private flushRoomForExit = async () => {
    const socket = this.portal.socket;
    if (!(await this.portal.uploadFiles()) || this.portal.socket !== socket) {
      return false;
    }
    const elements = getSyncableElements(
      this.getSceneElementsIncludingDeleted(),
    );
    if (
      !(await this.saveCollabRoomToFirebase(elements)) ||
      this.portal.socket !== socket
    ) {
      return false;
    }
    const current = this.getSceneElementsIncludingDeleted();
    if (
      !isSavedToFirebase(this.portal, getSyncableElements(current)) ||
      hasUnconfirmedRoomImages(current)
    ) {
      this.setErrorIndicator(t("errors.collabSaveFailed"));
      return false;
    }
    return true;
  };

  stopCollaboration = async (confirmExit = true) => {
    if (
      confirmExit &&
      !window.confirm(`${t("roomDialog.button_stopSession")}?`)
    ) {
      return false;
    }
    const socket = this.portal.socket;
    if (!socket) {
      return true;
    }
    if (this.hasRoomScene() && !(await this.flushRoomForExit())) {
      if (
        this.portal.socket !== socket ||
        !confirmExit ||
        !window.confirm(
          "房间尚未保存。要把当前作品保存为本机恢复稿并退出吗？以后可从这个房间的实时协作窗口下载。",
        )
      ) {
        return false;
      }
      const { roomId, roomKey } = this.portal;
      if (!roomId || !roomKey) {
        return false;
      }
      const elements = this.getSceneElementsIncludingDeleted();
      const versions = elements.map(({ id, version, versionNonce }) => ({
        id,
        version,
        versionNonce,
      }));
      try {
        await saveRoomRecovery(
          roomId,
          roomKey,
          {
            elements,
            appState: this.excalidrawAPI.getAppState(),
            files: this.excalidrawAPI.getFiles(),
          },
          elements,
        );
      } catch (error) {
        this.setErrorDialog(
          error instanceof Error ? error.message : t("errors.collabSaveFailed"),
        );
        return false;
      }
      const current = this.getSceneElementsIncludingDeleted();
      if (
        this.portal.socket !== socket ||
        current.length !== versions.length ||
        current.some(
          (item, i) =>
            item.id !== versions[i].id ||
            item.version !== versions[i].version ||
            item.versionNonce !== versions[i].versionNonce,
        )
      ) {
        return false;
      }
      this.setErrorDialog(null);
    }
    if (socket !== this.portal.socket) {
      return false;
    }
    this.queueBroadcastAllElements.cancel();
    this.queueSaveToFirebase.cancel();
    this.loadImageFiles.cancel();
    this.resetErrorIndicator(true);

    if (this.portal.socket && this.fallbackInitializationHandler) {
      this.portal.socket.off(
        "connect_error",
        this.fallbackInitializationHandler,
      );
    }

    LocalData.fileStorage.reset();
    const oldURL = window.location.href;
    if (confirmExit) {
      window.history.pushState(
        {},
        APP_NAME,
        window.location.pathname + window.location.search,
      );
      // Start restoring the local binding before a non-collaborating render
      // can enqueue the last room scene as a local edit.
    }
    this.destroySocketClient();
    if (confirmExit) {
      window.dispatchEvent(
        new HashChangeEvent("hashchange", {
          oldURL,
          newURL: window.location.href,
        }),
      );
    }
    return true;
  };

  private destroySocketClient = (opts?: { isUnload: boolean }) => {
    this.createdRoom = false;
    this.lastBroadcastedOrReceivedSceneVersion = -1;
    this.receivedVersions.clear();
    this.confirmedLocalVersions.clear();
    clearTimeout(this.socketInitializationTimer);
    this.socketInitializationTimer = undefined;
    this.portal.close();
    this.fileManager.reset();
    this.fileManager = this.createFileManager();
    this.followedBy = new Set();
    if (!opts?.isUnload) {
      this.setIsCollaborating(false);
      this.setActiveRoomLink(null);
      appJotaiStore.set(userToFollowAtom, null);
      this.collaborators = new Map();
      this.excalidrawAPI.updateScene({
        collaborators: this.collaborators,
      });
      LocalData.resumeSave("collaboration");
    }
  };

  private fetchImageFilesFromFirebase = async (opts: {
    elements: readonly ExcalidrawElement[];
    /**
     * Indicates whether to fetch files that are errored or pending and older
     * than 10 seconds.
     *
     * Use this as a mechanism to fetch files which may be ok but for some
     * reason their status was not updated correctly.
     */
    forceFetchFiles?: boolean;
  }) => {
    const unfetchedImages = opts.elements
      .filter((element) => {
        return (
          isInitializedImageElement(element) &&
          !this.fileManager.isFileTracked(element.fileId) &&
          !element.isDeleted &&
          (opts.forceFetchFiles
            ? element.status !== "pending" ||
              Date.now() - element.updated > 10000
            : element.status === "saved")
        );
      })
      .map((element) => (element as InitializedExcalidrawImageElement).fileId);

    return await this.fileManager.getFiles(unfetchedImages);
  };

  private decryptPayload = async (
    iv: Uint8Array<ArrayBuffer>,
    encryptedData: ArrayBuffer,
    decryptionKey: string,
  ): Promise<ValueOf<SocketUpdateDataSource>> => {
    try {
      const decrypted = await decryptData(iv, encryptedData, decryptionKey);

      const decodedData = new TextDecoder("utf-8").decode(
        new Uint8Array(decrypted),
      );
      return JSON.parse(decodedData);
    } catch (error) {
      window.alert(t("alerts.decryptFailed"));
      console.error(error);
      return {
        type: WS_SUBTYPES.INVALID_RESPONSE,
      };
    }
  };

  private fallbackInitializationHandler: null | (() => any) = null;

  startCollaboration = async (
    existingRoomLinkData: null | { roomId: string; roomKey: string },
  ) => {
    if (!this.state.username) {
      import("@excalidraw/random-username").then(({ getRandomUsername }) => {
        const username = getRandomUsername();
        this.setUsername(username);
      });
    }

    if (this.portal.socket) {
      return null;
    }

    try {
      await LocalCanvasStorage.enterExternalScene();
    } catch (error) {
      this.setErrorDialog(
        error instanceof Error ? error.message : t("errors.collabSaveFailed"),
      );
      return null;
    }

    let roomId;
    let roomKey;

    if (existingRoomLinkData) {
      ({ roomId, roomKey } = existingRoomLinkData);
    } else {
      ({ roomId, roomKey } = await generateCollaborationLinkData());
      window.history.pushState(
        {},
        APP_NAME,
        getCollaborationLink({ roomId, roomKey }),
      );
    }

    // TODO: `ImportedDataState` type here seems abused
    const scenePromise = resolvablePromise<
      | (ImportedDataState & { elements: readonly OrderedExcalidrawElement[] })
      | null
    >();

    this.setIsCollaborating(true);
    LocalData.pauseSave("collaboration");

    const { default: socketIOClient } = await import(
      /* webpackChunkName: "socketIoClient" */ "socket.io-client"
    );

    const fallbackInitializationHandler = () => {
      if (socket !== this.portal.socket || this.portal.socketInitialized) {
        return;
      }
      this.initializeRoom({
        roomLinkData: existingRoomLinkData,
        fetchScene: true,
      }).then((scene) => {
        if (
          socket === this.portal.socket &&
          this.portal.socketInitialized &&
          (scene || !existingRoomLinkData)
        ) {
          scenePromise.resolve(scene);
        }
      });
    };
    this.fallbackInitializationHandler = fallbackInitializationHandler;

    try {
      this.portal.socket = this.portal.open(
        socketIOClient(getCollabWsServerUrl(), {
          transports: ["websocket", "polling"],
        }),
        roomId,
        roomKey,
      );

      this.portal.socket.once("connect_error", fallbackInitializationHandler);
    } catch (error: any) {
      console.error(error);
      this.destroySocketClient();
      LocalCanvasStorage.leaveExternalScene();
      this.setErrorDialog(error.message);
      return null;
    }
    const socket = this.portal.socket;

    this.createdRoom = !existingRoomLinkData;
    if (existingRoomLinkData) {
      // when joining existing room, don't merge it with current scene data
      this.excalidrawAPI.resetScene();
    } else {
      const elements = this.excalidrawAPI.getSceneElements().map((element) => {
        if (isImageElement(element) && element.status === "saved") {
          return newElementWith(element, { status: "pending" });
        }
        return element;
      });
      // remove deleted elements from elements array to ensure we don't
      // expose potentially sensitive user data in case user manually deletes
      // existing elements (or clears scene), which would otherwise be persisted
      // to database even if deleted before creating the room.
      this.excalidrawAPI.updateScene({
        elements,
        captureUpdate: CaptureUpdateAction.NEVER,
      });

      this.saveCollabRoomToFirebase(getSyncableElements(elements));
    }

    // fallback in case you're not alone in the room but still don't receive
    // initial SCENE_INIT message
    this.socketInitializationTimer = window.setTimeout(
      fallbackInitializationHandler,
      INITIAL_SCENE_UPDATE_TIMEOUT,
    );

    // All socket listeners are moving to Portal
    this.portal.socket.on(
      "client-broadcast",
      async (encryptedData: ArrayBuffer, iv: Uint8Array<ArrayBuffer>) => {
        if (socket !== this.portal.socket || !this.portal.roomKey) {
          return;
        }

        const decryptedData = await this.decryptPayload(
          iv,
          encryptedData,
          this.portal.roomKey,
        );
        if (socket !== this.portal.socket) {
          return;
        }

        switch (decryptedData.type) {
          case WS_SUBTYPES.INVALID_RESPONSE:
            return;
          case WS_SUBTYPES.INIT: {
            if (this.portal.socketInitialized) {
              // A reconnecting socket already owns a local scene. Its peers
              // still send INIT on rejoin, including offline edits/deletions.
              await this.receiveRoomScene(
                toBrandedType<readonly RemoteExcalidrawElement[]>(
                  decryptedData.payload.elements,
                ),
              );
              break;
            }
            if (
              existingRoomLinkData &&
              !decryptedData.payload.elements.length
            ) {
              // A peer may have joined but not yet applied its initial scene.
              fallbackInitializationHandler();
              return;
            }
            this.initializeRoom({ fetchScene: false });
            const remoteElements = toBrandedType<
              readonly RemoteExcalidrawElement[]
            >(decryptedData.payload.elements);
            const reconciledElements = await this.receiveRoomScene(
              remoteElements,
            );
            if (!reconciledElements) {
              return;
            }
            // noop if already resolved via init from firebase
            scenePromise.resolve({
              elements: reconciledElements,
              scrollToContent: true,
            });
            break;
          }
          case WS_SUBTYPES.UPDATE:
            await this.receiveRoomScene(
              toBrandedType<readonly RemoteExcalidrawElement[]>(
                decryptedData.payload.elements,
              ),
            );
            break;
          case WS_SUBTYPES.MOUSE_LOCATION: {
            const { pointer, button, username, selectedElementIds } =
              decryptedData.payload;

            const socketId: SocketUpdateDataSource["MOUSE_LOCATION"]["payload"]["socketId"] =
              decryptedData.payload.socketId ||
              // @ts-ignore legacy, see #2094 (#2097)
              decryptedData.payload.socketID;

            this.updateCollaborator(socketId, {
              pointer,
              button,
              selectedElementIds,
              username,
            });

            break;
          }

          case WS_SUBTYPES.USER_VISIBLE_SCENE_BOUNDS: {
            const { sceneBounds, socketId } = decryptedData.payload;

            const userToFollow = appJotaiStore.get(userToFollowAtom);

            // we're not following the user
            // (shouldn't happen, but could be late message or bug upstream)
            if (userToFollow?.socketId !== socketId) {
              console.warn(
                `receiving remote client's (from ${socketId}) viewport bounds even though we're not subscribed to it!`,
              );
              return;
            }

            // cross-follow case, ignore updates in this case
            if (this.followedBy.has(userToFollow.socketId)) {
              return;
            }

            const appState = this.excalidrawAPI.getAppState();

            this.excalidrawAPI.updateScene({
              appState: zoomToFitBounds({
                appState,
                bounds: sceneBounds,
                fit: "contain",
              }).appState,
            });

            break;
          }

          case WS_SUBTYPES.IDLE_STATUS: {
            const { userState, socketId, username } = decryptedData.payload;
            this.updateCollaborator(socketId, {
              userState,
              username,
            });
            break;
          }

          default: {
            assertNever(decryptedData, null);
          }
        }
      },
    );

    this.portal.socket.on("first-in-room", async () => {
      if (socket !== this.portal.socket || this.portal.socketInitialized) {
        return;
      }
      if (this.portal.socket) {
        this.portal.socket.off("first-in-room");
      }
      const sceneData = await this.initializeRoom({
        fetchScene: true,
        roomLinkData: existingRoomLinkData,
      });
      if (
        socket === this.portal.socket &&
        this.portal.socketInitialized &&
        (sceneData || !existingRoomLinkData)
      ) {
        scenePromise.resolve(sceneData);
      }
    });

    this.portal.socket.on(
      WS_EVENTS.USER_FOLLOW_ROOM_CHANGE,
      (followedBy: SocketId[]) => {
        this.followedBy = new Set(followedBy);

        this.relayVisibleSceneBounds({ force: true });
      },
    );

    this.initializeIdleDetector();

    this.setActiveRoomLink(window.location.href);

    return scenePromise;
  };

  private initializeRoom = async ({
    fetchScene,
    roomLinkData,
  }:
    | {
        fetchScene: true;
        roomLinkData: { roomId: string; roomKey: string } | null;
      }
    | { fetchScene: false; roomLinkData?: null }) => {
    clearTimeout(this.socketInitializationTimer!);
    if (this.portal.socket && this.fallbackInitializationHandler) {
      this.portal.socket.off(
        "connect_error",
        this.fallbackInitializationHandler,
      );
    }
    if (fetchScene && roomLinkData && this.portal.socket) {
      const socket = this.portal.socket;

      try {
        const elements = await loadFromFirebase(
          roomLinkData.roomId,
          roomLinkData.roomKey,
          socket,
        );
        if (socket !== this.portal.socket || this.portal.socketInitialized) {
          return null;
        }
        if (elements) {
          for (const element of elements) {
            this.receivedVersions.set(element.id, element.versionNonce);
          }
          const ready = await this.receiveRoomScene(
            toBrandedType<readonly RemoteExcalidrawElement[]>(elements),
          );
          if (!ready || socket !== this.portal.socket) {
            return null;
          }
          this.portal.socketInitialized = true;

          return {
            elements: ready,
            scrollToContent: true,
          };
        }
      } catch (error: any) {
        console.error(error);
      }
      if (
        socket === this.portal.socket &&
        !this.portal.socketInitialized &&
        this.fallbackInitializationHandler
      ) {
        this.setErrorIndicator(t("errors.collabSaveFailed"));
        this.socketInitializationTimer = window.setTimeout(
          this.fallbackInitializationHandler,
          INITIAL_SCENE_UPDATE_TIMEOUT,
        );
      }
    } else {
      this.portal.socketInitialized = true;
    }
    return null;
  };

  private receiveRoomScene = async (
    remoteElements: readonly RemoteExcalidrawElement[],
  ): Promise<ReconciledExcalidrawElement[] | null> => {
    const { roomId, roomKey, socket } = this.portal;
    const preserved = new Map<string, number>();
    while (socket === this.portal.socket) {
      const local = this.getSceneElementsIncludingDeleted();
      const previousById = new Map(
        local.map((element) => [element.id, element]),
      );
      const reconciled = this._reconcileElements(remoteElements);
      const winners = new Map(
        reconciled.map((element) => [element.id, element]),
      );
      const incoming = new Map(
        remoteElements.map((element) => [element.id, element]),
      );
      const losing = local.filter((element) => {
        const winner = winners.get(element.id);
        const other = incoming.get(element.id);
        return (
          winner &&
          other &&
          other.versionNonce !== element.versionNonce &&
          winner.versionNonce !== element.versionNonce &&
          this.receivedVersions.get(element.id) !== element.versionNonce &&
          preserved.get(element.id) !== element.versionNonce
        );
      });
      if (!losing.length || !roomId || !roomKey) {
        for (const element of reconciled) {
          const previous = previousById.get(element.id);
          if (
            incoming.has(element.id) &&
            previous?.versionNonce !== element.versionNonce
          ) {
            this.receivedVersions.set(element.id, element.versionNonce);
          }
        }
        this.setLastBroadcastedOrReceivedSceneVersion(
          getSceneVersion(reconciled),
        );
        this.handleRemoteSceneUpdate(reconciled);
        return reconciled;
      }
      try {
        const needsConflictNotice = losing.some(
          (element) =>
            this.confirmedLocalVersions.get(element.id) !==
              element.versionNonce ||
            incoming.get(element.id)!.version === element.version,
        );
        // The editor can mutate these objects while the copy is encrypted.
        for (const element of losing) {
          preserved.set(element.id, element.versionNonce);
        }
        await saveRoomRecovery(
          roomId,
          roomKey,
          {
            elements: local,
            appState: this.excalidrawAPI.getAppState(),
            files: this.excalidrawAPI.getFiles(),
          },
          losing,
        );
        if (socket === this.portal.socket && needsConflictNotice) {
          this.setErrorDialog(
            "房间有新的修改。你之前编辑的版本已保存在本机，可在实时协作窗口下载恢复稿。",
          );
        }
      } catch (error) {
        if (socket === this.portal.socket) {
          this.setErrorDialog(
            `恢复稿未能保存。请保留当前画布或导出文件后再重试。${
              error instanceof Error ? error.message : ""
            }`,
          );
        }
        return null;
      }
    }
    return null;
  };

  getRoomSaveStatus = (): "pending" | "synced" | "saved" => {
    const elements = this.getSceneElementsIncludingDeleted();
    if (!this.portal.isOpen() || !this.portal.socket?.connected) {
      return "pending";
    }
    return !hasUnconfirmedRoomImages(elements) &&
      isSavedToFirebase(this.portal, getSyncableElements(elements))
      ? "saved"
      : "synced";
  };

  listRecoveryCopies = () =>
    this.portal.roomId
      ? listRoomRecovery(this.portal.roomId)
      : Promise.resolve([]);

  downloadRecoveryCopy = async (id: string) => {
    const { roomId, roomKey } = this.portal;
    if (!roomId || !roomKey) {
      return;
    }
    const blob = loadRoomRecovery(roomId, roomKey, id).then(
      (data) =>
        new Blob([JSON.stringify(data)], {
          type: "application/vnd.excalidraw+json",
        }),
    );
    await fileSave(blob, {
      name: "协作恢复稿",
      extension: "excalidraw",
      description: "Excalidraw",
    });
  };

  private _reconcileElements = (
    remoteElements: readonly RemoteExcalidrawElement[],
  ): ReconciledExcalidrawElement[] => {
    const appState = this.excalidrawAPI.getAppState();

    const existingElements = this.getSceneElementsIncludingDeleted();

    // NOTE ideally we restore _after_ reconciliation but we can't do that
    // as we'd regenerate even elements such as appState.newElement which would
    // break the state
    remoteElements = restoreElements(remoteElements, existingElements);

    let reconciledElements = reconcileElements(
      existingElements,
      remoteElements,
      appState,
    );

    reconciledElements = bumpElementVersions(
      reconciledElements,
      existingElements,
    );

    // Avoid broadcasting to the rest of the collaborators the scene
    // we just received!
    // Note: this needs to be set before updating the scene as it
    // synchronously calls render.
    return reconciledElements;
  };

  private loadImageFiles = throttle(async () => {
    const socket = this.portal.socket;
    const { loadedFiles, erroredFiles } =
      await this.fetchImageFilesFromFirebase({
        elements: this.excalidrawAPI.getSceneElementsIncludingDeleted(),
      });

    if (socket !== this.portal.socket) {
      return;
    }
    this.excalidrawAPI.addFiles(loadedFiles);

    updateStaleImageStatuses({
      excalidrawAPI: this.excalidrawAPI,
      erroredFiles,
      elements: this.excalidrawAPI.getSceneElementsIncludingDeleted(),
    });
  }, LOAD_IMAGES_TIMEOUT);

  private handleRemoteSceneUpdate = (
    elements: ReconciledExcalidrawElement[],
  ) => {
    this.excalidrawAPI.updateScene({
      elements,
      captureUpdate: CaptureUpdateAction.NEVER,
    });

    this.loadImageFiles();
  };

  private onPointerMove = () => {
    if (this.idleTimeoutId) {
      window.clearTimeout(this.idleTimeoutId);
      this.idleTimeoutId = null;
    }

    this.idleTimeoutId = window.setTimeout(this.reportIdle, IDLE_THRESHOLD);

    if (!this.activeIntervalId) {
      this.activeIntervalId = window.setInterval(
        this.reportActive,
        ACTIVE_THRESHOLD,
      );
    }
  };

  private onVisibilityChange = () => {
    if (document.hidden) {
      if (this.idleTimeoutId) {
        window.clearTimeout(this.idleTimeoutId);
        this.idleTimeoutId = null;
      }
      if (this.activeIntervalId) {
        window.clearInterval(this.activeIntervalId);
        this.activeIntervalId = null;
      }
      this.onIdleStateChange(UserIdleState.AWAY);
    } else {
      this.idleTimeoutId = window.setTimeout(this.reportIdle, IDLE_THRESHOLD);
      this.activeIntervalId = window.setInterval(
        this.reportActive,
        ACTIVE_THRESHOLD,
      );
      this.onIdleStateChange(UserIdleState.ACTIVE);
    }
  };

  private reportIdle = () => {
    this.onIdleStateChange(UserIdleState.IDLE);
    if (this.activeIntervalId) {
      window.clearInterval(this.activeIntervalId);
      this.activeIntervalId = null;
    }
  };

  private reportActive = () => {
    this.onIdleStateChange(UserIdleState.ACTIVE);
  };

  private initializeIdleDetector = () => {
    document.addEventListener(EVENT.POINTER_MOVE, this.onPointerMove);
    document.addEventListener(EVENT.VISIBILITY_CHANGE, this.onVisibilityChange);
  };

  setCollaborators(sockets: SocketId[]) {
    const collaborators: InstanceType<typeof Collab>["collaborators"] =
      new Map();
    for (const socketId of sockets) {
      const isCurrentUser = socketId === this.portal.socket?.id;
      collaborators.set(
        socketId,
        Object.assign(
          // we never receive our own broadcasts, so we need to seed
          // our own collaborator entry with the local username
          isCurrentUser ? { username: this.state.username } : {},
          this.collaborators.get(socketId),
          { isCurrentUser },
        ),
      );
    }
    this.collaborators = collaborators;
    this.excalidrawAPI.updateScene({ collaborators });

    // unfollow if the followed user left the room
    const userToFollow = appJotaiStore.get(userToFollowAtom);
    if (userToFollow && !collaborators.has(userToFollow.socketId)) {
      this.setUserToFollow(null);
    }
  }

  updateCollaborator = (socketId: SocketId, updates: Partial<Collaborator>) => {
    const isCurrentUser = socketId === this.portal.socket?.id;
    const collaborators = new Map(this.collaborators);
    const user: Mutable<Collaborator> = Object.assign(
      // we never receive our own broadcasts, so we need to seed
      // our own collaborator entry with the local username
      isCurrentUser ? { username: this.state.username } : {},
      collaborators.get(socketId),
      updates,
      { isCurrentUser },
    );
    collaborators.set(socketId, user);
    this.collaborators = collaborators;

    this.excalidrawAPI.updateScene({
      collaborators,
    });
  };

  public setLastBroadcastedOrReceivedSceneVersion = (version: number) => {
    this.lastBroadcastedOrReceivedSceneVersion = version;
  };

  public getLastBroadcastedOrReceivedSceneVersion = () => {
    return this.lastBroadcastedOrReceivedSceneVersion;
  };

  public getSceneElementsIncludingDeleted = () => {
    return this.excalidrawAPI.getSceneElementsIncludingDeleted();
  };

  onPointerUpdate = throttle(
    (payload: {
      pointer: SocketUpdateDataSource["MOUSE_LOCATION"]["payload"]["pointer"];
      button: SocketUpdateDataSource["MOUSE_LOCATION"]["payload"]["button"];
      pointersMap: Gesture["pointers"];
    }) => {
      payload.pointersMap.size < 2 &&
        this.portal.socket &&
        this.portal.broadcastMouseLocation(payload);
    },
    CURSOR_SYNC_TIMEOUT,
  );

  relayVisibleSceneBounds = (props?: { force: boolean }) => {
    if (this.portal.socket && (this.followedBy.size > 0 || props?.force)) {
      this.portal.broadcastVisibleSceneBounds(
        {
          sceneBounds: getVisibleSceneBounds(this.excalidrawAPI.getAppState()),
        },
        `follow@${this.portal.socket.id}`,
      );
    }
  };

  onIdleStateChange = (userState: UserIdleState) => {
    this.portal.broadcastIdleChange(userState);
  };

  broadcastElements = (elements: readonly OrderedExcalidrawElement[]) => {
    if (
      getSceneVersion(elements) >
      this.getLastBroadcastedOrReceivedSceneVersion()
    ) {
      this.portal.broadcastScene(WS_SUBTYPES.UPDATE, elements, false);
      this.lastBroadcastedOrReceivedSceneVersion = getSceneVersion(elements);
      this.queueBroadcastAllElements();
    }
  };

  syncElements = (elements: readonly OrderedExcalidrawElement[]) => {
    if (!this.portal.isOpen()) {
      return;
    }
    this.broadcastElements(elements);
    this.queueSaveToFirebase();
  };

  queueBroadcastAllElements = throttle(() => {
    this.portal.broadcastScene(
      WS_SUBTYPES.UPDATE,
      this.excalidrawAPI.getSceneElementsIncludingDeleted(),
      true,
    );
    const currentVersion = this.getLastBroadcastedOrReceivedSceneVersion();
    const newVersion = Math.max(
      currentVersion,
      getSceneVersion(this.getSceneElementsIncludingDeleted()),
    );
    this.setLastBroadcastedOrReceivedSceneVersion(newVersion);
  }, SYNC_FULL_SCENE_INTERVAL_MS);

  queueSaveToFirebase = throttle(
    () => {
      if (this.portal.socketInitialized) {
        this.saveCollabRoomToFirebase(
          getSyncableElements(
            this.excalidrawAPI.getSceneElementsIncludingDeleted(),
          ),
        );
      }
    },
    SYNC_FULL_SCENE_INTERVAL_MS,
    { leading: false },
  );

  setUserToFollow = (userToFollow: UserToFollow | null) => {
    const prev = appJotaiStore.get(userToFollowAtom) ?? null;

    if (prev?.socketId !== userToFollow?.socketId && this.portal.socket) {
      // leave the previous user's follow room before joining the next one
      if (prev) {
        this.portal.broadcastUserFollowed({
          userToFollow: prev,
          action: "UNFOLLOW",
        });
      }
      if (userToFollow) {
        this.portal.broadcastUserFollowed({
          userToFollow,
          action: "FOLLOW",
        });
      }
    }

    appJotaiStore.set(userToFollowAtom, userToFollow);
  };

  setUsername = (username: string) => {
    this.setState({ username });
    saveUsernameToLocalStorage(username);

    // keep our own collaborator entry in sync
    const socketId = this.portal.socket?.id as SocketId | undefined;
    if (socketId && this.collaborators.has(socketId)) {
      this.updateCollaborator(socketId, { username });
    }
  };

  getUsername = () => this.state.username;

  setActiveRoomLink = (activeRoomLink: string | null) => {
    this.setState({ activeRoomLink });
    appJotaiStore.set(activeRoomLinkAtom, activeRoomLink);
  };

  getActiveRoomLink = () => this.state.activeRoomLink;

  setErrorIndicator = (errorMessage: string | null) => {
    appJotaiStore.set(collabErrorIndicatorAtom, {
      message: errorMessage,
      nonce: Date.now(),
    });
  };

  resetErrorIndicator = (resetDialogNotifiedErrors = false) => {
    appJotaiStore.set(collabErrorIndicatorAtom, { message: null, nonce: 0 });
    if (resetDialogNotifiedErrors) {
      this.setState({
        dialogNotifiedErrors: {},
      });
    }
  };

  setErrorDialog = (errorMessage: string | null) => {
    this.setState({
      errorMessage,
    });
  };

  render() {
    const { errorMessage } = this.state;

    return (
      <>
        {errorMessage != null && (
          <ErrorDialog onClose={() => this.setErrorDialog(null)}>
            {errorMessage}
          </ErrorDialog>
        )}
      </>
    );
  }
}

declare global {
  interface Window {
    collab: InstanceType<typeof Collab>;
  }
}

if (isTestEnv() || isDevEnv()) {
  window.collab = window.collab || ({} as Window["collab"]);
}

export default Collab;

export type TCollabClass = Collab;
