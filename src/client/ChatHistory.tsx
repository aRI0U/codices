import { useEffect, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Code2,
  Folder,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { ThreadDetail, ThreadSummary } from "../shared/types.ts";
import { readStorage, writeStorage } from "./api.ts";
import { stateOf, titleOf } from "./events.ts";
import { groupByCwd, workspaceLabel } from "./groups.ts";
import { ago } from "./utils.ts";

export default function ChatHistory(
  {
    threads,
    details,
    openIds,
    focused,
    unread,
    search,
    archived,
    cursor,
    loading,
    error,
    onSearch,
    onArchiveToggle,
    onRefresh,
    onOpen,
    onNew,
    onVSCode,
  }: {
    threads: ThreadSummary[];
    details: Record<string, ThreadDetail>;
    openIds: Set<string>;
    focused: string;
    unread: Record<string, number>;
    search: string;
    archived: boolean;
    cursor: string | null;
    loading: boolean;
    error: string;
    onSearch: (value: string) => void;
    onArchiveToggle: () => void;
    onRefresh: (cursor?: string) => void;
    onOpen: (id: string) => void;
    onNew: (cwd: string) => void;
    onVSCode: (cwd: string) => void;
  },
) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() =>
    readStorage("collapsedFolders", {})
  );
  useEffect(() => writeStorage("collapsedFolders", collapsed), [collapsed]);
  const groups = groupByCwd(threads, (thread) => thread.cwd).sort((a, b) =>
    Math.max(...b.items.map((thread) => thread.updatedAt)) -
    Math.max(...a.items.map((thread) => thread.updatedAt))
  );
  return (
    <>
      <div className="history-controls">
        <label className="search-field">
          <Search size={13} />
          <input
            aria-label="Search chats"
            placeholder="Search chats"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
          />
          {search && (
            <button type="button" aria-label="Clear search" onClick={() => onSearch("")}>
              <X size={11} />
            </button>
          )}
        </label>
        <div className="history-label">
          <span>{archived ? "Archived" : "Folders"}</span>
          <div>
            <button
              type="button"
              className={archived ? "active" : ""}
              title={archived ? "Show recent chats" : "Show archived chats"}
              aria-label="Toggle archived chats"
              onClick={onArchiveToggle}
            >
              <BookOpen size={12} />
            </button>
            <button
              type="button"
              title="Refresh chats"
              aria-label="Refresh chats"
              onClick={() => onRefresh()}
            >
              <RefreshCw size={12} className={loading ? "spin" : ""} />
            </button>
          </div>
        </div>
      </div>
      <div className="thread-list">
        {error && (
          <div className="sidebar-error">
            {error}
            <button type="button" onClick={() => onRefresh()}>Retry</button>
          </div>
        )}
        {loading && !threads.length && (
          <div className="list-placeholder">
            <LoaderCircle size={15} className="spin" /> Loading chats…
          </div>
        )}
        {!loading && !threads.length && !error && (
          <div className="list-placeholder">
            {search ? "No matching chats." : archived ? "No archived chats." : "No chats yet."}
          </div>
        )}
        {groups.map((group) => {
          const expanded = !!search || !collapsed[group.cwd];
          return (
            <section
              key={group.cwd}
              className="cwd-history-group"
              data-testid="cwd-history-group"
              data-cwd={group.cwd}
            >
              <div className="cwd-group-heading">
                <button
                  type="button"
                  className="cwd-group-toggle"
                  data-testid="cwd-group-toggle"
                  data-cwd={group.cwd}
                  aria-expanded={expanded}
                  title={group.cwd}
                  onClick={() => setCollapsed((old) => ({ ...old, [group.cwd]: !old[group.cwd] }))}
                >
                  {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  <Folder size={12} />
                  <span>{workspaceLabel(group.cwd, groups.map((item) => item.cwd))}</span>
                  <small>{group.items.length}</small>
                </button>
                <div className="cwd-group-actions">
                  <button
                    type="button"
                    aria-label="Open in VS Code"
                    title={`Open ${group.cwd} in VS Code`}
                    data-cwd={group.cwd}
                    onClick={() => onVSCode(group.cwd)}
                  >
                    <Code2 size={12} />
                  </button>
                  <button
                    type="button"
                    data-testid="new-chat-in-folder"
                    data-cwd={group.cwd}
                    aria-label={`New chat in ${group.cwd}`}
                    title="New chat in this folder"
                    onClick={() => onNew(group.cwd)}
                  >
                    <Plus size={13} />
                  </button>
                </div>
              </div>
              {expanded && (
                <div className="cwd-group-chats">
                  {group.items.map((thread) => {
                    const open = openIds.has(thread.id);
                    const state = details[thread.id] ? stateOf(details[thread.id]) : "idle";
                    return (
                      <button
                        type="button"
                        key={thread.id}
                        data-testid={`thread-entry-${thread.id}`}
                        className={`thread-entry ${open ? "is-open" : ""} ${
                          focused === thread.id ? "is-focused" : ""
                        }`}
                        onClick={() => onOpen(thread.id)}
                        title={titleOf(thread)}
                      >
                        <span className={`tiny-dot ${state}`} />
                        <strong>{titleOf(thread)}</strong>
                        {unread[thread.id] > 0
                          ? <span className="pane-unread">{unread[thread.id]}</span>
                          : <time>{ago(thread.updatedAt)}</time>}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
        {cursor && (
          <button
            type="button"
            className="load-more"
            disabled={loading}
            onClick={() => onRefresh(cursor)}
          >
            {loading ? "Loading…" : "Load more"}
            <ChevronDown size={12} />
          </button>
        )}
      </div>
    </>
  );
}
