import { unified } from "unified";
import remarkParse from "remark-parse";
import type { TranscriptItem } from "./types.ts";

export interface TranscriptImage {
  source: string;
  alt: string;
  kind: "markdown" | "attachment" | "toolResult";
}

interface MarkdownNode {
  type: string;
  url?: string;
  alt?: string;
  identifier?: string;
  children?: MarkdownNode[];
}

const markdown = unified().use(remarkParse);
const MAX_IMAGES = 128;
const MAX_SOURCE_CHARS = 45 * 1024 * 1024;
const MAX_MARKDOWN_CHARS = 2 * 1024 * 1024;

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** Only explicit image inputs/results and Markdown images grant access to an image source. */
export function getItemImages(item: TranscriptItem): TranscriptImage[] {
  const images: TranscriptImage[] = [];
  let sourceChars = 0;
  const append = (source: unknown, alt: unknown, kind: TranscriptImage["kind"]) => {
    if (
      typeof source !== "string" || !source.trim() || images.length >= MAX_IMAGES ||
      sourceChars + source.length > MAX_SOURCE_CHARS
    ) return;
    const existing = images.find((image) => image.source === source);
    if (existing) {
      if (kind === "markdown") existing.kind = kind;
      return;
    }
    images.push({ source, alt: typeof alt === "string" && alt ? alt : "Image", kind });
    sourceChars += source.length;
  };
  const parseMarkdown = (text: unknown) => {
    if (
      typeof text !== "string" || !text.includes("![") ||
      text.length > MAX_MARKDOWN_CHARS
    ) return;
    const tree = markdown.parse(text) as MarkdownNode;
    const definitions = new Map<string, string>();
    const visit = (node: MarkdownNode, callback: (node: MarkdownNode) => void) => {
      callback(node);
      for (const child of node.children ?? []) visit(child, callback);
    };
    visit(tree, (node) => {
      if (node.type === "definition" && node.identifier && node.url) {
        definitions.set(node.identifier, node.url);
      }
    });
    visit(tree, (node) => {
      if (node.type === "image") append(node.url, node.alt, "markdown");
      if (node.type === "imageReference") {
        append(definitions.get(node.identifier ?? ""), node.alt, "markdown");
      }
    });
  };
  const attachment = (value: unknown, kind: "attachment" | "toolResult" = "attachment") => {
    const content = object(value);
    if (!content) return;
    if (content.type === "localImage") {
      append(content.path, content.alt, kind);
    } else if (content.type === "image" || content.type === "image_url") {
      const nested = object(content.image_url);
      const source = content.url ?? content.imageUrl ?? content.image_url ?? nested?.url;
      if (typeof source === "string") append(source, content.alt, kind);
      else if (
        typeof content.data === "string" && typeof content.mimeType === "string" &&
        /^image\/(?:png|jpe?g|gif|webp|bmp|avif|svg\+xml)$/i.test(content.mimeType)
      ) append(`data:${content.mimeType};base64,${content.data}`, content.alt, kind);
      else if (nested) append(nested.url, content.alt, kind);
    }
  };
  if (item.type === "imageView") append(item.path, "Viewed image", "attachment");
  if (["agentMessage", "plan"].includes(item.type)) parseMarkdown(item.text);
  if (item.type === "reasoning") item.summary?.forEach(parseMarkdown);
  if (item.type === "userMessage") {
    for (const content of item.content ?? []) {
      if (content.type === "text") parseMarkdown(content.text);
      attachment(content);
    }
    if (!item.content?.length) parseMarkdown(item.text);
  }
  if (["mcpToolCall", "dynamicToolCall", "functionCallOutput"].includes(item.type)) {
    const result = object(item.result);
    for (const list of [item.contentItems, result?.content, item.output]) {
      if (Array.isArray(list)) {
        list.slice(0, MAX_IMAGES).forEach((value) => attachment(value, "toolResult"));
      }
    }
  }
  return images;
}
