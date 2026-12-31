import { useEffect, useRef, useState } from "react";
import { isUntitled } from "../utils/documentDisplayTitle";

export interface InlineTitleEditorProps {
  currentTitle: string;
  editing: boolean;
  saving: boolean;
  error?: string | null;
  onStart: () => void;
  onSave: (title: string) => void;
  onBlurSave?: (title: string) => void;
  onCancel: () => void;
  onDraftChange?: (value: string) => void;
  draftValue?: string;
  headingLevel?: "h1" | "h2";
  focusRequested?: boolean;
  onFocusHandled?: () => void;
  inputLabel?: string;
  maxLength?: number;
}

export type TitleEditorSessionProps = Omit<InlineTitleEditorProps, "currentTitle" | "onStart" | "headingLevel">;

/** Chinese, Japanese and Korean take two places, so a title holds 40 of their characters or 80 Latin letters. */
const WIDE = /[\u1100-\u{10ffff}]/u;

export function validateInlineTitle(title: string): string | null {
  const normalized = title.trim();
  if (!normalized) return "标题不能为空。";
  if ([...normalized].reduce((length, character) => length + (WIDE.test(character) ? 2 : 1), 0) > 80) return "标题不能超过 40 个字符。";
  if (/\r|\n/.test(normalized)) return "标题必须是单行文字。";
  return null;
}

export function InlineTitleEditor({
  currentTitle,
  editing,
  saving,
  error,
  onStart,
  onSave,
  onBlurSave,
  onCancel,
  onDraftChange,
  draftValue,
  headingLevel: Heading = "h1",
  focusRequested = true,
  onFocusHandled,
  inputLabel = "文档标题",
  maxLength
}: InlineTitleEditorProps) {
  const [draft, setDraft] = useState(currentTitle);
  const [validationError, setValidationError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const commitInFlightRef = useRef(false);
  const wasEditingRef = useRef(false);
  const rangeRef = useRef<[number, number] | null>(null);
  const pressedAt = useRef(0);
  const focusHandledRef = useRef(onFocusHandled);
  focusHandledRef.current = onFocusHandled;

  useEffect(() => {
    if (editing && !wasEditingRef.current) {
      setDraft(currentTitle);
      setValidationError(null);
      commitInFlightRef.current = false;
    }
    wasEditingRef.current = editing;
  }, [currentTitle, editing]);

  useEffect(() => {
    if (!editing || !focusRequested || saving) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      inputRef.current?.focus({ preventScroll: true });
      if (rangeRef.current) inputRef.current?.setSelectionRange(...rangeRef.current); else inputRef.current?.select();
      rangeRef.current = null;
      focusHandledRef.current?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, focusRequested, saving]);

  useEffect(() => {
    if (!saving) commitInFlightRef.current = false;
  }, [saving, error]);

  const commit = (fromBlur = false) => {
    if (saving || commitInFlightRef.current) return;
    if (draftValue !== undefined) {
      (fromBlur ? onBlurSave ?? onSave : onSave)(draftValue);
      return;
    }
    const validation = validateInlineTitle(draft);
    setValidationError(validation);
    if (validation) return;
    const normalized = draft.trim();
    if (normalized === currentTitle) {
      onCancel();
      return;
    }
    commitInFlightRef.current = true;
    onSave(normalized);
  };

  if (!editing) {
    return (
      <Heading title="修改标题" onMouseDown={event => { pressedAt.current = event.clientX; }} onClick={event => {
        // Writing starts where the click landed, or over what was dragged across. A name nobody gave is replaced whole.
        const selection = window.getSelection(), heading = event.currentTarget;
        const dragged = selection && !selection.isCollapsed && Math.abs(event.clientX - pressedAt.current) > 3 && heading.contains(selection.anchorNode) && heading.contains(selection.focusNode);
        const at = document.caretPositionFromPoint?.(event.clientX, event.clientY);
        rangeRef.current = isUntitled(currentTitle) ? null : dragged ? [selection.anchorOffset, selection.focusOffset].sort((a, b) => a - b) as [number, number]
          : at && heading.contains(at.offsetNode) ? [at.offset, at.offset] : null;
        onStart();
      }}>
        {currentTitle}
      </Heading>
    );
  }

  return (
    <div className="inline-title-editor">
      <input
        ref={inputRef}
        value={draftValue ?? draft}
        maxLength={maxLength ?? (WIDE.test(draftValue ?? draft) ? 40 : 80)}
        aria-label={inputLabel}
        aria-invalid={Boolean(validationError || error)}
        disabled={saving}
        onChange={(event) => {
          setDraft(event.target.value);
          setValidationError(null);
          onDraftChange?.(event.target.value);
        }}
        onDoubleClick={event => { if (isUntitled(event.currentTarget.value)) event.currentTarget.select(); }}
        onBlur={() => commit(true)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key === "Process" || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
            return;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            commit();
          }
        }}
      />
      {(validationError || error) && (
        <span className="inline-title-editor__error" role="alert">
          {validationError ?? error}
        </span>
      )}
    </div>
  );
}
