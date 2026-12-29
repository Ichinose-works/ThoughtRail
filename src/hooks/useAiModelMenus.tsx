import { useCallback, useEffect, useState } from "react";
import { AiModelPicker, type TaskModelMenu } from "../components/AiModelPicker";
import type { AiJobKind, AiProvider, OllamaSettings } from "../types";
import { defaultTaskModel } from "../utils/aiQueue";
import type { useLocalAi } from "./useLocalAi";
import { useTaskModelChoices } from "./useTaskModelChoices";

type Source = "toolbar" | "manual" | "import" | "settings";
interface PickerTarget { source: Source; kind: AiJobKind; scope: string | null; anchor: HTMLElement; everyTask: boolean }
const TASKS: readonly AiJobKind[] = ["title", "polish", "organization"];

/** One choice also serves the tasks that have no model yet, so the first use needs only one. */
export function tasksForDefault(settings: Pick<OllamaSettings, "titleModel" | "polishModel" | "organizationModel">, kind: AiJobKind, everyTask: boolean): AiJobKind[] {
  return TASKS.filter(task => task === kind || everyTask || !settings[`${task}Model`].trim());
}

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
      open: (kind, trigger, everyTask = false) => {
        // A shortcut can reach the task after its action menu has already closed.
        const anchor = trigger ?? document.querySelector<HTMLElement>(".toolbar-menu--ai > button:not([hidden])")
          ?? document.querySelector<HTMLElement>(".quick-tools-trigger");
        if (!anchor) return;
        setTarget(previous => previous?.anchor === anchor && previous.kind === kind ? null
          : { source, kind, scope: scopes[source], anchor, everyTask });
      }
    };
  }

  const context = target && target.source !== "settings" ? contexts[target.source] : null;
  const picker = target && currentScope === target.scope && <AiModelPicker
    key={JSON.stringify([target.source, target.scope, target.kind])}
    anchor={target.anchor} editingDefault={target.source === "settings"} kind={target.kind}
    selection={menu(target.source).getSelection(target.kind)}
    defaultSelection={defaultTaskModel(ai.settings, target.kind)}
    models={ai.models} cloudModels={ai.cloudModels} credentials={ai.cloudCredentials}
    credentialsLoading={ai.cloudCredentialsLoading} connectionState={ai.connectionState}
    connectionError={ai.connectionError} cloudErrors={ai.cloudErrors}
    refresh={refreshModels}
    onUse={context?.scope ? (selection) => {
      context.select(target.kind, selection);
      setTarget(null);
    } : undefined}
    onFollowDefault={context?.choices[target.kind] ? () => {
      context.select(target.kind, null);
      setTarget(null);
    } : undefined}
    onDefault={(selection) => {
      for (const task of tasksForDefault(ai.settings, target.kind, target.everyTask)) ai.changeTaskModel(task, selection);
      context?.select(target.kind, null);
      setTarget(null);
    }}
    onManage={(provider) => { setTarget(null); manage(provider); }}
    onClose={() => setTarget(null)}
  />;
  return { toolbar, manual, imported, menu, picker };
}
