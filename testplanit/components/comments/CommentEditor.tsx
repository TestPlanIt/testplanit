"use client";

import { JSONContent } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { createMentionExtension } from "~/lib/tiptap/mentionExtension";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { cn } from "~/utils";

interface CommentEditorProps {
  projectId: number;
  initialContent?: JSONContent;
  onSubmit: (content: JSONContent) => void | Promise<void>;
  onCancel?: () => void;
  placeholder?: string;
  submitLabel?: string;
  isLoading?: boolean;
  className?: string;
}

export function CommentEditor({
  projectId,
  initialContent,
  onSubmit,
  onCancel,
  placeholder = "Write a comment... (use @ to mention users)",
  submitLabel = "Post Comment",
  isLoading = false,
  className,
}: CommentEditorProps) {
  const t = useTranslations();
  const [isEmpty, setIsEmpty] = useState(true);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        codeBlock: false,
      }),
      Placeholder.configure({
        placeholder,
      }),
      createMentionExtension(projectId),
    ],
    content: initialContent,
    editorProps: {
      attributes: {
        // Tiptap gives the editing area role="textbox", which needs a name.
        "aria-label": placeholder,
        class: cn(
          "tiptap",
          "min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2",
          "text-foreground",
          "focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
          "disabled:cursor-not-allowed disabled:opacity-50"
        ),
      },
    },
    onUpdate: ({ editor }) => {
      const text = editor.getText().trim();
      setIsEmpty(!text);
    },
  });

  const handleSubmit = async () => {
    if (!editor) return;

    const content = editor.getJSON();

    // Check if editor is empty
    if (isTiptapEmpty(content)) {
      return;
    }

    await onSubmit(content);

    // Clear editor and refocus after successful submit
    editor.commands.clearContent();
    editor.commands.focus();
  };

  const handleCancel = () => {
    if (editor) {
      editor.commands.clearContent();
    }
    onCancel?.();
  };

  return (
    <div className={cn("comment-editor space-y-2", className)}>
      <style>
        {`
          /* Keep the (long) placeholder on one truncated line so it doesn't
             wrap past the editor's height and overlap the buttons below in a
             narrow container. Out of the flow, so the cursor still starts
             at the edge of the line. */
          .comment-editor .tiptap p.is-editor-empty:first-child {
            position: relative;
          }
          .comment-editor .tiptap p.is-editor-empty:first-child::before {
            color: hsl(var(--muted-foreground));
            position: absolute;
            inset-inline-start: 0;
            height: auto;
            max-width: 100%;
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
          }
        `}
      </style>
      <EditorContent editor={editor} />

      <div className="flex items-center justify-end gap-2">
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCancel}
            disabled={isLoading}
          >
            {t("common.cancel")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          onClick={handleSubmit}
          disabled={isLoading || isEmpty}
        >
          {isLoading && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}
