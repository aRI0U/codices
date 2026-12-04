import {
  type ComponentProps,
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp,
  Check,
  ChevronRight,
  CircleHelp,
  Copy,
  FileCode2,
  Globe,
  LoaderCircle,
  ShieldCheck,
  Terminal,
  Users,
  X,
} from "lucide-react";
import type { PendingRequest, Thread, TranscriptItem } from "../shared/types.ts";
import { getItemImages } from "../shared/images.ts";
import { post } from "./api.ts";
import { isLocalHtmlReference, remarkLocalHtmlLinks, splitHtmlReferences } from "./html-links.ts";
import InlineImage, { type ImageSelection, ImageViewer } from "./InlineImage.tsx";

type ItemImage = ReturnType<typeof getItemImages>[number];
type ImageContext = {
  itemId: string;
  images: ItemImage[];
  onEnlarge: (image: ImageSelection) => void;
};

function remoteImage(source: string): boolean {
  return /^(?:https?:)?\/\//i.test(source);
}

function imageIndex(images: ItemImage[], source: string): number {
  const decoded = (value: string) => {
    try {
      return decodeURI(value);
    } catch {
      return value;
    }
  };
  // Markdown's HTML conversion percent-encodes spaces and non-ASCII path characters.
  return images.findIndex((image) =>
    image.source === source || decoded(image.source) === decoded(source)
  );
}

function AttachmentImages({ threadId, itemId, images, onEnlarge }: ImageContext & {
  threadId: string;
}) {
  return (
    <>
      {images.map((image, index) =>
        image.kind === "markdown" ? null : remoteImage(image.source)
          ? (
            <a
              key={`${index}:${image.source}`}
              href={image.source}
              target="_blank"
              rel="noreferrer"
              className="attachment-link"
            >
              ↗ {image.alt || "View image attachment"}
            </a>
          )
          : (
            <InlineImage
              key={`${index}:${image.source}`}
              threadId={threadId}
              itemId={itemId}
              index={index}
              alt={image.alt}
              onEnlarge={onEnlarge}
            />
          )
      )}
    </>
  );
}

function stringify(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") {
    return /^data:image\//i.test(value) ? "[Image displayed above]" : value;
  }
  try {
    return JSON.stringify(value, (_key, entry) => {
      if (entry && typeof entry === "object" && entry.type === "image") {
        return { type: "image", note: "Image displayed above" };
      }
      if (typeof entry === "string" && /^data:image\//i.test(entry)) {
        return "[Image displayed above]";
      }
      return entry;
    }, 2);
  } catch {
    return String(value);
  }
}
function clip(value: string, length = 16000): string {
  return value.length > length
    ? `… ${value.length - length} earlier characters\n${value.slice(-length)}`
    : value;
}

function LocalHtmlLink({ reference, threadId, children }: {
  reference: string;
  threadId: string;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button
        type="button"
        className="local-html-link"
        data-testid="local-html-link"
        data-path={reference}
        data-thread-id={threadId}
        title={`Open ${reference} in browser`}
        aria-label={`Open HTML file ${reference}`}
        aria-busy={busy}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await post("/open-html", { threadId, path: reference });
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {children}
      </button>
      {error && <span className="html-link-error" role="alert">{error}</span>}
    </>
  );
}

function LocalHtmlText({ text, threadId }: { text: string; threadId: string }) {
  return (
    <>
      {splitHtmlReferences(text).map((part, index) =>
        part.reference
          ? (
            <LocalHtmlLink key={index} reference={part.reference} threadId={threadId}>
              {part.text}
            </LocalHtmlLink>
          )
          : <Fragment key={index}>{part.text}</Fragment>
      )}
    </>
  );
}

const MarkdownContext = createContext<{ threadId: string; images: ImageContext } | null>(null);

function useMarkdownContext() {
  const context = useContext(MarkdownContext);
  if (!context) throw new Error("Markdown context is missing");
  return context;
}

function MarkdownAnchor({ children, href }: ComponentProps<"a">) {
  const { threadId } = useMarkdownContext();
  return !href
    ? <span>{children}</span>
    : isLocalHtmlReference(href)
    ? <LocalHtmlLink reference={href} threadId={threadId}>{children}</LocalHtmlLink>
    : <a href={href} target="_blank" rel="noreferrer">{children}</a>;
}

