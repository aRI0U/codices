import { type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  ChartNoAxesCombined,
  Code2,
  Columns3,
  Command,
  FolderOpen,
  LoaderCircle,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Sun,
  X,
} from "lucide-react";
import type { Bootstrap, ServerEvent, ThreadDetail, ThreadSummary } from "../shared/types.ts";
import { api, post, readStorage, writeStorage } from "./api.ts";
import { applyNotification, titleOf } from "./events.ts";
import { errorText } from "./utils.ts";
import ChatPane, { type InitialMessage } from "./ChatPane.tsx";
import Launcher from "./Launcher.tsx";
import ChatHistory from "./ChatHistory.tsx";
import BillingHistoryPanel, { invalidateBillingHistory } from "./BillingHistory.tsx";
import { invalidateAccountBilling } from "./UsageStrip.tsx";
import { type DropEdge, groupByCwd, moveChat, moveWorkspace, workspaceLabel } from "./groups.ts";

type Panel = { id: string; width: number };
type LayoutDrag = { kind: "chat"; id: string; cwd: string } | { kind: "workspace"; cwd: string };
type LayoutDrop = { kind: "chat"; id: string; edge: DropEdge } | {
  kind: "workspace";
  cwd: string;
  edge: DropEdge;
};
const REORDER_TYPE = "application/x-codices-reorder";

function dropEdge(event: DragEvent<HTMLElement>): DropEdge {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientX < bounds.left + bounds.width / 2 ? "before" : "after";
}

