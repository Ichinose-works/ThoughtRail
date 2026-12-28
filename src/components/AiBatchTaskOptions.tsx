import type { AiBatchPreferences, AiJobKind } from "../types";
import { TaskModelButton, type TaskModelMenu } from "./AiModelPicker";

export function AiBatchTaskOptions({ preferences, onChange, menu, importing = false, disabled = false }: {
  preferences: AiBatchPreferences;
  onChange: (preferences: AiBatchPreferences) => void;
  menu?: TaskModelMenu;
  importing?: boolean;
  disabled?: boolean;
}) {
  const tasks: [AiJobKind, string][] = [
    ["title", "生成标题"], ["organization", "标签与整理建议"],
    ["polish", importing ? "润色（默认关闭，逐篇确认）" : "润色（逐篇确认）"]
  ];
  return <div className="ai-batch-options" role="group" aria-label={importing ? "导入后 AI 操作" : "选择 AI 任务"}>
    {tasks.map(([kind, label]) => <div className="ai-batch-task" key={kind}>
      <label><input type="checkbox" checked={preferences[kind]} disabled={disabled}
        onChange={(event) => onChange({ ...preferences, [kind]: event.target.checked })} />{label}</label>
      {menu && <TaskModelButton kind={kind} menu={menu} disabled={disabled} />}
    </div>)}
  </div>;
}
