import { Icon } from "./Icon";

/** Shows which way the text is laid out, wherever the page is scrolled to. A press anywhere on it changes over, so the same spot also leads back. */
export function FlowSwitch({ flow, hint, hidden, onToggle }: { flow: boolean; hint: string; hidden?: boolean; onToggle: () => void }) {
  return <button type="button" role="switch" data-toolbar-tool="view" className="flow-switch" aria-label="一图流" aria-checked={flow} title={hint} hidden={hidden} onClick={onToggle}>
    <span><Icon name="page" size={15} /><b>单篇</b></span><span><Icon name="stack" size={15} /><b>一图流</b></span>
  </button>;
}
