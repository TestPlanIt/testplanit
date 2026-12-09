"use client";

import { useSyncExternalStore } from "react";
import { cn } from "~/utils";
import { markdownToHtml, type MarkdownOptions } from "~/utils/markdownHtml";

const CONTENT_CLASSES =
  "break-words [&_a]:text-primary [&_a]:underline [&_p]:mb-2 [&_p:last-child]:mb-0 [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1 [&_:is(ul,ol,pre,blockquote,details)]:mb-2 [&_ul]:list-disc [&_ol]:list-decimal [&_:is(ul,ol)]:ps-5 [&_li_:is(ul,ol)]:mb-0 [&_li[data-task]]:list-none [&_li[data-task]]:-ms-5 [&_li[data-task]>:is(ul,ol)]:ms-6 [&_li[data-task]_input]:me-2 [&_pre]:whitespace-pre-wrap [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-2 [&_blockquote]:border-s-2 [&_blockquote]:ps-2 [&_hr]:my-2 [&_th]:font-semibold [&_summary]:cursor-pointer";

const TABLE_CLASSES =
  "[&_table]:mb-2 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-collapse [&_:is(th,td)]:border [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1";

// A line clamp only counts lines of text, so in a preview a table is laid
// out as one line of text per row.
const PREVIEW_TABLE_CLASSES =
  "[&_:is(table,thead,tbody)]:contents [&_tr]:block [&_:is(th,td)]:inline [&_:is(th,td)]:pe-2";

/**
 * Spacing and markers for formatted text that arrives as HTML. `preview` is
 * for a few clamped lines, such as a hover card or a search result.
 */
export const formattedContentClasses = (preview = false) =>
  `${CONTENT_CLASSES} ${preview ? PREVIEW_TABLE_CLASSES : TABLE_CLASSES}`;

const subscribeToNothing = () => () => {};

interface MarkdownContentProps extends MarkdownOptions {
  markdown: string | null | undefined;
  /** Shown as a few clamped lines: pass the line clamp in `className`. */
  preview?: boolean;
  className?: string;
}

/**
 * Markdown from outside the app, shown formatted. Read-only: links open in a
 * new tab and task-list boxes cannot be ticked.
 */
export function MarkdownContent({
  markdown,
  breaks,
  preview,
  className,
}: MarkdownContentProps) {
  const isClient = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false
  );
  if (!markdown) return null;

  return (
    <div
      className={cn(formattedContentClasses(preview), className)}
      dangerouslySetInnerHTML={{
        __html: isClient ? markdownToHtml(markdown, { breaks }) : "",
      }}
    />
  );
}
