import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  Command,
  Folder,
  FolderOpen,
  LayoutPanelLeft,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { Bootstrap, ServerEvent, ThreadDetail, ThreadSummary } from "../shared/types.ts";
import { api, post, readStorage, writeStorage } from "./api.ts";
import { applyNotification, folderName, stateOf, titleOf } from "./events.ts";
import { ago, errorText } from "./utils.ts";
import ChatPane from "./ChatPane.tsx";
import Launcher from "./Launcher.tsx";

type Panel = { id: string; width: number };

export default function App() {
  const hasSavedLayout = useRef(readStorage<Panel[] | null>("panels", null) !== null);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [details, setDetails] = useState<Record<string, ThreadDetail>>({});
  const [panels, setPanels] = useState<Panel[]>(() =>
    readStorage<Panel[]>("panels", []).filter((p) => p?.id).map((p) => ({
      id: p.id,
      width: Math.max(340, Math.min(900, p.width || 420)),
    }))
  );
  const [focused, setFocused] = useState("");
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [error, setError] = useState("");
  const [launcher, setLauncher] = useState(false);
  const [sidebar, setSidebar] = useState(() => globalThis.innerWidth >= 760);
  const [streamConnected, setStreamConnected] = useState(false);
  const [attentionFirst, setAttentionFirst] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [notify, setNotify] = useState(false);
  const detailsRef = useRef(details);
  detailsRef.current = details;
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const focusRef = useRef(focused);
  focusRef.current = focused;
  const revisions = useRef<Record<string, number>>({});
  const initialized = useRef(false);
  const listRequest = useRef(0);
  const openPanel = useCallback((id: string) => {
    setPanels((old) => old.some((p) => p.id === id) ? old : [...old, { id, width: 420 }]);
    setFocused(id);
    setUnread((old) => ({ ...old, [id]: 0 }));
    if (globalThis.innerWidth < 760) setSidebar(false);
    setTimeout(
      () =>
        document.getElementById(`pane-${id}`)?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
          inline: "nearest",
        }),
      60,
    );
  }, []);
  const refreshThread = useCallback(async (id: string) => {
    const revision = revisions.current[id] || 0;
    try {
      const detail = await api<ThreadDetail>(`/threads/${encodeURIComponent(id)}`);
      if ((revisions.current[id] || 0) === revision) {
        setDetails((old) => ({ ...old, [id]: detail }));
      }
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  const refreshList = useCallback(async (next?: string) => {
    const request = ++listRequest.current;
    setLoading(true);
    setListError("");
    try {
      const query = new URLSearchParams({ archived: String(archived), search });
      if (next) query.set("cursor", next);
      const result = await api<{ data: ThreadSummary[]; nextCursor: string | null }>(
        `/threads?${query}`,
      );
      if (request !== listRequest.current) return;
      setThreads((old) =>
        next ? [...old, ...result.data.filter((t) => !old.some((o) => o.id === t.id))] : result.data
      );
      setCursor(result.nextCursor);
      if (!initialized.current && result.data.length && !archived && !search) {
        initialized.current = true;
        if (!hasSavedLayout.current) {
          setPanels(result.data.slice(0, 2).map((t) => ({ id: t.id, width: 420 })));
          setFocused(result.data[0].id);
        }
      }
    } catch (e) {
      if (request === listRequest.current) setListError(errorText(e));
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [archived, search]);
  useEffect(() => {
    api<Bootstrap>("/bootstrap").then(setBootstrap).catch((e) => setError(errorText(e)));
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => refreshList(), 180);
    return () => clearTimeout(timer);
  }, [refreshList]);
  useEffect(() => {
    writeStorage("panels", panels);
    panels.forEach((p) => {
      if (!detailsRef.current[p.id]) refreshThread(p.id);
    });
  }, [panels, refreshThread]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden) return;
      panelsRef.current.forEach((p) => {
        const detail = detailsRef.current[p.id];
        if (detail?.mode === "external") refreshThread(p.id);
      });
    }, 5000);
    return () => clearInterval(timer);
  }, [refreshThread]);
  useEffect(() => {
    const events = new EventSource("/api/events");
    events.onopen = () => {
      setStreamConnected(true);
      api<Bootstrap>("/bootstrap").then(setBootstrap).catch(() => {});
      panelsRef.current.forEach((p) => refreshThread(p.id));
    };
    events.onerror = () => setStreamConnected(false);
    events.onmessage = (message) => {
      let event: ServerEvent;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (event.type === "connection") {
        setBootstrap((old) =>
          old
            ? {
              ...old,
              connection: {
                ...old.connection,
                status: event.status as Bootstrap["connection"]["status"],
                error: event.error,
              },
            }
            : old
        );
        if (event.status === "ready") {
          api<Bootstrap>("/bootstrap").then(setBootstrap).catch(() => {});
          globalThis.dispatchEvent(new Event("codices:history"));
          panelsRef.current.forEach((p) => refreshThread(p.id));
        }
      } else if (event.type === "threadsChanged") {
        // History refresh is debounced below to avoid replacing a user's search.
        globalThis.dispatchEvent(new Event("codices:history"));
      } else if (event.type === "request") {
        const request = event.request;
        setDetails((old) => {
          const detail = old[request.threadId];
          return detail
            ? {
              ...old,
              [request.threadId]: {
                ...detail,
                requests: [...detail.requests.filter((r) => r.id !== request.id), request],
              },
            }
            : old;
        });
        setUnread((old) => ({ ...old, [request.threadId]: (old[request.threadId] || 0) + 1 }));
        globalThis.dispatchEvent(
          new CustomEvent("codices:attention", { detail: request.threadId }),
        );
      } else if (event.type === "requestResolved") {
        setDetails((old) =>
          Object.fromEntries(
            Object.entries(old).map((
              [id, detail],
            ) => [id, { ...detail, requests: detail.requests.filter((r) => r.id !== event.id) }]),
          )
        );
      } else if (event.type === "notification") {
        const threadId = String(event.params.threadId || "");
        if (!threadId) return;
        revisions.current[threadId] = (revisions.current[threadId] || 0) + 1;
        setDetails((old) =>
          old[threadId]
            ? { ...old, [threadId]: applyNotification(old[threadId], event.method, event.params) }
            : old
        );
        if (focusRef.current !== threadId && /item\/completed|turn\/completed/.test(event.method)) {
          setUnread((old) => ({ ...old, [threadId]: (old[threadId] || 0) + 1 }));
        }
        if (event.method === "turn/completed") setTimeout(() => refreshThread(threadId), 400);
      }
    };
    return () => events.close();
  }, [refreshThread]);
  useEffect(() => {
    const refresh = () => refreshList();
    globalThis.addEventListener("codices:history", refresh);
    return () => globalThis.removeEventListener("codices:history", refresh);
  }, [refreshList]);
  useEffect(() => {
    const handler = (event: Event) => {
      if (!notify || !("Notification" in globalThis) || Notification.permission !== "granted") {
        return;
      }
      const id = (event as CustomEvent<string>).detail;
      new Notification("Codices · needs your attention", {
        body: titleOf(
          detailsRef.current[id]?.thread || { preview: "A chat is waiting for your input." },
        ),
        tag: id,
      });
    };
    globalThis.addEventListener("codices:attention", handler);
    return () => globalThis.removeEventListener("codices:attention", handler);
  }, [notify]);
  const closePanel = useCallback((id: string) => {
    setPanels((old) => old.filter((p) => p.id !== id));
    if (focusRef.current === id) setFocused(panelsRef.current.find((p) => p.id !== id)?.id || "");
  }, []);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (/^[1-8]$/.test(e.key)) {
        const panel = panelsRef.current[Number(e.key) - 1];
        if (panel) {
          e.preventDefault();
          openPanel(panel.id);
          document.getElementById(`composer-${panel.id}`)?.focus();
        }
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        setLauncher(true);
        setSidebar(true);
      } else if (e.key.toLowerCase() === "w" && focusRef.current) {
        e.preventDefault();
        closePanel(focusRef.current);
      } else if (e.shiftKey && ["a", "r"].includes(e.key.toLowerCase())) {
        const request = detailsRef.current[focusRef.current]?.requests[0];
        if (request && !request.method.includes("requestUserInput")) {
          e.preventDefault();
          document.querySelector<HTMLButtonElement>(
            `[data-testid="request-${
              e.key.toLowerCase() === "a" ? "accept" : "decline"
            }-${request.id}"]`,
          )?.click();
        }
      }
    };
    globalThis.addEventListener("keydown", handler);
    return () => globalThis.removeEventListener("keydown", handler);
  }, [openPanel, closePanel]);
  const reconnect = async () => {
    setError("");
    try {
      await post("/reconnect");
      setBootstrap(await api<Bootstrap>("/bootstrap"));
      refreshList();
      panelsRef.current.forEach((p) => refreshThread(p.id));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const active = panels.filter((p) => stateOf(details[p.id]) === "working").length;
  const waiting = panels.filter((p) => stateOf(details[p.id]) === "waiting").length;
  const displayed = attentionFirst
    ? [...panels].sort((a, b) =>
      Number(stateOf(details[b.id]) === "waiting") - Number(stateOf(details[a.id]) === "waiting")
    )
    : panels;
  const ready = bootstrap?.connection.status === "ready";
  return (
    <div className="app-shell">
      {sidebar && (
        <aside className="sidebar">
          <div className="brand">
            <span className="brand-mark">
              <span />
              <span />
              <span />
            </span>
            <span>
              codices<span className="brand-period">.</span>
            </span>
            <button
              type="button"
              className="icon-button sidebar-hide"
              title="Hide sidebar"
              aria-label="Hide sidebar"
              onClick={() => setSidebar(false)}
            >
              <PanelLeftClose size={16} />
            </button>
          </div>
          <div className="sidebar-intro">A little more room to think.</div>
          <button
            type="button"
            className={`new-chat-button ${launcher ? "selected" : ""}`}
            data-testid="new-chat-button"
            onClick={() => setLauncher(!launcher)}
          >
            <Plus size={17} /> New chat <kbd>⌘ N</kbd>
          </button>
          <div className="sidebar-tabs">
            <button
              type="button"
              className={!launcher ? "active" : ""}
              onClick={() => setLauncher(false)}
            >
              <BookOpen size={13} /> Your chats
            </button>
            <button
              type="button"
              className={launcher ? "active" : ""}
              onClick={() => setLauncher(true)}
            >
              <FolderOpen size={13} /> New workspace
            </button>
          </div>
          {launcher
            ? (
              <Launcher
                models={bootstrap?.models || []}
                home={bootstrap?.home || ""}
                ready={!!ready}
                onCreated={(thread, prompt) => {
                  setDetails((old) => ({
                    ...old,
                    [thread.id]: {
                      thread,
                      profile: { model: null, effort: null },
                      mode: "managed",
                      requests: [],
                    },
                  }));
                  openPanel(thread.id);
                  setLauncher(false);
                  refreshThread(thread.id);
                  refreshList();
                  if (prompt.trim()) {
                    post(`/threads/${thread.id}/turns`, { text: prompt }).catch((e) =>
                      setError(errorText(e))
                    );
                  }
                }}
              />
            )
            : (
              <>
                <div className="history-controls">
                  <label className="search-field">
                    <Search size={15} />
                    <input
                      aria-label="Search chats"
                      placeholder="Find a conversation…"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    {search && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => setSearch("")}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </label>
                  <div className="history-label">
                    <span>{archived ? "ARCHIVED CHATS" : "RECENT CHATS"}</span>
                    <div>
                      <button
                        type="button"
                        className={archived ? "active" : ""}
                        title={archived ? "Show recent chats" : "Show archived chats"}
                        aria-label="Toggle archived chats"
                        onClick={() => setArchived(!archived)}
                      >
                        <BookOpen size={13} />
                      </button>
                      <button
                        type="button"
                        title="Refresh chats"
                        aria-label="Refresh chats"
                        onClick={() => refreshList()}
                      >
                        <RefreshCw size={13} className={loading ? "spin" : ""} />
                      </button>
                    </div>
                  </div>
                </div>
                <div className="thread-list">
                  {listError && (
                    <div className="sidebar-error">
                      {listError}
                      <button type="button" onClick={() => refreshList()}>Try again</button>
                    </div>
                  )}
                  {loading && !threads.length && (
                    <div className="list-placeholder">
                      <LoaderCircle className="spin" size={18} /> Reading your chats…
                    </div>
                  )}
                  {!loading && !threads.length && !listError && (
                    <div className="list-placeholder">
                      <Search size={20} />
                      <strong>
                        {search
                          ? "No conversations found"
                          : archived
                          ? "No archived chats"
                          : "Your next idea starts here"}
                      </strong>
                      <span>
                        {search
                          ? "Try a different title or phrase."
                          : "Start a chat in any workspace."}
                      </span>
                    </div>
                  )}
                  {threads.map((thread) => {
                    const open = panels.some((p) => p.id === thread.id);
                    const detail = details[thread.id];
                    const state = detail ? stateOf(detail) : "idle";
                    return (
                      <button
                        type="button"
                        key={thread.id}
                        data-testid={`thread-entry-${thread.id}`}
                        className={`thread-entry ${open ? "is-open" : ""} ${
                          focused === thread.id ? "is-focused" : ""
                        }`}
                        onClick={() => openPanel(thread.id)}
                        title={titleOf(thread)}
                      >
                        <span className="thread-entry-top">
                          <span className={`tiny-dot ${state}`} />
                          <strong>{titleOf(thread)}</strong>
                          <time>{ago(thread.updatedAt)}</time>
                        </span>
                        <span className="thread-entry-bottom">
                          <Folder size={12} />
                          <span>{folderName(thread.cwd)}</span>
                          {unread[thread.id] > 0
                            ? <span className="unread-dot" />
                            : open && <span className="open-label">OPEN</span>}
                        </span>
                      </button>
                    );
                  })}
                  {cursor && (
                    <button
                      type="button"
                      className="load-more"
                      disabled={loading}
                      onClick={() => refreshList(cursor)}
                    >
                      {loading ? "Loading…" : "Load more conversations"}
                      <ChevronDown size={13} />
                    </button>
                  )}
                </div>
              </>
            )}
          <div className="sidebar-footer">
            <div className="local-status">
              <span className={`connection-dot ${ready && streamConnected ? "online" : ""}`} />
              <span>
                {ready && streamConnected
                  ? "Connected locally"
                  : bootstrap?.connection.status === "error"
                  ? "Codex unavailable"
                  : "Connecting to Codex…"}
              </span>
              <ShieldCheck size={13} />
            </div>
            <div className="sidebar-bottom">
              <span title={bootstrap?.account?.email}>
                {bootstrap?.account?.email?.split("@")[0] || "Your machine. Your chats."}
              </span>
              <button
                type="button"
                title="Keyboard shortcuts"
                aria-label="Keyboard shortcuts"
                onClick={() => setShortcuts(true)}
              >
                <Command size={13} />
              </button>
            </div>
          </div>
        </aside>
      )}
      <main className="main-workspace">
        <header className="workspace-toolbar">
          <div className="workspace-title">
            {!sidebar && (
              <button
                type="button"
                className="icon-button"
                title="Show sidebar"
                aria-label="Show sidebar"
                onClick={() => setSidebar(true)}
              >
                <PanelLeftOpen size={17} />
              </button>
            )}
            <LayoutPanelLeft size={17} />
            <h1>Workspace</h1>
            <span className="toolbar-divider" />
            <span className="open-count">
              {panels.length} {panels.length === 1 ? "chat" : "chats"} open
            </span>
          </div>
          <div className="workspace-actions">
            {active > 0 && (
              <span className="activity-count">
                <span className="tiny-dot working" />
                {active} working
              </span>
            )}
            {waiting > 0 && <span className="attention-count">{waiting} needs you</span>}
            <button
              type="button"
              className={`toolbar-button ${attentionFirst ? "active" : ""}`}
              title="Show chats needing attention first"
              aria-label="Attention first"
              aria-pressed={attentionFirst}
              onClick={() => setAttentionFirst(!attentionFirst)}
            >
              <SlidersHorizontal size={14} />
              <span>Attention first</span>
            </button>
            <button
              type="button"
              className="toolbar-button"
              title="Enable attention notifications"
              aria-label="Enable attention notifications"
              aria-pressed={notify}
              onClick={async () => {
                if (notify) setNotify(false);
                else if (
                  "Notification" in globalThis &&
                  await Notification.requestPermission() === "granted"
                ) setNotify(true);
              }}
            >
              <span className={`tiny-dot ${notify ? "working" : ""}`} />
              <span>Notify</span>
            </button>
          </div>
        </header>
        {(error || bootstrap?.connection.error) && (
          <div className="global-error" role="alert">
            <span>{error || bootstrap?.connection.error}</span>
            {bootstrap?.connection.status === "error" && (
              <button type="button" className="retry-connection" onClick={reconnect}>
                Reconnect Codex
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label="Dismiss error"
              onClick={() => setError("")}
            >
              <X size={14} />
            </button>
          </div>
        )}
        {!streamConnected && bootstrap && (
          <div className="reconnect-banner">
            <LoaderCircle size={13} className="spin" />{" "}
            Reconnecting to the local service. Your conversations are saved.
          </div>
        )}
        <div className="panels-area">
          {displayed.map((panel) => (
            <ChatPane
              key={panel.id}
              id={panel.id}
              index={panels.findIndex((p) => p.id === panel.id)}
              width={panel.width}
              detail={details[panel.id]}
              models={bootstrap?.models || []}
              home={bootstrap?.home}
              focused={focused === panel.id}
              unread={unread[panel.id] || 0}
              onFocus={() => {
                setFocused(panel.id);
                setUnread((old) => ({ ...old, [panel.id]: 0 }));
              }}
              onClose={() => closePanel(panel.id)}
              onResize={(width) =>
                setPanels((old) => old.map((p) => p.id === panel.id ? { ...p, width } : p))}
              onRefresh={() => refreshThread(panel.id)}
              onProfile={(profile) =>
                setDetails((old) =>
                  old[panel.id] ? { ...old, [panel.id]: { ...old[panel.id], profile } } : old
                )}
              onArchive={() => {
                closePanel(panel.id);
                refreshList();
              }}
            />
          ))}
          {panels.length === 0
            ? (
              <div className="empty-workspace">
                <div className="empty-illustration">
                  <div />
                  <div />
                  <div />
                  <span>
                    <Plus size={24} strokeWidth={1.5} />
                  </span>
                </div>
                <span className="eyebrow">PARALLEL, IN FOCUS</span>
                <h2>
                  Make room for<br />your next big thing.
                </h2>
                <p>
                  Open a conversation from your history,<br />or start fresh in a new workspace.
                </p>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => {
                    setLauncher(true);
                    setSidebar(true);
                  }}
                >
                  <Plus size={16} /> Start a new chat <ArrowRight size={15} />
                </button>
                <span className="empty-footnote">
                  <ShieldCheck size={13} /> Runs locally with your Codex account
                </span>
              </div>
            )
            : (
              <button
                type="button"
                className="add-column"
                title="Open a new chat column"
                aria-label="Add chat column"
                onClick={() => {
                  setLauncher(true);
                  setSidebar(true);
                }}
              >
                <span>
                  <Plus size={19} />
                </span>
                <span>New chat</span>
              </button>
            )}
        </div>
        <footer className="workspace-statusbar">
          <span>
            <span className={`tiny-dot ${ready ? "working" : ""}`} /> CODEX{" "}
            {bootstrap?.connection.version || "LOCAL"}
          </span>
          <span>Independent chats. Shared perspective.</span>
          <button type="button" onClick={() => setShortcuts(true)}>
            <Command size={11} /> Keyboard shortcuts
          </button>
        </footer>
      </main>
      {shortcuts && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShortcuts(false);
          }}
        >
          <div
            className="modal shortcuts-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
          >
            <div className="modal-heading">
              <div>
                <span className="eyebrow">A LITTLE FASTER</span>
                <h2>Keyboard shortcuts</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Close shortcuts"
                onClick={() => setShortcuts(false)}
              >
                <X size={18} />
              </button>
            </div>
            {[
              ["Focus a chat", "⌘ 1 – 8"],
              ["Send a message", "⌘ ↵"],
              ["New chat", "⌘ N"],
              ["Close focused column", "⌘ W"],
              ["Approve request", "⌘ ⇧ A"],
              ["Reject request", "⌘ ⇧ R"],
            ].map(([label, key]) => (
              <div className="shortcut-row" key={label}>
                <span>{label}</span>
                <kbd>{key}</kbd>
              </div>
            ))}
            <p className="muted">Use Ctrl in place of ⌘ on Windows or Linux.</p>
          </div>
        </div>
      )}
    </div>
  );
}
