"use client";

import DOMPurify from "dompurify";
import {
  formattedContentClasses,
  MarkdownContent,
} from "~/components/MarkdownContent";
import { cn } from "~/utils";
import { issueDescriptionMarkdownOptions } from "~/utils/issueDescription";
import { stripHtmlTags } from "~/utils/stripHtmlTags";

const ALLOWED_TAGS = [
  "p",
  "br",
  "a",
  "strong",
  "em",
  "u",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "code",
  "pre",
];

interface IssueDescriptionProps {
  description: string | null | undefined;
  /** The issue's integration provider, e.g. "GITLAB". */
  provider: string | null | undefined;
  /** Shown as a few clamped lines: pass the line clamp in `className`. */
  preview?: boolean;
  className?: string;
}

/**
 * An issue description as its tracker formats it: Markdown rendered for the
 * trackers that write Markdown, stored HTML sanitized, plain text kept with
 * its line breaks.
 */
export function IssueDescription({
  description,
  provider,
  preview,
  className,
}: IssueDescriptionProps) {
  if (!description) return null;

  const markdown = issueDescriptionMarkdownOptions(provider);
  if (markdown) {
    return (
      <MarkdownContent
        markdown={description}
        breaks={markdown.breaks}
        preview={preview}
        className={className}
      />
    );
  }

  if (!/<[^>]+>/.test(description)) {
    return (
      <p className={cn("whitespace-pre-wrap", className)}>
        {stripHtmlTags(description)}
      </p>
    );
  }

  return (
    <div
      className={cn(formattedContentClasses(preview), className)}
      dangerouslySetInnerHTML={{
        __html: DOMPurify.sanitize(description, {
          ALLOWED_TAGS,
          ALLOWED_ATTR: ["href", "target", "rel"],
        }),
      }}
    />
  );
}
