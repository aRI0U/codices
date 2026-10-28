import { useEffect, useRef, useState } from "react";
import { Expand, X } from "lucide-react";

export interface ImageSelection {
  src: string;
  alt: string;
}

export function imageUrl(threadId: string, itemId: string, index: number): string {
  const query = new URLSearchParams({ itemId, index: String(index) });
  return `/api/threads/${encodeURIComponent(threadId)}/images?${query}`;
}

export default function InlineImage({
  threadId,
  itemId,
  index,
  alt,
  onEnlarge,
}: {
  threadId: string;
  itemId: string;
  index: number;
  alt: string;
  onEnlarge: (image: ImageSelection) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const url = imageUrl(threadId, itemId, index);
  const src = retry ? `${url}&retry=${retry}` : url;
  const label = alt || "Image";
  return (
    <span
      className="inline-image"
      data-testid="inline-image"
      data-item-id={itemId}
      role="group"
      aria-label={label}
    >
      {failed
        ? (
          <span className="inline-image-error" role="status">
            <span>Image unavailable. The file may have moved or been removed.</span>
            <button
              type="button"
              className="text-button"
              aria-label="Retry image"
              onClick={() => {
                setFailed(false);
                setLoaded(false);
                setRetry((value) => value + 1);
              }}
            >
              Retry
            </button>
          </span>
        )
        : (
          <button
            type="button"
            className="inline-image-button"
            aria-label={`Enlarge ${label}`}
            aria-busy={!loaded}
            disabled={!loaded}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onEnlarge({ src, alt: label });
            }}
          >
            <img
              src={src}
              alt={label}
              data-testid="inline-image-preview"
              loading="lazy"
              decoding="async"
              onLoad={() => setLoaded(true)}
              onError={() => setFailed(true)}
            />
            {!loaded && <span className="inline-image-loading">Loading image…</span>}
            {loaded && <Expand size={13} className="inline-image-expand" aria-hidden="true" />}
          </button>
        )}
      <span className="inline-image-caption">{label}</span>
    </span>
  );
}

export function ImageViewer({ image, onClose }: {
  image: ImageSelection | null;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (image && !dialog.current?.open) dialog.current?.showModal();
    else if (!image && dialog.current?.open) dialog.current.close();
  }, [image]);
  return (
    <dialog
      ref={dialog}
      className="image-viewer"
      data-testid="image-viewer"
      aria-label={image?.alt || "Image viewer"}
      onClose={onClose}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {image && (
        <div className="image-viewer-content">
          <div className="image-viewer-heading">
            <span>{image.alt}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Close image viewer"
              autoFocus
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
          <img src={image.src} alt={image.alt} data-testid="image-viewer-image" />
        </div>
      )}
    </dialog>
  );
}
