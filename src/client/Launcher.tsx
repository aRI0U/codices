import { useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  LoaderCircle,
  Plus,
  ShieldCheck,
} from "lucide-react";
import type { ChatProfile, Model, Thread } from "../shared/types.ts";
import { post, readStorage, writeStorage } from "./api.ts";
import { folderName } from "./events.ts";
import { errorText } from "./utils.ts";
import ModelFields from "./ModelFields.tsx";
import FolderBrowser from "./FolderBrowser.tsx";

export default function Launcher(
  { models, home, ready, onCreated }: {
    models: Model[];
    home: string;
    ready: boolean;
    onCreated: (thread: Thread, prompt: string) => void;
  },
) {
  const [cwd, setCwd] = useState(() => readStorage("lastFolder", ""));
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [profile, setProfile] = useState<ChatProfile>({ model: null, effort: null });
  const [sandbox, setSandbox] = useState("workspace-write");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [browser, setBrowser] = useState(false);
  const [error, setError] = useState("");
  const [recents, setRecents] = useState<string[]>(() => readStorage("recentFolders", []));
  const [favorites, setFavorites] = useState<string[]>(() => readStorage("favoriteFolders", []));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { thread } = await post<{ thread: Thread }>("/threads", {
        cwd,
        title: name.trim() || undefined,
        ...profile,
        sandbox,
        approvalPolicy: "on-request",
      });
      const nextRecents = [cwd, ...recents.filter((p) => p !== cwd)].slice(0, 8);
      writeStorage("lastFolder", cwd);
      writeStorage("recentFolders", nextRecents);
      setRecents(nextRecents);
      onCreated(thread, prompt);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const selectFolder = (path: string) => {
    setCwd(path);
    setBrowser(false);
  };
  return (
    <div className="launcher">
      <div className="launcher-heading">
        <span className="eyebrow">FRESH PERSPECTIVE</span>
        <h2>Where are we working?</h2>
        <p>Give a new chat a place to call home.</p>
      </div>
      <form onSubmit={submit}>
        <label className="field-label" htmlFor="new-folder">Workspace folder</label>
        <div className="folder-input">
          <Folder size={15} />
          <input
            id="new-folder"
            value={cwd}
            placeholder={home ? `${home}/code/project` : "/path/to/project"}
            onChange={(e) => setCwd(e.target.value)}
            required
          />
          <button
            type="button"
            title="Browse folders"
            aria-label="Browse folders"
            onClick={() => setBrowser(true)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <button
          type="button"
          className="native-picker"
          disabled={picking}
          onClick={async () => {
            setPicking(true);
            setError("");
            try {
              const result = await post<{ path: string | null }>("/folder-picker");
              if (result.path) setCwd(result.path);
            } catch {
              setBrowser(true);
            } finally {
              setPicking(false);
            }
          }}
        >
          {picking ? <LoaderCircle size={12} className="spin" /> : <FolderOpen size={12} />}{" "}
          Choose with system dialog
        </button>
        {cwd && (
          <button
            type="button"
            className={`favorite-toggle ${favorites.includes(cwd) ? "active" : ""}`}
            onClick={() => {
              const next = favorites.includes(cwd)
                ? favorites.filter((p) => p !== cwd)
                : [cwd, ...favorites].slice(0, 8);
              setFavorites(next);
              writeStorage("favoriteFolders", next);
            }}
          >
            {favorites.includes(cwd) ? "★ Saved workspace" : "☆ Save workspace"}
          </button>
        )}
        <label className="field-label" htmlFor="new-title">
          Chat name <span>optional</span>
        </label>
        <input
          className="text-input"
          id="new-title"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="What are we building?"
        />
        <label className="field-label" htmlFor="new-prompt">
          First message <span>optional</span>
        </label>
        <textarea
          className="new-prompt"
          id="new-prompt"
          placeholder="An idea, a task, a question…"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={4}
        />
        <div className="launcher-profile">
          <label className="field-label">This chat’s settings</label>
          <ModelFields models={models} profile={profile} onChange={setProfile} id="new-chat" />
          <label className="sandbox-select">
            <ShieldCheck size={13} />
            <select
              aria-label="Sandbox for new chat"
              value={sandbox}
              onChange={(e) => setSandbox(e.target.value)}
            >
              <option value="workspace-write">Can edit this workspace</option>
              <option value="read-only">Read only</option>
            </select>
            <ChevronDown size={11} />
          </label>
        </div>
        {error && <div className="sidebar-error" role="alert">{error}</div>}
        <button
          type="submit"
          className="start-chat-button"
          disabled={busy || !ready || !cwd.trim()}
        >
          {busy ? <LoaderCircle size={15} className="spin" /> : <Plus size={16} />}
          {busy ? "Opening workspace…" : "Start Codex"}
          <ArrowRight size={15} />
        </button>
        <p className="launcher-note">
          Model and thinking level are saved for this chat. You can change them anytime.
        </p>
      </form>
      {favorites.length > 0 && (
        <div className="recent-folders">
          <span className="eyebrow">SAVED WORKSPACES</span>
          {favorites.map((path) => (
            <button
              type="button"
              key={path}
              title={path}
              onClick={() => setCwd(path)}
            >
              <span className="folder-star">★</span>
              <span>{folderName(path)}</span>
              <ArrowRight size={12} />
            </button>
          ))}
        </div>
      )}
      {recents.length > 0 && (
        <div className="recent-folders">
          <span className="eyebrow">RECENT WORKSPACES</span>
          {recents.map((path) => (
            <button
              type="button"
              key={path}
              title={path}
              onClick={() => setCwd(path)}
            >
              <Folder size={13} />
              <span>{folderName(path)}</span>
              <ArrowRight size={12} />
            </button>
          ))}
        </div>
      )}
      {browser && (
        <FolderBrowser
          initial={cwd || home}
          onSelect={selectFolder}
          onClose={() => setBrowser(false)}
        />
      )}
    </div>
  );
}
