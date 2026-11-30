import React, { useEffect, useRef, useState } from "react";
import {
  checkIcon,
  DotsHorizontalIcon,
  file as fileIcon,
  pencilIcon,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";

import type {
  LocalCanvasId,
  LocalCanvasMetadata,
} from "../data/localCanvasStorage";

type Props = {
  canvases: LocalCanvasMetadata[];
  activeId: LocalCanvasId | null;
  disabled: boolean;
  showDeleted: boolean;
  onOpen: (id: LocalCanvasId) => void;
  onRename: (canvas: LocalCanvasMetadata) => void;
  onDelete: (canvas: LocalCanvasMetadata) => void;
  onRestore: (canvas: LocalCanvasMetadata) => void;
  onExportDamaged: (canvas: LocalCanvasMetadata) => void;
  onToggleDeleted: () => void;
  isMobile: boolean;
};

const updated = new Intl.DateTimeFormat("zh-CN", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export const LocalCanvasLibrary = ({
  canvases,
  activeId,
  disabled,
  showDeleted,
  onOpen,
  onRename,
  onDelete,
  onRestore,
  onExportDamaged,
  onToggleDeleted,
  isMobile,
}: Props) => {
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<LocalCanvasId | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const revealed = useRef<LocalCanvasId | null>(null);
  const query = search.trim().toLowerCase();
  const visible = canvases.filter((canvas) =>
    canvas.name.toLowerCase().includes(query),
  );

  useEffect(() => {
    if (showDeleted || query || !activeId || activeId === revealed.current) {
      return;
    }
    const selected = list.current?.querySelector<HTMLButtonElement>(
      '[aria-current="true"]',
    );
    if (selected) {
      selected.scrollIntoView?.({ block: "nearest" });
      revealed.current = activeId;
    }
  }, [activeId, canvases, query, showDeleted]);

  const focusRow = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>(
      ".local-canvases__open",
    );
    buttons?.[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  };

  const toggleDeleted = () => {
    setSearch("");
    setMenu(null);
    revealed.current = null;
    onToggleDeleted();
  };

  return (
    <>
      <div className="local-canvases__filters">
        <input
          type="search"
          aria-label="搜索画布"
          placeholder="搜索画布"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setMenu(null);
          }}
          onKeyDown={(event) => event.stopPropagation()}
        />
        <button
          type="button"
          aria-pressed={showDeleted}
          onClick={toggleDeleted}
        >
          {showDeleted ? "返回画布" : "最近删除"}
        </button>
      </div>
      <div
        className="local-canvases__list"
        ref={list}
        aria-label={showDeleted ? "最近删除" : "本地画布"}
      >
        {visible.map((canvas, index) => (
          <div
            key={canvas.id}
            className={`local-canvases__item${
              isMobile || showDeleted ? " local-canvases__item--compact" : ""
            }`}
            data-active={!showDeleted && canvas.id === activeId}
          >
            {showDeleted ? (
              <>
                <span
                  className="local-canvases__deleted-name"
                  title={canvas.name}
                >
                  {canvas.name}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`恢复 ${canvas.name}`}
                  onClick={() => onRestore(canvas)}
                >
                  恢复
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  title={canvas.name}
                  className="local-canvases__open"
                  disabled={disabled}
                  aria-current={canvas.id === activeId ? true : undefined}
                  onKeyDown={(event) => focusRow(event, index)}
                  onClick={() => onOpen(canvas.id)}
                >
                  {canvas.id === activeId ? checkIcon : fileIcon}
                  <span className="local-canvases__name">{canvas.name}</span>
                  <span className="local-canvases__time">
                    {updated.format(canvas.updated)}
                  </span>
                </button>
                {isMobile && (
                  <button
                    type="button"
                    className="local-canvases__icon-button"
                    aria-label={`${canvas.name}的更多操作`}
                    aria-expanded={menu === canvas.id}
                    onClick={() =>
                      setMenu(menu === canvas.id ? null : canvas.id)
                    }
                    disabled={disabled}
                  >
                    {DotsHorizontalIcon}
                  </button>
                )}
                {(!isMobile || menu === canvas.id) && (
                  <div
                    className={
                      isMobile
                        ? "local-canvases__mobile-menu"
                        : "local-canvases__row-actions"
                    }
                    onKeyDown={(event) => {
                      if (isMobile && event.key === "Escape") {
                        event.stopPropagation();
                        event.currentTarget.parentElement
                          ?.querySelector<HTMLButtonElement>("[aria-expanded]")
                          ?.focus();
                        setMenu(null);
                      }
                    }}
                  >
                    <button
                      type="button"
                      title="重命名"
                      className="local-canvases__icon-button"
                      disabled={disabled}
                      onClick={() => onRename(canvas)}
                    >
                      {isMobile ? "重命名" : pencilIcon}
                    </button>
                    <button
                      type="button"
                      title="删除"
                      className="local-canvases__icon-button"
                      disabled={disabled}
                      onClick={() => onDelete(canvas)}
                    >
                      {isMobile ? "删除" : TrashIcon}
                    </button>
                  </div>
                )}
              </>
            )}
            {canvas.migrationIssue && (
              <div className="local-canvases__migration">
                <span>{canvas.migrationIssue}</span>
                {!showDeleted && (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`导出${canvas.name}的可读内容`}
                    onClick={() => onExportDamaged(canvas)}
                  >
                    导出可读内容
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
        {!visible.length && (
          <div className="local-canvases__empty">
            {query
              ? "没有匹配的画布。"
              : showDeleted
              ? "最近删除为空。"
              : "暂无本地画布。"}
          </div>
        )}
      </div>
    </>
  );
};
