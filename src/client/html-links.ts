/** Recognize local HTML references without treating remote URLs or arbitrary schemes as files. */
export function isLocalHtmlReference(value: string): boolean {
  if (!value || /[\0\r\n]/.test(value)) return false;
  const reference = value.trim().replace(/:\d+(?::\d+)?$/, "");
  if (!reference || reference.startsWith("//") || /^[?#]/.test(reference)) return false;
  let path: string;
  if (/^file:/i.test(reference)) {
    try {
      const url = new URL(reference);
      if (url.hostname && url.hostname !== "localhost") return false;
      path = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
  } else {
    if (/^[a-z][a-z\d+.-]*:/i.test(reference)) return false;
    try {
      path = decodeURIComponent(reference.split(/[?#]/)[0]);
    } catch {
      return false;
    }
  }
  path = path.replace(/:\d+(?::\d+)?$/, "");
  return !/[\0\r\n]/.test(path) && /\.html?$/i.test(path);
}

export interface HtmlTextPart {
  text: string;
  reference?: string;
}

/** Bare paths cannot contain spaces; inline code and Markdown links cover those paths explicitly. */
export function splitHtmlReferences(text: string): HtmlTextPart[] {
  const parts: HtmlTextPart[] = [];
  // Consume each token without a link in one match so the search cannot restart at every character.
  const pattern =
    /([^\s<>"'`()[\]{}]+?\.html?(?=$|[\s.,;:!?()[\]{}<>#])(?::\d+(?::\d+)?)?(?:[?#][^\s<>"'`()[\]{}.,;!]*)?)|[^\s<>"'`()[\]{}]+/giu;
  let position = 0;
  for (const match of text.matchAll(pattern)) {
    const reference = match[1];
    if (!reference || !isLocalHtmlReference(reference)) continue;
    const start = match.index!;
    if (start > position) parts.push({ text: text.slice(position, start) });
    parts.push({ text: reference, reference });
    position = start + reference.length;
  }
  if (position < text.length) parts.push({ text: text.slice(position) });
  return parts;
}

export interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

/** Add links before Markdown rendering, leaving code blocks and existing links untouched. */
export function remarkLocalHtmlLinks() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (
        ["link", "linkReference", "image", "imageReference", "code", "html"].includes(node.type)
      ) return;
      if (!node.children) return;
      node.children = node.children.flatMap((child): MarkdownNode[] => {
        if (child.type === "inlineCode" && child.value && isLocalHtmlReference(child.value)) {
          return [{ type: "link", url: child.value, children: [child] }];
        }
        if (child.type === "text" && child.value) {
          return splitHtmlReferences(child.value).map((part) =>
            part.reference
              ? {
                type: "link",
                url: part.reference,
                children: [{ type: "text", value: part.text }],
              }
              : { type: "text", value: part.text }
          );
        }
        visit(child);
        return [child];
      });
    };
    visit(tree);
  };
}