function MarkdownImage({ src, alt }: ComponentProps<"img">) {
  const { threadId, images: imageContext } = useMarkdownContext();
  if (typeof src !== "string") return <span>{alt || "Image attachment"}</span>;
  if (remoteImage(src)) {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="attachment-link">
        ↗ {alt || "View image attachment"}
      </a>
    );
  }
  const index = imageIndex(imageContext.images, src);
  return index < 0 ? <span>{alt || "Image attachment"}</span> : (
    <InlineImage
      key={src}
      threadId={threadId}
      itemId={imageContext.itemId}
      index={index}
      alt={alt || imageContext.images[index].alt}
      onEnlarge={imageContext.onEnlarge}
    />
  );
}

function MarkdownCode({ children }: ComponentProps<"pre">) {
  return (
    <div className="code-block">
      <pre>{children}</pre>
    </div>
  );
}

// Stable component identities preserve decoded images while later text streams into a message.
const markdownComponents: Components = {
  a: MarkdownAnchor,
  img: MarkdownImage,
  pre: MarkdownCode,
};
const markdownPlugins = [remarkGfm, remarkLocalHtmlLinks];

const Markdown = memo(function Markdown(
  { text, threadId, imageContext }: {
    text: string;
    threadId: string;
    imageContext: ImageContext;
  },
) {
  const context = useMemo(() => ({ threadId, images: imageContext }), [threadId, imageContext]);
  return (
    <MarkdownContext.Provider value={context}>
      <div className="markdown">
        <ReactMarkdown
          remarkPlugins={markdownPlugins}
          urlTransform={(url, key) =>
            (key === "src" && imageIndex(imageContext.images, url) >= 0) ||
              isLocalHtmlReference(url)
              ? url
              : defaultUrlTransform(url)}
          components={markdownComponents}
        >
          {text}
        </ReactMarkdown>
      </div>
    </MarkdownContext.Provider>
  );
});

export function Transcript({ thread }: { thread: Thread }) {
  const [limit, setLimit] = useState(80);
  const [image, setImage] = useState<ImageSelection | null>(null);
  const enlarge = useCallback((image: ImageSelection) => setImage(image), []);
  const closeImage = useCallback(() => setImage(null), []);
  const entries = useMemo(() =>
    thread.turns.flatMap((turn) => [
      ...turn.items.map((item) => ({ key: `${turn.id}:${item.id}`, item, error: "" })),
      ...(turn.error?.message
        ? [{ key: `${turn.id}:error`, item: null, error: turn.error.message }]
        : []),
      ...(turn.status === "interrupted"
        ? [{
          key: `${turn.id}:interrupted`,
          item: null,
          error: "Turn interrupted. Send a message to continue.",
        }]
        : []),
    ]), [thread.turns]);
  const visible = entries.slice(-limit);
  return (
    <div className="transcript-content">
      {entries.length > limit && (
        <button
          type="button"
          className="earlier-messages"
          onClick={(e) => {
            const scroller = e.currentTarget.closest(".pane-transcript");
            const height = scroller?.scrollHeight || 0;
            const top = scroller?.scrollTop || 0;
            setLimit((n) => n + 80);
            requestAnimationFrame(() => {
              if (scroller) scroller.scrollTop = top + scroller.scrollHeight - height;
            });
          }}
        >
          <ArrowUp size={13} /> Load earlier activity <span>{entries.length - limit}</span>
        </button>
      )}
      {visible.map((entry) =>
        entry.item
          ? <ItemView key={entry.key} item={entry.item} threadId={thread.id} onEnlarge={enlarge} />
          : (
            <div key={entry.key} className="transcript-error">
              <CircleHelp size={14} />
              <span>{entry.error}</span>
            </div>
          )
      )}
      <ImageViewer image={image} onClose={closeImage} />
    </div>
  );
}

