import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

interface Question {
  title: string;
  /** Only what the title cannot say: what is lost, or where something went. */
  detail?: string;
  confirm?: string;
  danger?: boolean;
  /** Asks for a line of text and starts from this one. */
  initial?: string;
  /** Returns what is wrong with the text, if anything. */
  check?: (text: string) => string | null;
  /** Something to read, with nothing to decide. */
  notice?: boolean;
}
interface Pending extends Question { id: number; answer: (value: string | null) => void }

let queue: readonly Pending[] = [];
let hosts = 0, nextId = 0;
const listeners = new Set<() => void>();
const publish = (next: readonly Pending[]) => { queue = next; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function put(question: Question): Promise<string | null> {
  return new Promise(resolve => {
    const id = ++nextId;
    publish([...queue, { ...question, id, answer: value => { publish(queue.filter(item => item.id !== id)); resolve(value); } }]);
  });
}
const plain = ({ title, detail }: Question) => detail ? `${title}\n\n${detail}` : title;

/** Without a window to draw in, the system's own dialogs stand in. */
export async function ask(question: Omit<Question, "initial" | "check" | "notice">): Promise<boolean> {
  return hosts ? await put(question) !== null : window.confirm(plain(question));
}
export async function askText(question: Omit<Question, "notice" | "danger">): Promise<string | null> {
  const text = hosts ? await put({ initial: "", ...question }) : window.prompt(plain(question), question.initial ?? "");
  return text?.trim() || null;
}
export async function tell(title: string, detail?: string): Promise<void> {
  if (hosts) await put({ title, detail, notice: true, confirm: "知道了" });
  else window.alert(plain({ title, detail }));
}

export function AskHost() {
  const current = useSyncExternalStore(subscribe, () => queue[0]);
  useEffect(() => { hosts++; return () => { if (--hosts === 0) for (const item of queue) item.answer(null); }; }, []);
  return current ? <AskDialog key={current.id} question={current} /> : null;
}

function AskDialog({ question: { title, detail, confirm = "确定", danger, initial, check, notice, answer } }: { question: Pending }) {
  const [text, setText] = useState(initial ?? "");
  const [origin] = useState(() => document.activeElement);
  const root = useRef<HTMLElement>(null);
  const problem = initial === undefined ? null : check?.(text.trim()) ?? null;
  useEffect(() => () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); }, [origin]);
  useLayoutEffect(() => {
    const focus = () => { if (!root.current?.contains(document.activeElement)) root.current?.querySelector<HTMLElement>("[data-first]")?.focus(); };
    focus();
    // A menu that led here may still be handing the focus back.
    const frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    // Ahead of whatever is open underneath.
    const handle = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault(); event.stopImmediatePropagation();
      answer(null);
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [answer]);
  const submit = () => { if (initial === undefined || text.trim() && !problem) answer(text); };
  return <div className="dialog-backdrop ask-backdrop">
    <section ref={root} className="ask-dialog" role="dialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby={detail ? "ask-detail" : undefined}
      onKeyDown={event => {
        if (event.key !== "Tab") return;
        const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("input, button:enabled")];
        const edge = event.shiftKey ? stops[0] : stops.at(-1);
        if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? stops.at(-1) : stops[0])?.focus(); }
      }}>
      <h2 id="ask-title">{title}</h2>
      {detail && <p id="ask-detail">{detail}</p>}
      {initial !== undefined && <input data-first="" aria-labelledby="ask-title" value={text} aria-invalid={!!problem && !!text.trim()} onFocus={event => event.currentTarget.select()}
        onChange={event => setText(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
        }} />}
      {problem && text.trim() && <p className="ask-dialog__problem" role="alert">{problem}</p>}
      <footer>
        {!notice && <button type="button" className="secondary-dialog-action" data-first={danger ? "" : undefined} onClick={() => answer(null)}>取消</button>}
        <button type="button" className={`primary-dialog-action${danger ? " is-danger" : ""}`} data-first={!danger && initial === undefined ? "" : undefined}
          disabled={initial !== undefined && (!text.trim() || !!problem)} onClick={submit}>{confirm}</button>
      </footer>
    </section>
  </div>;
}
