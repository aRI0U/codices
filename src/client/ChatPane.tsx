import { type DragEventHandler, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  Check,
  ChevronDown,
  GitBranch,
  LoaderCircle,
  Square,
  X,
} from "lucide-react";
import type { ChatProfile, Model, ThreadDetail } from "../shared/types.ts";
import { api, post, readStorage, writeStorage } from "./api.ts";
import { stateOf, titleOf } from "./events.ts";
import { ago, errorText } from "./utils.ts";
import ModelFields from "./ModelFields.tsx";
import { RequestCard, Transcript } from "./Transcript.tsx";
import UsageStrip from "./UsageStrip.tsx";
import type { DropEdge } from "./groups.ts";

const labels = {
  idle: "Ready",
  working: "Working",
  waiting: "Needs you",
  done: "Complete",
  failed: "Failed",
  external: "Stored",
};

export type InitialMessage = {
  text: string;
  result: Promise<string | null>;
};

export default function ChatPane({
  id,
  index,
  width,
  detail,
  initialMessage,
  onInitialMessageSettled,
  models,
  focused,
  unread,
  onFocus,
  onClose,
  onResize,
  onRefresh,
  onProfile,
  onArchive,
  reorder,
  approvalModesEnabled = false,
}: {
  id: string;
  index: number;
  width: number;
  detail?: ThreadDetail;
  initialMessage?: InitialMessage;
  onInitialMessageSettled: (id: string) => void;
  models: Model[];
  focused: boolean;
  unread: number;
  onFocus: () => void;
  onClose: () => void;
  onResize: (width: number) => void;
  onRefresh: () => void;
  onProfile: (profile: ChatProfile, permissionUpdate?: "applied" | "next-turn") => void;
  onArchive: () => void;
  approvalModesEnabled?: boolean;
  reorder: {
    dragging: boolean;
    dropEdge?: DropEdge;
    onDragStart: DragEventHandler<HTMLElement>;
    onDragOver: DragEventHandler<HTMLElement>;
    onDragLeave: DragEventHandler<HTMLElement>;
    onDrop: DragEventHandler<HTMLElement>;
    onDragEnd: () => void;
    moveLeft?: () => void;
    moveRight?: () => void;
  };
}) {
  const [draft, setDraft] = useState(() => readStorage(`draft:${id}`, initialMessage?.text ?? ""));
  const [sending, setSending] = useState(false);
  const sendPending = sending || !!initialMessage;
  const [error, setError] = useState("");
  const [permissionNotice, setPermissionNotice] = useState("");
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [, setClock] = useState(0);
  const state = stateOf(detail);
  const working = state === "working";
  const lastTurn = detail?.thread.turns.at(-1);
  const activeTurn = lastTurn?.status === "inProgress" ? lastTurn : undefined;
  const running = !!activeTurn || detail?.thread.status.type === "active";
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const initialScroll = useRef(false);
  const [newEvents, setNewEvents] = useState(0);
  const prevItems = useRef("");
  useEffect(() => {
    setPermissionNotice(
      detail?.permissionUpdate === "next-turn" ? "Approval mode applies to the next turn." : "",
    );
  }, [detail?.permissionUpdate]);
  useEffect(() => {
    writeStorage(`draft:${id}`, draft);
  }, [draft, id]);
  useEffect(() => {
    if (!initialMessage) return;
    let active = true;
    initialMessage.result.then((error) => {
      if (!active) return;
      if (error === null) setDraft((current) => current === initialMessage.text ? "" : current);
      else setError(error);
      onInitialMessageSettled(id);
    });
    return () => {
      active = false;
    };
  }, [id, initialMessage, onInitialMessageSettled]);
  useEffect(() => {
    const timer = setInterval(() => setClock((tick) => tick + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  const eventKey =
    detail?.thread.turns.map((t) =>
      `${t.id}:${t.status}:${
        t.items.map((i) => `${i.id}:${i.text?.length || 0}:${i.aggregatedOutput?.length || 0}`)
          .join(",")
      }`
    ).join("|") || "";
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || !detail) return;
    if (!initialScroll.current) {
      initialScroll.current = true;
      const position = readStorage<{ top: number; bottom: boolean } | null>(`scroll:${id}`, null);
      atBottom.current = !position || position.bottom;
      requestAnimationFrame(() => {
        scroll.scrollTop = atBottom.current ? scroll.scrollHeight : position?.top || 0;
      });
    } else if (atBottom.current) {
      requestAnimationFrame(() => {
        if (atBottom.current) scroll.scrollTop = scroll.scrollHeight;
      });
    } else if (prevItems.current !== eventKey) setNewEvents((n) => n + 1);
    prevItems.current = eventKey;
  }, [eventKey, detail, id]);
  const jumpLatest = () => {
    const scroll = scrollRef.current;
    if (scroll) scroll.scrollTo({ top: scroll.scrollHeight, behavior: "smooth" });
    atBottom.current = true;
    setNewEvents(0);
  };
  const send = async () => {
    if (!draft.trim() || sendPending || saving || !detail) return;
    if (running && !activeTurn) {
      setError("The active turn is still loading. Please try again in a moment.");
      onRefresh();
      return;
    }
    const text = draft;
    setSending(true);
    setError("");
    try {
      await post(
        `/threads/${id}/${running ? "steer" : "turns"}`,
        running ? { text, turnId: activeTurn!.id } : { text, ...detail.profile },
      );
      setDraft((current) => current === text ? "" : current);
      if (!running) setPermissionNotice("");
      // Notifications may arrive before the HTTP response; refresh canonical history instead of overwriting them.
      onRefresh();
      jumpLatest();
    } catch (e) {
      setError(errorText(e));
      onRefresh();
    } finally {
      setSending(false);
    }
  };
  const updateProfile = async (profile: ChatProfile) => {
    if (!detail) return;
    const previous = detail.profile;
    const patch: Partial<ChatProfile> = {};
    if (profile.model !== previous.model) patch.model = profile.model;
    if (profile.effort !== previous.effort) patch.effort = profile.effort;
    if (profile.approvalMode !== previous.approvalMode) patch.approvalMode = profile.approvalMode;
    setSaving(true);
    setError("");
    try {
      const result = await api<{
        profile: ChatProfile;
        permissionUpdate?: "applied" | "next-turn";
      }>(`/threads/${id}/profile`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      onProfile(result.profile, result.permissionUpdate);
      if (patch.approvalMode !== undefined) {
        setPermissionNotice(
          result.permissionUpdate === "next-turn" ? "Approval mode applies to the next turn." : "",
        );
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section
      id={`pane-${id}`}
      data-testid={`chat-pane-${id}`}
      className={`chat-pane ${focused ? "focused" : ""} state-${state} ${
        reorder.dragging ? "is-dragging" : ""
      } ${reorder.dropEdge ? `drop-${reorder.dropEdge}` : ""}`}
      style={{ width }}
      onPointerDown={onFocus}
      onFocusCapture={onFocus}
      aria-label={detail ? titleOf(detail.thread) : "Loading chat"}
    >
      <header
        className="pane-header"
        data-testid={`chat-drop-${id}`}
        onDragOver={reorder.onDragOver}
        onDragLeave={reorder.onDragLeave}
        onDrop={reorder.onDrop}
      >
        <div className="pane-title-row">
          <span className="pane-number">{String(index + 1).padStart(2, "0")}</span>
          {renaming
            ? (
              <form
                className="rename-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await post(`/threads/${id}/rename`, { name });
                    setRenaming(false);
                    onRefresh();
                  } catch (e) {
                    setError(errorText(e));
                  }
                }}
              >
                <input
                  aria-label="Chat title"
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setRenaming(false);
                  }}
                />
                <button type="submit" className="icon-button" aria-label="Save chat title">
                  <Check size={14} />
                </button>
              </form>
            )
            : (
              <h2
                className="reorder-handle"
                data-testid={`chat-drag-${id}`}
                title={`${
                  detail ? titleOf(detail.thread) : "Loading conversation"
                }\nDrag to reorder chats in this folder`}
                draggable={!!detail}
                onDragStart={reorder.onDragStart}
                onDragEnd={reorder.onDragEnd}
              >
                {detail ? titleOf(detail.thread) : "Opening conversation…"}
              </h2>
            )}
          <span
            className={`status-pill ${state}`}
            title={`${labels[state]}${
              detail
                ? ` · ${detail.mode === "external" ? "Saved history" : "Live"} · ${
                  ago(detail.thread.updatedAt)
                }`
                : ""
            }`}
          >
            <span className="tiny-dot" />
            {state === "working" || state === "waiting" || state === "failed"
              ? labels[state]
              : null}
          </span>
          {detail?.thread.gitInfo?.branch && (
            <span className="branch-name" title={`Branch: ${detail.thread.gitInfo.branch}`}>
              <GitBranch size={10} />
              {detail.thread.gitInfo.branch}
            </span>
          )}
          {unread > 0 && <span className="pane-unread">{unread}</span>}
          <div className="pane-menu">
            <button
              type="button"
              className="icon-button"
              aria-label="Chat options"
              title="Chat options"
              onClick={() => setMenu(!menu)}
            >
              <ChevronDown size={15} />
            </button>
            {menu && (
              <>
                <div className="menu-scrim" onClick={() => setMenu(false)} />
                <div className="dropdown-menu">
                  <button
                    type="button"
                    onClick={() => {
                      setMenu(false);
                      setRenaming(true);
                      setName(detail ? titleOf(detail.thread) : "");
                    }}
                  >
                    Rename chat
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenu(false);
                      onRefresh();
                    }}
                  >
                    Refresh conversation
                  </button>
                  <button
                    type="button"
                    disabled={!reorder.moveLeft}
                    onClick={() => {
                      setMenu(false);
                      reorder.moveLeft?.();
                    }}
                  >
                    Move chat left
                  </button>
                  <button
                    type="button"
                    disabled={!reorder.moveRight}
                    onClick={() => {
                      setMenu(false);
                      reorder.moveRight?.();
                    }}
                  >
                    Move chat right
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setMenu(false);
                      try {
                        await post(`/threads/${id}/archive`);
                        onArchive();
                      } catch (e) {
                        setError(errorText(e));
                      }
                    }}
                  >
                    Archive chat
                  </button>
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            className="icon-button close-pane"
            title="Close column"
            aria-label="Close column"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </header>
      <div className="pane-transcript-wrap">
        <div
          className="pane-transcript"
          ref={scrollRef}
          onLoadCapture={() => {
            if (atBottom.current) {
              requestAnimationFrame(() => {
                const scroll = scrollRef.current;
                if (scroll && atBottom.current) scroll.scrollTop = scroll.scrollHeight;
              });
            }
          }}
          onScroll={() => {
            const scroll = scrollRef.current;
            if (!scroll) return;
            atBottom.current = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
            if (atBottom.current) setNewEvents(0);
            writeStorage(`scroll:${id}`, { top: scroll.scrollTop, bottom: atBottom.current });
          }}
        >
          {!detail
            ? (
              <div className="pane-loading">
                <LoaderCircle size={21} className="spin" />
                <span>Opening your conversation…</span>
                <button type="button" className="text-button" onClick={onRefresh}>Retry</button>
              </div>
            )
            : (
              <>
                {detail.thread.turns.length
                  ? <Transcript thread={detail.thread} />
                  : (
                    <div className="new-thread-empty">
                      <h3>New chat</h3>
                      <p>Message Codex to get started.</p>
                      <div className="prompt-suggestions">
                        {["Explore this project", "Find something to improve"].map((suggestion) => (
                          <button
                            type="button"
                            key={suggestion}
                            onClick={() => {
                              setDraft(suggestion);
                              document.getElementById(`composer-${id}`)?.focus();
                            }}
                          >
                            {suggestion}
                            <ArrowRight size={12} />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                {working && (
                  <div className="working-indicator">
                    <span />
                    <span />
                    <span />
                    <span>Codex is working</span>
                  </div>
                )}
              </>
            )}
        </div>
        {newEvents > 0 && (
          <button type="button" className="new-events-button" onClick={jumpLatest}>
            <ArrowDown size={13} />New activity · Jump to latest
          </button>
        )}
      </div>
      {!!detail?.requests.length && (
        <div className="pending-requests">
          {detail.requests.map((request) => (
            <RequestCard key={request.id} request={request} onResolved={onRefresh} />
          ))}
        </div>
      )}
      <div className="pane-composer-area">
        {error && (
          <div className="inline-error" role="alert">
            {error}
            <button type="button" aria-label="Dismiss chat error" onClick={() => setError("")}>
              <X size={12} />
            </button>
          </div>
        )}
        {detail && (
          <ModelFields
            models={models}
            profile={detail.profile}
            onChange={updateProfile}
            id={id}
            disabled={saving}
            approvalModesEnabled={approvalModesEnabled}
          />
        )}
        {permissionNotice && (
          <div
            className="permission-notice"
            role="status"
            data-testid={`permission-notice-${id}`}
          >
            {permissionNotice}
          </div>
        )}
        <div className={`composer-box ${running ? "working" : ""}`}>
          <textarea
            id={`composer-${id}`}
            data-testid={`composer-${id}`}
            aria-label={`Message ${detail ? titleOf(detail.thread) : "Codex"}`}
            placeholder={running ? "Steer Codex…" : "Message Codex…"}
            value={draft}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Some input methods use keyCode 229 for the Enter that confirms composition.
              if (
                e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault();
                if (!e.repeat) send();
              }
            }}
            rows={2}
          />
          <div className="composer-bottom">
            <span className="send-shortcut" title="Enter to send · Shift+Enter for a new line">
              ↵ Send · ⇧↵ New line
            </span>
            {running && detail?.mode === "managed" && (
              <button
                type="button"
                className="stop-button"
                aria-label="Stop Codex"
                title="Interrupt current turn"
                onClick={async () => {
                  try {
                    await post(`/threads/${id}/interrupt`, {
                      turnId: activeTurn?.id ?? lastTurn?.id,
                    });
                    onRefresh();
                  } catch (e) {
                    setError(errorText(e));
                  }
                }}
              >
                <Square size={11} fill="currentColor" /> Stop
              </button>
            )}
            <button
              type="button"
              className="send-button"
              data-testid={`send-${id}`}
              title={running ? "Steer Codex" : "Send message"}
              aria-label={running ? "Steer Codex" : "Send message"}
              disabled={!draft.trim() || sendPending || saving || !detail}
              onClick={send}
            >
              {sendPending ? <LoaderCircle size={15} className="spin" /> : <ArrowRight size={17} />}
            </button>
          </div>
        </div>
      </div>
      {detail && <UsageStrip id={id} external={detail.mode === "external"} />}
      <div
        className="pane-resize-handle"
        role="separator"
        aria-label="Resize chat column"
        aria-orientation="vertical"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") onResize(Math.max(340, width - 30));
          if (e.key === "ArrowRight") onResize(Math.min(900, width + 30));
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          const start = e.clientX;
          const move = (ev: PointerEvent) =>
            onResize(Math.max(340, Math.min(900, width + ev.clientX - start)));
          const up = () => {
            document.removeEventListener("pointermove", move);
            document.removeEventListener("pointerup", up);
            document.body.classList.remove("is-resizing");
          };
          document.body.classList.add("is-resizing");
          document.addEventListener("pointermove", move);
          document.addEventListener("pointerup", up);
        }}
      >
        <span />
      </div>
    </section>
  );
}
