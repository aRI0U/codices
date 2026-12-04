import assert from "node:assert/strict";
import {
  isLocalHtmlReference,
  type MarkdownNode,
  remarkLocalHtmlLinks,
  splitHtmlReferences,
} from "../src/client/html-links.ts";

Deno.test("local HTML references include file URLs and explicit paths but exclude remote schemes", () => {
  for (
    const path of [
      "report.html",
      "./reports/result.htm",
      "../report.HTML",
      "/tmp/My report.html",
      "~/reports/result.html",
      "file:///tmp/My%20report.html",
      "file://localhost/tmp/report.html#chart",
      "report.html:12:3",
      "reports/result.html?view=wide#chart",
    ]
  ) assert.equal(isLocalHtmlReference(path), true, path);
  for (
    const path of [
      "https://example.com/report.html",
      "http://localhost:3000/report.html",
      "//example.com/report.html",
      "javascript:report.html",
      "data:text/html,report.html",
      "file://remote.example/report.html",
      "report.txt",
      "report.html.js",
      "#report.html",
      "?report.html",
      "report.html\0",
      "report.html%0A",
      "file:///tmp/report.html%00",
    ]
  ) assert.equal(isLocalHtmlReference(path), false, path);
});

Deno.test("bare HTML mentions preserve punctuation and never split remote URLs into local links", () => {
  const text =
    "Open reports/result.html, /tmp/other.htm:12:3 or ./last.html#chart. Keep https://example.com/page.html remote.";
  const parts = splitHtmlReferences(text);
  assert.equal(parts.map((part) => part.text).join(""), text);
  assert.deepEqual(parts.filter((part) => part.reference).map((part) => part.reference), [
    "reports/result.html",
    "/tmp/other.htm:12:3",
    "./last.html#chart",
  ]);
});

Deno.test("transcript text keeps long unbroken words and still links following HTML references", () => {
  const prose = "annotation".repeat(16_384);
  assert.deepEqual(splitHtmlReferences(`${prose} (reports/notes.htm:4#summary).`), [
    { text: `${prose} (` },
    { text: "reports/notes.htm:4#summary", reference: "reports/notes.htm:4#summary" },
    { text: ")." },
  ]);
});

Deno.test("Markdown links local prose and inline code while preserving code blocks and existing links", () => {
  const existing: MarkdownNode = {
    type: "link",
    url: "https://example.com/report.html",
    children: [{ type: "text", value: "report.html" }],
  };
  const code: MarkdownNode = { type: "code", value: "open report.html" };
  const tree: MarkdownNode = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Read result.html and " },
          { type: "inlineCode", value: "/tmp/a report.html" },
          { type: "text", value: " or " },
          existing,
        ],
      },
      code,
    ],
  };
  remarkLocalHtmlLinks()(tree);
  const paragraph = tree.children![0];
  assert.deepEqual(
    paragraph.children?.filter((node) => node.type === "link").map((node) => node.url),
    [
      "result.html",
      "/tmp/a report.html",
      "https://example.com/report.html",
    ],
  );
  assert.deepEqual(
    paragraph.children?.find((node) => node.url === "/tmp/a report.html")?.children,
    [{ type: "inlineCode", value: "/tmp/a report.html" }],
  );
  assert.deepEqual(existing.children, [{ type: "text", value: "report.html" }]);
  assert.equal(tree.children![1], code);
  assert.equal(code.value, "open report.html");
});
