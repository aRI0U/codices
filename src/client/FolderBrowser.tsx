import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  X,
} from "lucide-react";
import type { FolderListing } from "../shared/types.ts";
import { api } from "./api.ts";
import { folderName } from "./events.ts";
import { errorText } from "./utils.ts";

export default function FolderBrowser(
  { initial, onSelect, onClose }: {
    initial: string;
    onSelect: (path: string) => void;
    onClose: () => void;
  },
) {
  const [path, setPath] = useState(initial);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    globalThis.addEventListener("keydown", keydown);
    return () => globalThis.removeEventListener("keydown", keydown);
  }, [onClose]);
  const load = useCallback(async (directory: string) => {
    setLoading(true);
    setError("");
    try {
      const result = await api<FolderListing>(`/folders?path=${encodeURIComponent(directory)}`);
      setListing(result);
      setPath(result.path);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load(initial);
  }, [initial, load]);
  return (
    <div className="modal-backdrop">
      <div
        className="modal folder-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Choose workspace folder"
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">WORKSPACE</span>
            <h2>Choose a folder</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close folder browser"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <form
          className="folder-location"
          onSubmit={(e) => {
            e.preventDefault();
            load(path);
          }}
        >
          <button
            type="button"
            className="icon-button"
            disabled={!listing?.parent || loading}
            aria-label="Parent folder"
            onClick={() => listing?.parent && load(listing.parent)}
          >
            <ArrowLeft size={17} />
          </button>
          <input
            aria-label="Folder path"
            autoFocus
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
          <button type="submit" className="icon-button" aria-label="Go to folder">
            <ArrowRight size={16} />
          </button>
        </form>
        {error && <div className="inline-error">{error}</div>}
        <div className="directory-list">
          {loading
            ? (
              <div className="list-placeholder">
                <LoaderCircle size={20} className="spin" />Reading folders…
              </div>
            )
            : listing?.directories.length
            ? listing.directories.map((folder) => (
              <button
                type="button"
                key={folder.path}
                onClick={() => load(folder.path)}
              >
                <Folder size={19} />
                <span>{folder.name}</span>
                {folder.git && (
                  <span className="git-folder-tag">
                    <GitBranch size={11} /> Git
                  </span>
                )}
                <ChevronRight size={15} />
              </button>
            ))
            : (
              <div className="list-placeholder">
                <FolderOpen size={24} />
                <span>No subfolders here.</span>
              </div>
            )}
        </div>
        <div className="folder-modal-footer">
          <span title={listing?.git?.root}>
            {listing?.git
              ? (
                <>
                  <GitBranch size={13} /> {listing.git.branch}
                </>
              )
              : (
                <>
                  <Folder size={13} /> {folderName(listing?.path || path)}
                </>
              )}
          </span>
          <button
            type="button"
            className="primary-button"
            disabled={loading || !listing || !!error}
            onClick={() => listing && onSelect(listing.path)}
          >
            Use this folder <Check size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
