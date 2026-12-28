import type { ThoughtFolder } from "../types";
import { flattenFolderTree, ROOT_FOLDER_DETAIL_LABEL, ROOT_FOLDER_ID } from "../utils/library";
import { branch, command } from "./ContextActionMenu";

export function folderMoveMenu(folders: ThoughtFolder[], currentId: string | null,
  move: (id: string) => unknown, nearby = false, busy = false) {
  const parents: string[] = [];
  const all = [command(ROOT_FOLDER_DETAIL_LABEL, () => move(ROOT_FOLDER_ID),
    { id: ROOT_FOLDER_ID, disabled: currentId === ROOT_FOLDER_ID })];
  const children = [];
  for (const folder of flattenFolderTree(folders)) {
    parents.length = folder.depth;
    parents.push(folder.name);
    const title = parents.join("／");
    const options = { id: folder.id, disabled: currentId === folder.id, title };
    all.push(command(title, () => move(folder.id), options));
    if (folder.parentId === currentId) children.push(command(folder.name, () => move(folder.id), options));
  }
  if (!nearby) return branch("移动到", all, "搜索目标文件夹");
  return { label: "移动到文件夹", disabled: busy, children: [...children, branch("更多文件夹…", all, "搜索目标文件夹")] };
}
