import { useCallback, useEffect, useState } from "react";
import { AiModelPicker, type TaskModelMenu } from "../components/AiModelPicker";
import type { AiJobKind, AiModelSelection, AiProvider } from "../types";
import { AI_TASKS, defaultTaskModel } from "../utils/aiQueue";
import type { useLocalAi } from "./useLocalAi";
import { useTaskModelChoices } from "./useTaskModelChoices";

type Source = "toolbar" | "manual" | "import" | "settings";
interface PickerTarget { source: Source; kind: AiJobKind; scope: string | null; anchor: HTMLElement; everyTask: boolean; provider?: AiProvider }

export function useAiModelMenus(
  ai: ReturnType<typeof useLocalAi>,
  scopes: Record<Source, string | null>,
  manage: (provider: AiProvider) => void
) {
  const toolbar = useTaskModelChoices(scopes.toolbar);
  const manual = useTaskModelChoices(scopes.manual);
  const imported = useTaskModelChoices(scopes.import);
  const contexts = { toolbar, manual, import: imported };
  const [target, setTarget] = useState<PickerTarget | null>(null);
  const currentScope = target ? scopes[target.source] : null;
  const refreshModels = useCallback((provider: AiProvider) => provider === "ollama"
    ? ai.refreshModels() : ai.refreshCloudModels(provider), [ai.refreshModels, ai.refreshCloudModels]);
  useEffect(() => {
    if (target && currentScope !== target.scope) setTarget(null);
  }, [target, currentScope]);

  function menu(source: Source): TaskModelMenu {
    const context = source === "settings" ? null : contexts[source];
    return {
      getSelection: (kind) => context?.choices[kind] ?? defaultTaskModel(ai.settings, kind),
      hasChoice: (kind) => Boolean(context?.choices[kind]),
      open: (kind, trigger, everyTask = false, provider) => {
        // A shortcut can reach the task after its action menu has already closed.
        const anchor = trigger ?? document.querySelector<HTMLElement>(".toolbar-menu--ai > button:not([hidden])")
          ?? document.querySelector<HTMLElement>(".quick-tools-trigger");
        if (!anchor) return;
        setTarget(previous => previous?.anchor === anchor && previous.kind === kind ? null
          : { source, kind, scope: scopes[source], anchor, everyTask, provider });
      }
    };
  }

  const context = target && target.source !== "settings" ? contexts[target.source] : null;
  const picker = target && currentScope === target.scope && <AiModelPicker
    key={JSON.stringify([target.source, target.scope, target.kind, target.everyTask, target.provider])}
    anchor={target.anchor} kind={target.kind} batch={target.source === "manual" || target.source === "import"} canOnce={!!context?.scope}
    fixedScope={target.source === "settings" ? target.everyTask ? "all" : "task" : undefined}
    selection={menu(target.source).getSelection(target.kind)} chosenOnce={menu(target.source).hasChoice(target.kind)}
    defaults={Object.fromEntries(AI_TASKS.map(task => [task, defaultTaskModel(ai.settings, task)])) as Record<AiJobKind, AiModelSelection>}
    initialProvider={target.provider}
    models={ai.models} cloudModels={ai.cloudModels} credentials={ai.cloudCredentials}
    credentialsLoading={ai.cloudCredentialsLoading} connectionState={ai.connectionState}
    connectionError={ai.connectionError} cloudErrors={ai.cloudErrors}
    refresh={refreshModels}
    onChoose={(selection, scope) => {
      const usual = defaultTaskModel(ai.settings, target.kind);
      if (scope === "once") {
        context?.select(target.kind, selection.provider === usual.provider && selection.model === usual.model ? null : selection);
      } else for (const task of scope === "all" ? AI_TASKS : [target.kind]) {
        ai.changeTaskModel(task, selection);
        context?.select(task, null);
      }
      setTarget(null);
    }}
    onFollowDefault={() => { context?.select(target.kind, null); setTarget(null); }}
    onManage={(provider) => { setTarget(null); manage(provider); }}
    onClose={() => setTarget(null)}
  />;
  return { toolbar, manual, imported, menu, picker };
}