export default function App() {
  const autoOpenRecent = useRef(readStorage<Panel[] | null>("panels", null) === null);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [details, setDetails] = useState<Record<string, ThreadDetail>>({});
  const [initialMessages, setInitialMessages] = useState<Record<string, InitialMessage>>({});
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
  const [launcherFolder, setLauncherFolder] = useState<string | undefined>();
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    readStorage<string>("theme", "dark") === "light" ? "light" : "dark"
  );
  const [shortcuts, setShortcuts] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);
  const [notify, setNotify] = useState(false);
  const [dragging, setDragging] = useState<LayoutDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<LayoutDrop | null>(null);
  const dragSource = useRef<LayoutDrag | null>(null);
  const detailsRef = useRef(details);
  detailsRef.current = details;
  const panelsRef = useRef(panels);
  const panelsAreaRef = useRef<HTMLDivElement>(null);
  const cwdOf = (panel: Panel) =>
    details[panel.id]?.thread.cwd ?? threads.find((thread) => thread.id === panel.id)?.cwd ?? "";
  const panelGroups = groupByCwd(panels, cwdOf);
  const displayed = panelGroups.flatMap((group) => group.items);
  panelsRef.current = displayed;
  const focusRef = useRef(focused);
  focusRef.current = focused;
  const revisions = useRef<Record<string, number>>({});
  const listRequest = useRef(0);
  const endDrag = () => {
    dragSource.current = null;
    setDragging(null);
    setDropTarget(null);
  };
  const startDrag = (event: DragEvent<HTMLElement>, source: LayoutDrag) => {
    if (!source.cwd) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(REORDER_TYPE, JSON.stringify(source));
    dragSource.current = source;
    setDragging(source);
  };
  const canDrop = (event: DragEvent<HTMLElement>, target: LayoutDrag) => {
    const source = dragSource.current;
    return !!source && !!target.cwd && event.dataTransfer.types.includes(REORDER_TYPE) &&
      source.kind === target.kind &&
      (source.kind === "chat" && target.kind === "chat"
        ? source.cwd === target.cwd && source.id !== target.id
        : source.cwd !== target.cwd);
  };
  const dragOver = (event: DragEvent<HTMLElement>, target: LayoutDrag) => {
    if (!canDrop(event, target)) {
      if (dragSource.current) event.dataTransfer.dropEffect = "none";
      setDropTarget(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget({ ...target, edge: dropEdge(event) });
  };
  const leaveDrag = (event: DragEvent<HTMLElement>) => {
    const related = event.relatedTarget;
    if (!(related instanceof Node) || !event.currentTarget.contains(related)) setDropTarget(null);
  };
  const drop = (event: DragEvent<HTMLElement>, target: LayoutDrag) => {
    const source = dragSource.current;
    if (source && canDrop(event, target)) {
      event.preventDefault();
      const edge = dropEdge(event);
      setPanels((old) =>
        source.kind === "chat" && target.kind === "chat"
          ? moveChat(old, source.id, target.id, edge, cwdOf)
          : moveWorkspace(old, source.cwd, target.cwd, edge, cwdOf)
      );
    }
    endDrag();
  };
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writeStorage("theme", theme);
  }, [theme]);
  const startNew = useCallback((cwd?: string) => {
    setLauncherFolder(cwd);
    setLauncher(true);
  }, []);
  useEffect(() => {
    if (!launcher && !shortcuts) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLauncher(false);
        setShortcuts(false);
      }
    };
    globalThis.addEventListener("keydown", escape);
    return () => globalThis.removeEventListener("keydown", escape);
  }, [launcher, shortcuts]);
  const openPanel = useCallback((id: string) => {
    autoOpenRecent.current = false;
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
  const clearInitialMessage = useCallback((id: string) => {
    setInitialMessages((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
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
      if (autoOpenRecent.current && !archived && !search) {
        autoOpenRecent.current = false;
        setPanels(result.data.slice(0, 2).map((t) => ({ id: t.id, width: 420 })));
        setFocused(result.data[0]?.id ?? "");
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
        invalidateBillingHistory();
        invalidateAccountBilling();
        setBillingOpen(false);
        globalThis.dispatchEvent(new Event("codices:account-changed"));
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
        if (["account/updated", "account/metadataUpdated"].includes(event.method)) {
          invalidateBillingHistory();
          invalidateAccountBilling();
          setBillingOpen(false);
          globalThis.dispatchEvent(new Event("codices:account-changed"));
          api<Bootstrap>("/bootstrap").then(setBootstrap).catch(() => {});
        }
        if (
          ["thread/tokenUsage/updated", "account/rateLimits/updated", "turn/completed"].includes(
            event.method,
          )
        ) {
          globalThis.dispatchEvent(new CustomEvent("codices:usage", { detail: event }));
        }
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
      if (document.querySelector("dialog[open]")) return;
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
        startNew();
      } else if (e.key.toLowerCase() === "w" && focusRef.current) {
        e.preventDefault();
        closePanel(focusRef.current);
      } else if (e.shiftKey && ["a", "r"].includes(e.key.toLowerCase())) {
        if (
          e.defaultPrevented || e.repeat || e.isComposing || document.hidden ||
          document.querySelector('[role="dialog"][aria-modal="true"]')
        ) return;
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          (active.isContentEditable || active.matches('input, textarea, select, [role="textbox"]'))
        ) return;
        const paneId = focusRef.current;
        const request = detailsRef.current[paneId]?.requests[0];
        if (!request) return;
        const action = e.key.toLowerCase() === "a" ? "accept" : "decline";
        const button = document.getElementById(`pane-${paneId}`)?.querySelector<HTMLButtonElement>(
          `[data-testid="request-${action}-${CSS.escape(request.id)}"]`,
        );
        if (!button || button.disabled) return;
        const { left, top, width, height } = button.getBoundingClientRect();
        // A control can be mounted but clipped by the pane scroller or covered by an overlay.
        if (!button.contains(document.elementFromPoint(left + width / 2, top + height / 2))) return;
        e.preventDefault();
        button.click();
      }
    };
    globalThis.addEventListener("keydown", handler);
    return () => globalThis.removeEventListener("keydown", handler);
  }, [openPanel, closePanel, startNew]);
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
  const openVSCode = async (cwd: string) => {
    try {
      await post("/open-vscode", { cwd });
    } catch (e) {
      setError(errorText(e));
    }
  };
  const ready = bootstrap?.connection.status === "ready";
  const equalizeWidths = () => {
    const area = panelsAreaRef.current;
    if (!area || panels.length < 2 || area.clientWidth <= 0) return;
    const style = getComputedStyle(area);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const gaps = Math.max(0, panelGroups.length - 1) * (parseFloat(style.columnGap) || 0);
    const width = Math.max(
      340,
      Math.min(900, Math.floor((area.clientWidth - padding - gaps) / panels.length)),
    );
    setPanels((current) => current.map((panel) => ({ ...panel, width })));
  };
  const equalWidthsButton = (
    <button
      type="button"
      className={sidebar ? "equal-widths-button" : "icon-button"}
      data-testid="equal-column-widths"
      aria-label="Equal column widths"
      title="Resize open chats to equal widths"
      disabled={panels.length < 2}
      onClick={equalizeWidths}
    >
      <Columns3 size={13} />
      {sidebar && "Equal widths"}
    </button>
  );
  return (
    <div className="app-shell">
      {sidebar && (
        <aside className="sidebar">
          <div className="sidebar-header">
            <span className="brand">codices</span>
            <button
              type="button"
              className="icon-button"
              data-testid="new-chat-button"
              title="New chat in a chosen folder"
              aria-label="New chat"
              onClick={() => startNew()}
            >
              <Plus size={16} />
            </button>
            <button
              type="button"
              className="icon-button sidebar-hide"
              title="Hide sidebar"
              aria-label="Hide sidebar"
              onClick={() => setSidebar(false)}
            >
              <PanelLeftClose size={14} />
            </button>
          </div>
          <ChatHistory
            threads={threads}
            details={details}
            openIds={new Set(panels.map((panel) => panel.id))}
            focused={focused}
            unread={unread}
            search={search}
            archived={archived}
            cursor={cursor}
            loading={loading}
            error={listError}
            onSearch={setSearch}
            onArchiveToggle={() => setArchived(!archived)}
            onRefresh={refreshList}
            onOpen={openPanel}
            onNew={startNew}
            onVSCode={openVSCode}
          />
          <div className="sidebar-layout-actions">
            {bootstrap?.capabilities?.billingHistory && (
              <button
                type="button"
                className="equal-widths-button"
                data-testid="open-billing"
                aria-label="Usage & billing"
                title="Daily and weekly account usage"
                onClick={() => setBillingOpen(true)}
              >
                <ChartNoAxesCombined size={13} /> Billing
              </button>
            )}
            {equalWidthsButton}
          </div>
          <div className="sidebar-footer">
            <span
              className="local-status"
              title={bootstrap?.connection.error || bootstrap?.connection.version}
            >
              <span className={`connection-dot ${ready && streamConnected ? "online" : ""}`} />
              <span>
                {ready && streamConnected
                  ? "Local"
                  : bootstrap?.connection.status === "error"
                  ? "Disconnected"
                  : "Connecting…"}
              </span>
            </span>
            <div className="sidebar-footer-actions">
              <button
                type="button"
                className="icon-button"
                aria-label="Toggle color theme"
                title={theme === "dark" ? "Light mode" : "Dark mode"}
                onClick={() => setTheme((old) => old === "dark" ? "light" : "dark")}
              >
                {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
              </button>
              <button
                type="button"
                className={`icon-button ${notify ? "active" : ""}`}
                title="Attention notifications"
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
                <Bell size={13} />
              </button>
              <button
                type="button"
                className="icon-button"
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
      {!sidebar && (
        <div className="collapsed-sidebar-controls">
          <button
            type="button"
            className="icon-button"
            title="Show sidebar"
            aria-label="Show sidebar"
            onClick={() => setSidebar(true)}
          >
            <PanelLeftOpen size={15} />
          </button>
          {equalWidthsButton}
        </div>
      )}
      <main className="main-workspace">
        {(error || bootstrap?.connection.error) && (
          <div className="global-error" role="alert">
            <span>{error || bootstrap?.connection.error}</span>
            {bootstrap?.connection.status === "error" && (
              <button type="button" className="retry-connection" onClick={reconnect}>
                Reconnect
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
            <LoaderCircle size={13} className="spin" /> Reconnecting to local service…
          </div>
        )}
        <div className="panels-area" ref={panelsAreaRef}>
          {panelGroups.map((group) => (
            <section
              key={group.cwd || "loading"}
              className={`workspace-group ${
                dragging?.kind === "workspace" && dragging.cwd === group.cwd ? "is-dragging" : ""
              } ${
                dropTarget?.kind === "workspace" && dropTarget.cwd === group.cwd
                  ? `drop-${dropTarget.edge}`
                  : ""
              }`}
              data-testid="workspace-group"
              data-cwd={group.cwd}
            >
              <header
                className="workspace-group-heading"
                data-testid="workspace-drop"
                data-cwd={group.cwd}
                onDragOver={(event) => dragOver(event, { kind: "workspace", cwd: group.cwd })}
                onDragLeave={leaveDrag}
                onDrop={(event) => drop(event, { kind: "workspace", cwd: group.cwd })}
              >
                <FolderOpen size={12} />
                <span
                  className="workspace-group-name reorder-handle"
                  title={`${group.cwd}\nDrag to reorder folder groups`}
                  data-testid="workspace-drag"
                  data-cwd={group.cwd}
                  draggable={!!group.cwd}
                  onDragStart={(event) => startDrag(event, { kind: "workspace", cwd: group.cwd })}
                  onDragEnd={endDrag}
                >
                  {workspaceLabel(group.cwd, panelGroups.map((item) => item.cwd))}
                </span>
                <span className="workspace-group-count">{group.items.length}</span>
                {group.cwd && (
                  <div className="workspace-group-actions">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Open in VS Code"
                      title={`Open ${group.cwd} in VS Code`}
                      data-cwd={group.cwd}
                      onClick={() => openVSCode(group.cwd)}
                    >
                      <Code2 size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      data-testid="new-chat-in-folder"
                      data-cwd={group.cwd}
                      aria-label={`New chat in ${group.cwd}`}
                      title="New chat in this folder"
                      onClick={() => startNew(group.cwd)}
                    >
                      <Plus size={14} />
                    </button>
                  </div>
                )}
              </header>
              <div className="workspace-group-panes">
                {group.items.map((panel, groupIndex) => (
                  <ChatPane
                    key={panel.id}
                    id={panel.id}
                    index={displayed.findIndex((p) => p.id === panel.id)}
                    width={panel.width}
                    detail={details[panel.id]}
                    initialMessage={initialMessages[panel.id]}
                    onInitialMessageSettled={clearInitialMessage}
                    models={bootstrap?.models || []}
                    approvalModesEnabled={bootstrap?.capabilities?.approvalModes === true}
                    focused={focused === panel.id}
                    unread={unread[panel.id] || 0}
                    reorder={{
                      dragging: dragging?.kind === "chat" && dragging.id === panel.id,
                      dropEdge: dropTarget?.kind === "chat" && dropTarget.id === panel.id
                        ? dropTarget.edge
                        : undefined,
                      onDragStart: (event) =>
                        startDrag(event, { kind: "chat", id: panel.id, cwd: group.cwd }),
                      onDragOver: (event) =>
                        dragOver(event, { kind: "chat", id: panel.id, cwd: group.cwd }),
                      onDragLeave: leaveDrag,
                      onDrop: (event) =>
                        drop(event, { kind: "chat", id: panel.id, cwd: group.cwd }),
                      onDragEnd: endDrag,
                      moveLeft: groupIndex > 0
                        ? () =>
                          setPanels((old) =>
                            moveChat(old, panel.id, group.items[groupIndex - 1].id, "before", cwdOf)
                          )
                        : undefined,
                      moveRight: groupIndex < group.items.length - 1
                        ? () =>
                          setPanels((old) =>
                            moveChat(old, panel.id, group.items[groupIndex + 1].id, "after", cwdOf)
                          )
                        : undefined,
                    }}
                    onFocus={() => {
                      setFocused(panel.id);
                      setUnread((old) => ({ ...old, [panel.id]: 0 }));
                    }}
                    onClose={() => closePanel(panel.id)}
                    onResize={(width) =>
                      setPanels((old) => old.map((p) => p.id === panel.id ? { ...p, width } : p))}
                    onRefresh={() => refreshThread(panel.id)}
                    onProfile={(profile, permissionUpdate) => {
                      revisions.current[panel.id] = (revisions.current[panel.id] || 0) + 1;
                      setDetails((old) =>
                        old[panel.id]
                          ? {
                            ...old,
                            [panel.id]: {
                              ...old[panel.id],
                              profile,
                              ...(permissionUpdate === undefined ? {} : {
                                permissionUpdate: permissionUpdate === "next-turn"
                                  ? "next-turn" as const
                                  : undefined,
                              }),
                            },
                          }
                          : old
                      );
                    }}
                    onArchive={() => {
                      closePanel(panel.id);
                      refreshList();
                    }}
                  />
                ))}
              </div>
            </section>
          ))}
          {panels.length === 0 && (
            <div className="empty-workspace">
              <p>Open a saved chat or start a new one.</p>
              <button type="button" className="primary-button" onClick={() => startNew()}>
                <Plus size={15} /> New chat
              </button>
            </div>
          )}
        </div>
      </main>
      {billingOpen && <BillingHistoryPanel onClose={() => setBillingOpen(false)} />}
      {launcher && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLauncher(false);
          }}
        >
          <div
            className="modal new-chat-modal"
            role="dialog"
            aria-modal="true"
            aria-label="New chat"
          >
            <div className="modal-heading">
              <h2>New chat</h2>
              <button
                type="button"
                className="icon-button"
                aria-label="Close new chat"
                onClick={() => setLauncher(false)}
              >
                <X size={16} />
              </button>
            </div>
            <Launcher
              key={launcherFolder ?? "new-folder"}
              initialFolder={launcherFolder}
              models={bootstrap?.models || []}
              home={bootstrap?.home || ""}
              ready={!!ready}
              approvalModesEnabled={bootstrap?.capabilities?.approvalModes === true}
              onCreated={(thread, prompt, profile) => {
                setDetails((old) => ({
                  ...old,
                  [thread.id]: {
                    thread,
                    profile,
                    mode: "managed",
                    requests: [],
                  },
                }));
                openPanel(thread.id);
                setLauncher(false);
                refreshThread(thread.id);
                refreshList();
                if (prompt.trim()) {
                  const key = `draft:${thread.id}`;
                  writeStorage(key, prompt);
                  const result = post(`/threads/${thread.id}/turns`, { text: prompt }).then(() => {
                    if (readStorage(key, "") === prompt) writeStorage(key, "");
                    return null;
                  }, errorText);
                  setInitialMessages((current) => ({
                    ...current,
                    [thread.id]: { text: prompt, result },
                  }));
                }
              }}
            />
          </div>
        </div>
      )}
      {shortcuts && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShortcuts(false);
          }}
        >
          <div
            className="modal shortcuts-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
          >
            <div className="modal-heading">
              <h2>Keyboard shortcuts</h2>
              <button
                type="button"
                className="icon-button"
                aria-label="Close shortcuts"
                onClick={() => setShortcuts(false)}
              >
                <X size={16} />
              </button>
            </div>
            {[
              ["Focus a chat", "⌘ 1 – 8"],
              ["Send a message", "↵"],
              ["New line", "⇧ ↵"],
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
            <p className="muted">Use Ctrl on Windows or Linux.</p>
          </div>
        </div>
      )}
    </div>
  );
}
