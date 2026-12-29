import { useEffect, useRef, useState } from "react";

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

export function validateInlineTitle(title: string): string | null {
  const normalized = title.trim();
  if (!normalized) return "标题不能为空。";
  if ([...normalized].length > 40) return "标题不能超过 40 个字符。";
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
  maxLength = 40
}: InlineTitleEditorProps) {
  const [draft, setDraft] = useState(currentTitle);
  const [validationError, setValidationError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const commitInFlightRef = useRef(false);
  const wasEditingRef = useRef(false);
  const caretRef = useRef<number | null>(null);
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
      if (caretRef.current === null) inputRef.current?.select();
      else inputRef.current?.setSelectionRange(caretRef.current, caretRef.current);
      caretRef.current = null;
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
      <Heading title="修改标题" onClick={event => {
        // Dragging over a title selects it; only a plain click starts writing, where it landed.
        if (event.detail > 1 || !window.getSelection()?.isCollapsed) return;
        const at = document.caretPositionFromPoint?.(event.clientX, event.clientY);
        caretRef.current = at && event.currentTarget.contains(at.offsetNode) && !/^无标题( \d+)?$/u.test(currentTitle) ? at.offset : null;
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
        maxLength={maxLength}
        aria-label={inputLabel}
        aria-invalid={Boolean(validationError || error)}
        disabled={saving}
        onChange={(event) => {
          setDraft(event.target.value);
          setValidationError(null);
          onDraftChange?.(event.target.value);
        }}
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
