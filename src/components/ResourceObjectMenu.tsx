import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OPEN_RESOURCE_OBJECT_MENU, type ResourceObjectMenuRequest } from "../resourceObject";
import { FileReferenceMenu } from "./FileReferenceMenu";
import { onDocumentHidden, resourceEditorOwner } from "../services/privatePanel";

/** Copying succeeds silently; a failure stays until it is closed. */
interface CopyFailure { host: Element; message: string; owner?: string }

export function ResourceObjectMenu() {
  const [request, setRequest] = useState<ResourceObjectMenuRequest | null>(null);
  const [failure, setFailure] = useState<CopyFailure | null>(null);
  const owner = useRef<string | undefined>(undefined);
  const copyRun = useRef(0);
  useEffect(() => {
    const stop = onDocumentHidden(id => {
      if (!owner.current || owner.current === id) setRequest(null);
      setFailure(current => current && (!current.owner || current.owner === id) ? null : current);
    });
    const receive = (event: Event) => {
      owner.current = resourceEditorOwner(event.target);
      setRequest((event as CustomEvent<ResourceObjectMenuRequest>).detail);
    };
    window.addEventListener(OPEN_RESOURCE_OBJECT_MENU, receive);
    return () => { stop(); window.removeEventListener(OPEN_RESOURCE_OBJECT_MENU, receive); };
  }, []);
  const failureView = failure && createPortal(<aside role="alert" className="file-import-error resource-copy-notice">
    <strong>图片未能复制</strong><p>{failure.message}</p>
    <button type="button" onClick={() => setFailure(null)}>关闭</button>
  </aside>, failure.host);
  if (!request) return failureView || null;
  const run = (action: () => void) => { setRequest(null); action(); };
  const copy = request.copy && (() => {
    const ticket = ++copyRun.current, host = request.host, from = owner.current;
    setFailure(null);
    // Start the write inside this click; keyboard users continue from the picture.
    void request.copy!().catch((error: unknown) => {
      if (copyRun.current === ticket) setFailure({ host, owner: from, message: String(error).replace(/^Error:\s*/, "") });
    });
    request.focus();
  });
  const image = request.kind === "image";
  return <>{createPortal(<FileReferenceMenu position={request.position} busy={false} label={request.name + "操作"}
    onClose={() => run(request.focus)}>
    {image && <button type="button" role="menuitem" disabled={!copy} title={copy ? undefined : "图片暂不可用，无法复制"}
      onClick={() => copy && run(copy)}>复制图片</button>}
    <button type="button" role="menuitem" onClick={() => run(request.select)}>选择整个对象</button>
    <button type="button" role="menuitem" onClick={() => run(request.source)}>编辑源码</button>
    {image && <div className="sidebar-context-menu__separator" />}
    <button type="button" role="menuitem" disabled={!request.canDelete} onClick={() => run(request.remove)}>删除此处{request.name}</button>
  </FileReferenceMenu>, request.host)}{failureView}</>;
}
