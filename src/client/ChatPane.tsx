import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  Check,
  ChevronDown,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import type { ChatProfile, Model, ThreadDetail } from "../shared/types.ts";
import { api, post, readStorage, writeStorage } from "./api.ts";
import { stateOf, titleOf } from "./events.ts";
import { ago, errorText, shortPath } from "./utils.ts";
import ModelFields from "./ModelFields.tsx";
import { RequestCard, Transcript } from "./Transcript.tsx";

const labels = {
  idle: "Ready",
  working: "Working",
  waiting: "Needs you",
  done: "Complete",
  failed: "Failed",
  external: "Stored",
};

export default function ChatPane({
  id,
  index,
  width,
  detail,
  models,
  home,
  focused,
  unread,
  onFocus,
  onClose,
  onResize,
  onRefresh,
  onProfile,
  onArchive,
}: {
  id: string;
  index: number;
  width: number;
  detail?: ThreadDetail;
  models: Model[];
  home?: string;
  focused: boolean;
  unread: number;
  onFocus: () => void;
  onClose: () => void;
  onResize: (width: number) => void;
  onRefresh: () => void;
  onProfile: (profile: ChatProfile) => void;
  onArchive: () => void;
}) {
  const [draft, setDraft] = useState(() => readStorage(`draft:${id}`, ""));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [, setClock] = useState(0);
  const state = stateOf(detail);
  const working = state === "working";
  const lastTurn = detail?.thread.turns.at(-1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const initialScroll = useRef(false);
  const [newEvents, setNewEvents] = useState(0);
  const prevItems = useRef("");
  useEffect(() => {
    writeStorage(`draft:${id}`, draft);
  }, [draft, id]);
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
        scroll.scrollTop = scroll.scrollHeight;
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
    if (!draft.trim() || sending || !detail || working) return;
    const text = draft;
    setSending(true);
    setError("");
    try {
      const { turn } = await post<{ turn: import("../shared/types.ts").Turn }>(
        `/threads/${id}/turns`,
        { text, ...detail.profile },
      );
      setDraft("");
      // Notifications may arrive before the HTTP response; refresh canonical history instead of overwriting them.
      if (turn) onRefresh();
      jumpLatest();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };
  const updateProfile = async (profile: ChatProfile) => {
    if (!detail) return;
    setSaving(true);
    setError("");
    try {
      const result = await api<{ profile: ChatProfile }>(`/threads/${id}/profile`, {
        method: "PATCH",
        body: JSON.stringify(profile),
      });
      onProfile(result.profile);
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
      className={`chat-pane ${focused ? "focused" : ""} state-${state}`}
      style={{ width }}
      onPointerDown={onFocus}
      onFocusCapture={onFocus}
      aria-label={detail ? titleOf(detail.thread) : "Loading chat"}
    >
      <header className="pane-header">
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
              <h2 title={detail ? titleOf(detail.thread) : "Loading conversation"}>
                {detail ? titleOf(detail.thread) : "Opening conversation…"}
              </h2>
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
        <div className="pane-context">
          <span title={detail?.thread.cwd}>
            <FolderOpen size={12} />
            {detail ? shortPath(detail.thread.cwd, home) : "Loading workspace"}
          </span>
          {detail?.thread.gitInfo?.branch && (
            <span className="branch-name" title={detail.thread.gitInfo.branch}>
              <GitBranch size={11} />
              {detail.thread.gitInfo.branch}
            </span>
          )}
        </div>
        <div className="pane-status-row">
          <span className={`status-pill ${state}`}>
            <span className="tiny-dot" />
            {labels[state]}
          </span>
          <span
            className="pane-age"
            title={detail?.mode === "external"
              ? "Saved history; activity from another client is refreshed periodically. Sending attempts to resume this thread safely."
              : "Live activity from this Codices session"}
          >
            {detail
              ? (
                <>
                  {detail.mode === "external" ? "History · " : "Local · "}
                  {ago(detail.thread.updatedAt)}
                </>
              )
              : ""}
          </span>
          {state === "waiting" && <span className="needs-label">Your move</span>}
        </div>
      </header>
      <div className="pane-transcript-wrap">
        <div
          className="pane-transcript"
          ref={scrollRef}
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
                      <div className="chat-empty-symbol">
                        <span className="brand-mark">
                          <span />
                          <span />
                          <span />
                        </span>
                      </div>
                      <span className="eyebrow">A CLEAN SLATE</span>
                      <h3>
                        Good work starts<br />with a conversation.
                      </h3>
                      <p>
                        Ask Codex to explore, build, or figure<br />something out in this workspace.
                      </p>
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
          />
        )}
        <div className={`composer-box ${working ? "working" : ""}`}>
          <textarea
            id={`composer-${id}`}
            data-testid={`composer-${id}`}
            aria-label={`Message ${detail ? titleOf(detail.thread) : "Codex"}`}
            placeholder={working ? "Draft your next message…" : "Ask Codex anything…"}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
          />
          <div className="composer-bottom">
            <span>{working ? "Keep thinking. Your draft is safe." : "⌘ ↵ to send"}</span>
            {working
              ? (
                <button
                  type="button"
                  className="stop-button"
                  aria-label="Stop Codex"
                  title="Interrupt current turn"
                  onClick={async () => {
                    try {
                      await post(`/threads/${id}/interrupt`, { turnId: lastTurn?.id });
                      onRefresh();
                    } catch (e) {
                      setError(errorText(e));
                    }
                  }}
                >
                  <Square size={11} fill="currentColor" /> Stop
                </button>
              )
              : (
                <button
                  type="button"
                  className="send-button"
                  data-testid={`send-${id}`}
                  title="Send message"
                  aria-label="Send message"
                  disabled={!draft.trim() || sending || !detail}
                  onClick={send}
                >
                  {sending ? <LoaderCircle size={15} className="spin" /> : <ArrowRight size={17} />}
                </button>
              )}
          </div>
        </div>
        <div className="pane-bottom-note">
          <ShieldCheck size={10} />
          <span>
            {detail?.mode === "external"
              ? "Resumes this chat when you send"
              : "Runs in your workspace"}
          </span>
          <span className="thread-id" title={id}>{id.slice(0, 7)}</span>
        </div>
      </div>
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