const ItemView = memo(
  function ItemView({ item, threadId, onEnlarge }: {
    item: TranscriptItem;
    threadId: string;
    onEnlarge: (image: ImageSelection) => void;
  }) {
    const [copied, setCopied] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const images = useMemo(() => getItemImages(item), [item]);
    const imageContext: ImageContext = useMemo(
      () => ({ itemId: item.id, images, onEnlarge }),
      [item.id, images, onEnlarge],
    );
    const attachments = <AttachmentImages threadId={threadId} {...imageContext} />;
    if (item.type === "imageView") {
      return (
        <div className="image-message">
          {images.length
            ? attachments
            : <span className="tool-muted">Image unavailable in this saved conversation.</span>}
        </div>
      );
    }
    if (item.type === "userMessage") {
      const text = item.content?.map((c) =>
        c.text || (c.type === "skill" ? `[Skill: ${c.name || "attached"}]` : "")
      ).filter(Boolean).join("\n") || item.text || "";
      return (
        <div className="message user-message">
          <div className="message-label">
            <span className="user-avatar">Y</span>
            <span>You</span>
          </div>
          <div
            className={`user-message-body ${
              text.length > 3000 && !expanded ? "message-clipped" : ""
            }`}
          >
            <Markdown
              text={expanded ? text : text.slice(0, 3000)}
              threadId={threadId}
              imageContext={imageContext}
            />
            {attachments}
          </div>
          {text.length > 3000 && (
            <button
              type="button"
              className="expand-message"
              onClick={() =>
                setExpanded(!expanded)}
            >
              {expanded ? "Show less" : "Read full message"}
            </button>
          )}
        </div>
      );
    }
    if (item.type === "agentMessage") {
      if (!item.text) {
        return null;
      }
      return (
        <div className="message agent-message">
          <div className="message-label">
            <span className="assistant-avatar">
              <span />
              <span />
              <span />
            </span>
            <span>Codex</span>
            <button
              type="button"
              className="message-copy"
              aria-label="Copy Codex message"
              title="Copy message"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(item.text || "");
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1600);
                } catch { /* Browser may restrict clipboard. */ }
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
          <Markdown text={item.text} threadId={threadId} imageContext={imageContext} />
        </div>
      );
    }
    if (item.type === "reasoning") {
      if (!item.summary?.some(Boolean)) return null;
      return (
        <details className="reasoning-block">
          <summary>
            <span className="thinking-symbol">✳</span>Thinking<ChevronRight size={12} />
          </summary>
          <div>
            <Markdown
              text={item.summary.join("\n\n")}
              threadId={threadId}
              imageContext={imageContext}
            />
          </div>
        </details>
      );
    }
    if (item.type === "commandExecution") {
      return (
        <details
          className={`tool-block command-block ${item.status === "inProgress" ? "running" : ""}`}
        >
          <summary>
            <span className="tool-icon">
              <Terminal size={13} />
            </span>
            <span className="tool-title">{item.command || "Running command"}</span>
            {item.status === "inProgress"
              ? <LoaderCircle size={12} className="spin" />
              : item.exitCode === 0
              ? <Check size={12} className="success-icon" />
              : item.exitCode != null
              ? <span className="exit-code">exit {item.exitCode}</span>
              : null}
            <ChevronRight size={12} className="tool-chevron" />
          </summary>
          <div className="tool-body">
            <div className="tool-command">
              <span>$</span> {item.command}
            </div>
            {item.aggregatedOutput
              ? <pre><LocalHtmlText text={clip(item.aggregatedOutput)} threadId={threadId} /></pre>
              : (
                <div className="tool-muted">
                  {item.status === "inProgress" ? "Waiting for output…" : "No output"}
                </div>
              )}
          </div>
        </details>
      );
    }
    if (item.type === "fileChange") {
      return (
        <details className="tool-block file-block">
          <summary>
            <span className="tool-icon">
              <FileCode2 size={13} />
            </span>
            <span className="tool-title">
              {item.changes?.length === 1
                ? item.changes[0].path.split("/").at(-1)
                : `${item.changes?.length || 0} files changed`}
            </span>
            <span className="file-count">{item.status === "failed" ? "failed" : "diff"}</span>
            <ChevronRight size={12} className="tool-chevron" />
          </summary>
          <div className="tool-body">
            {item.changes?.map((change) => (
              <div className="file-change" key={change.path}>
                <strong>
                  {isLocalHtmlReference(change.path)
                    ? (
                      <LocalHtmlLink reference={change.path} threadId={threadId}>
                        {change.path}
                      </LocalHtmlLink>
                    )
                    : change.path}
                </strong>
                <pre className="diff-output">{clip(change.diff)}</pre>
              </div>
            ))}
          </div>
        </details>
      );
    }
    if (item.type === "plan") {
      return (
        <div className="plan-block">
          <span className="plan-label">PLAN</span>
          <Markdown text={item.text || ""} threadId={threadId} imageContext={imageContext} />
        </div>
      );
    }
    if (item.type === "contextCompaction") {
      return (
        <div className="transcript-milestone">
          Context compacted<span />
        </div>
      );
    }
    if (item.type === "webSearch") {
      return (
        <details className="tool-block">
          <summary>
            <span className="tool-icon">
              <Globe size={13} />
            </span>
            <span className="tool-title">{String(item.query || "Searching the web")}</span>
            <ChevronRight size={12} className="tool-chevron" />
          </summary>
          <div className="tool-body">
            <pre>{clip(stringify(item.action || item))}</pre>
          </div>
        </details>
      );
    }
    if (["hookPrompt", "sleep", "subAgentActivity"].includes(item.type)) return null;
    const label = item.type === "mcpToolCall"
      ? `${item.server || "Tool"} · ${item.tool || "call"}`
      : item.type === "dynamicToolCall"
      ? String(item.tool || "Tool call")
      : item.type === "collabAgentToolCall"
      ? `Agent · ${item.tool || "collaboration"}`
      : item.type === "functionCallOutput"
      ? String(item.name || "Tool result")
      : item.type.replace(/([A-Z])/g, " $1").toLowerCase();
    const output = item.output || item.result || item.contentItems || item.error || item.prompt ||
      item.review || item.arguments;
    return (
      <>
        {attachments}
        <details className="tool-block">
          <summary>
            <span className="tool-icon">
              {item.type === "collabAgentToolCall" ? <Users size={13} /> : <Terminal size={13} />}
            </span>
            <span className="tool-title">{label}</span>
            {item.status === "inProgress" && <LoaderCircle size={12} className="spin" />}
            <ChevronRight size={12} className="tool-chevron" />
          </summary>
          <div className="tool-body">
            <pre>{clip(stringify(output) || "Activity recorded in this conversation.")}</pre>
          </div>
        </details>
      </>
    );
  },
);

