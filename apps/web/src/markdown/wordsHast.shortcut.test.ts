import { toHtml } from "hast-util-to-html";
import { expect, it } from "vite-plus/test";
import { wordsHast, type WordsHastOptions } from "./wordsHast";

const ASSISTANT: WordsHastOptions = {
  math: false,
  breaks: false,
  escapeHtml: false,
  insights: false,
  extensions: {},
};

const wordsHtml = (markdown: string, options: Partial<WordsHastOptions> = {}) =>
  toHtml(wordsHast(markdown, { ...ASSISTANT, ...options }));

it("links Shortcut prose only in a bound chat and preserves code, explicit links and URLs", () => {
  const text =
    "Fix **SC-26** and sc-27. `sc-28` [sc-29](https://example.org) https://example.org/sc-30\n\n~~~txt\nsc-31\n~~~";
  const base = "https://app.shortcut.com/acme/story/";
  expect(wordsHtml(text)).not.toContain(base);
  const html = wordsHtml(text, { extensions: { shortcutStoryBase: base } });
  expect(html.match(/https:\/\/app\.shortcut\.com[^"]+/g)).toEqual([base + "26", base + "27"]);
  expect(html).toContain(`<a href="${base}26" data-shortcut-story="">SC-26</a>`);
  expect(html).toContain('<a href="https://example.org">sc-29</a>');
  expect(html).toContain('href="https://example.org/sc-30"');
  expect(html).not.toContain("data-pull-request-autolink");
});