interface Question {
  id: string;
  question: string;
  isSecret?: boolean;
  options?: { label: string; description?: string }[];
}

function authorizationUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.includes("\\")) return null;
  const authority = /^https?:\/\/([^/?#\s]+)/i.exec(value)?.[1];
  if (!authority || authority.includes("@")) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function RequestCard(
  { request, onResolved }: { request: PendingRequest; onResolved: () => void },
) {
  const [busy, setBusy] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [error, setError] = useState("");
  const questions =
    (Array.isArray(request.params.questions) ? request.params.questions : []) as Question[];
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, q.options?.[0]?.label || ""]))
  );
  const [custom, setCustom] = useState<Record<string, boolean>>({});
  const input = request.method.includes("requestUserInput");
  const permission = request.method === "item/permissions/requestApproval";
  const elicitation = request.method === "mcpServer/elicitation/request";
  const urlElicitation = elicitation && request.params.mode === "url";
  const authorization = urlElicitation ? authorizationUrl(request.params.url) : null;
  const permissions = request.params.permissions;
  const validPermissions = permissions !== null && typeof permissions === "object" &&
    !Array.isArray(permissions);
  const supported = [
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "mcpServer/elicitation/request",
  ].includes(request.method);
  const canAccept = supported && (!elicitation || authorization !== null) &&
    (!permission || validPermissions);
  const network = request.params.networkApprovalContext as
    | { host?: string; protocol?: string }
    | undefined;
  const file = request.method.toLowerCase().includes("filechange");
  const respond = async (decision: string) => {
    setBusy(true);
    setError("");
    try {
      await post(
        `/requests/${encodeURIComponent(request.id)}`,
        input
          ? {
            answers: Object.fromEntries(
              questions.map((q) => [q.id, { answers: [answers[q.id] || ""] }]),
            ),
          }
          : { decision },
      );
      setResolved(true);
      onResolved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (resolved) return null;
  return (
    <div className="request-card">
      <div className="request-heading">
        {input ? <CircleHelp size={15} /> : <ShieldCheck size={15} />}
        <strong>
          {input
            ? "A quick question"
            : permission
            ? "Allow additional permissions?"
            : network
            ? "Allow network access?"
            : file
            ? "Approve file changes?"
            : "Your approval is needed"}
        </strong>
        <span className="request-live-dot" />
      </div>
      {input
        ? questions.map((q) => (
          <div className="request-question" key={q.id}>
            <label htmlFor={`answer-${request.id}-${q.id}`}>{q.question}</label>
            {q.options && !custom[q.id]
              ? (
                <div className="answer-options">
                  {q.options.map((option) => (
                    <button
                      type="button"
                      key={option.label}
                      className={answers[q.id] === option.label ? "selected" : ""}
                      onClick={() => setAnswers((old) => ({ ...old, [q.id]: option.label }))}
                    >
                      <span className="radio-dot" />
                      <span>
                        <strong>{option.label}</strong>
                        {option.description && <small>{option.description}</small>}
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="custom-answer"
                    onClick={() => {
                      setCustom((old) => ({ ...old, [q.id]: true }));
                      setAnswers((old) => ({ ...old, [q.id]: "" }));
                    }}
                  >
                    Write a different answer…
                  </button>
                </div>
              )
              : (
                <input
                  id={`answer-${request.id}-${q.id}`}
                  type={q.isSecret ? "password" : "text"}
                  value={answers[q.id] || ""}
                  placeholder="Your answer…"
                  onChange={(e) => setAnswers((old) => ({ ...old, [q.id]: e.target.value }))}
                />
              )}
          </div>
        ))
        : (
          <>
            {!!request.params.reason && <p>{String(request.params.reason)}</p>}
            {network && (
              <div className="request-command">
                <Globe size={13} /> {network.protocol || "https"}://{network.host}
              </div>
            )}
            {!!request.params.command && (
              <pre className="request-command">$ {String(request.params.command)}</pre>
            )}
            {!!request.params.cwd && (
              <span className="request-cwd">in {String(request.params.cwd)}</span>
            )}
            {!!request.params.grantRoot && (
              <p>
                Write access: <code>{String(request.params.grantRoot)}</code>
              </p>
            )}
            {permission && validPermissions && (
              <>
                <p>These permissions apply to the rest of this turn.</p>
                <pre className="request-command">{JSON.stringify(permissions, null, 2)}</pre>
              </>
            )}
            <details className="request-details">
              <summary>
                Request details<ChevronRight size={11} />
              </summary>
              <pre>{clip(stringify(request.params), 7000)}</pre>
            </details>
          </>
        )}
      {!supported && !input && (
        <p>
          This request needs a client capability that Codices does not support yet. You can stop the
          turn safely.
        </p>
      )}
      {authorization && (
        <p>
          <a href={authorization.href} target="_blank" rel="noreferrer">
            Open authorization page on {authorization.origin} ↗
          </a>
        </p>
      )}
      {urlElicitation && !authorization && (
        <p>This request does not provide a valid authorization URL.</p>
      )}
      {error && <div className="inline-error" role="alert">{error}</div>}
      <div className="request-actions">
        {input
          ? (
            <button
              type="button"
              className="request-accept"
              disabled={busy || questions.some((q) => !answers[q.id]?.trim())}
              onClick={() => respond("accept")}
            >
              {busy ? <LoaderCircle size={12} className="spin" /> : <Check size={13} />}{" "}
              Send answers
            </button>
          )
          : supported
          ? (
            <>
              <button
                type="button"
                className="request-decline"
                data-testid={`request-decline-${request.id}`}
                disabled={busy}
                onClick={() => respond("decline")}
              >
                <X size={13} /> Reject
              </button>
              {canAccept && (
                <button
                  type="button"
                  className="request-accept"
                  data-testid={`request-accept-${request.id}`}
                  disabled={busy}
                  onClick={() => respond("accept")}
                >
                  {busy ? <LoaderCircle size={12} className="spin" /> : <Check size={13} />}{" "}
                  {permission ? "Approve for this turn" : "Approve once"}
                </button>
              )}
            </>
          )
          : (
            <button
              type="button"
              className="request-decline"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await post(`/threads/${request.threadId}/interrupt`, {
                    turnId: request.params.turnId,
                  });
                  setResolved(true);
                  onResolved();
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <X size={13} />Stop turn
            </button>
          )}
      </div>
    </div>
  );
}
