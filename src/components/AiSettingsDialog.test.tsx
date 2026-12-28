import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AiSettingsDialog } from "./AiSettingsDialog";

const models = [
  {
    name: "fast-title:4b",
    size: 2_000_000_000,
    parameterSize: "4B",
    quantizationLevel: "Q4_K_M",
    capabilities: ["completion"]
  },
  {
    name: "careful-polish:9b",
    size: 5_000_000_000,
    parameterSize: "9B",
    quantizationLevel: "Q4_K_M",
    capabilities: ["completion"]
  },
  {
    name: "embeddinggemma",
    size: 622_000_000,
    parameterSize: "300M",
    quantizationLevel: "BF16",
    capabilities: ["embedding"]
  }
];

describe("AiSettingsDialog", () => {
  it("shows independently selected title and polish models", () => {
    const markup = renderToStaticMarkup(
      <AiSettingsDialog
        settings={{
          baseUrl: "http://127.0.0.1:11434",
          titleProvider: "openai",
          titleModel: "gpt-5-mini",
          polishProvider: "ollama",
          polishModel: "careful-polish:9b",
          organizationProvider: "ollama",
          organizationModel: "fast-title:4b",
          titleControls: { reasoningEffort: "medium", outputVerbosity: "low" },
          polishControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          organizationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          embeddingModel: "embeddinggemma",
          semanticSearchEnabled: true,
          polishStrength: "minimal",
          taskInstructions: {
            title: "突出人物和地点",
            polish: "保留短句节奏",
            organization: "优先复用既有标签"
          },
          protectedTerms: "ThoughtRail\n魔兽世界\nThoughtRail"
        }}
        models={models}
        cloudModels={{
          openai: [{ name: "gpt-5-mini", displayName: "GPT-5 mini" }],
          gemini: [{ name: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash" }],
          claude: [{ name: "claude-sonnet-4-5", displayName: "Claude Sonnet 4.5" }]
        }}
        cloudCredentials={{ openai: true, gemini: false, claude: false }}
        cloudCredentialsLoading={false}
        cloudBusyProvider={null}
        cloudErrors={{}}
        connectionState="connected"
        error={null}
        embeddingIndexStatus={{
          totalDocumentCount: 12,
          indexedDocumentCount: 10,
          outdatedDocumentCount: 2,
          expectedChunkCount: 14,
          chunkCount: 14,
          storedChunkCount: 14,
          dimensions: 768,
          lastIndexedAt: 1_700_000_000_000,
          storedModels: ["embeddinggemma"],
          maintenanceState: "up_to_date",
          lastCheckedLocalDate: "2026-09-01",
          lastMaintenanceError: null,
          indexCoreVersion: 1,
          successfulCoreVersion: 1
        }}
        embeddingIndexLoading={false}
        embeddingIndexBusy={false}
        embeddingIndexError={null}
        onBaseUrlChange={() => undefined}
        onTitleProviderChange={() => undefined}
        onTitleModelChange={() => undefined}
        onPolishProviderChange={() => undefined}
        onPolishModelChange={() => undefined}
        onOrganizationProviderChange={() => undefined}
        onOrganizationModelChange={() => undefined}
        onGenerationControlsChange={() => undefined}
        onEmbeddingModelChange={() => undefined}
        onSemanticSearchEnabledChange={() => undefined}
        onPolishStrengthChange={() => undefined}
        onTaskInstructionChange={() => undefined}
        onProtectedTermsChange={() => undefined}
        onRefresh={() => undefined}
        onRefreshCloudModels={() => undefined}
        onSaveCloudCredential={async () => true}
        onDeleteCloudCredential={async () => true}
        onRefreshEmbeddingIndex={() => undefined}
        onRebuildEmbeddingIndex={() => undefined}
        onDeleteEmbeddingIndex={() => undefined}
        onClose={() => undefined}
      />
    );

    expect(markup).toContain("标题生成");
    expect(markup).toContain("正文润色");
    expect(markup).toContain("标签整理");
    expect(markup).toContain('value="openai" selected=""');
    expect(markup).toContain('value="gpt-5-mini"');
    expect(markup).toContain('value="careful-polish:9b"');
    expect(markup).toContain("Windows 凭据管理器");
    expect(markup).toContain("已安全保存");
    expect(markup).toContain("相应正文会发送给该提供器");
    expect(markup).toContain("润色程度");
    expect(markup).toMatch(/value="minimal" selected=""/);
    expect(markup).toContain("突出人物和地点");
    expect(markup).toContain("保留短句节奏");
    expect(markup).toContain("优先复用既有标签");
    expect(markup).toContain("7/1000");
    expect(markup).toContain("按任务设置 AI");
    expect(markup).toContain("自定义任务指令");
    expect(markup).toContain("核心格式与安全契约由应用在内部维护");
    expect(markup).not.toContain("查看最终组合提示词");
    expect(markup).not.toContain("最终拼接");
    expect(markup).toContain("受保护专有名词");
    const polishSettings = markup.slice(
      markup.indexOf('data-task-kind="polish"'),
      markup.indexOf('data-task-kind="organization"')
    );
    expect(polishSettings).toContain("润色程度");
    expect(polishSettings).toContain("保留短句节奏");
    expect(polishSettings).toContain("受保护专有名词");
    expect(markup).toContain("本地语义检索");
    expect(markup).toContain("启用混合检索");
    expect(markup).toContain('value="embeddinggemma"');
    expect(markup).toContain("10 / 12");
    expect(markup).toContain("2 篇尚未建立");
    expect(markup).toContain("2/100");
    expect(markup).toContain("词表只留在本机");
    expect(markup).toContain("Google");
    expect(markup).toContain("Anthropic");
    expect(markup).toContain("高级控制");
    expect(markup).toContain("推理强度");
    expect(markup).toContain("输出详略度");
    expect(markup).toMatch(/value="medium" selected=""/);
    expect(markup).toMatch(/value="low" selected=""/);
    expect(markup).not.toContain(">Gemini<");
    expect(markup).not.toContain(">Claude<");
  });

  it("curates text model suggestions and preserves a previously selected old model ID", () => {
    const markup = renderToStaticMarkup(
      <AiSettingsDialog
        settings={{
          baseUrl: "http://127.0.0.1:11434",
          titleProvider: "openai",
          titleModel: "gpt-5-mini",
          polishProvider: "ollama",
          polishModel: "careful-polish:9b",
          organizationProvider: "ollama",
          organizationModel: "fast-title:4b",
          titleControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          polishControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          organizationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          embeddingModel: "",
          semanticSearchEnabled: false,
          polishStrength: "light",
          taskInstructions: {
            title: "标题指令",
            polish: "润色指令",
            organization: "整理指令"
          },
          protectedTerms: ""
        }}
        models={models}
        cloudModels={{
          openai: [
            { name: "gpt-5-mini", displayName: "GPT-5 mini" },
            { name: "gpt-4-0613", displayName: null },
            { name: "text-embedding-3-large", displayName: null },
            { name: "future-text-model", displayName: null }
          ],
          gemini: [],
          claude: []
        }}
        cloudCredentials={{ openai: true, gemini: false, claude: false }}
        cloudCredentialsLoading={false}
        cloudBusyProvider={null}
        cloudErrors={{}}
        connectionState="connected"
        error={null}
        embeddingIndexStatus={null}
        embeddingIndexLoading={false}
        embeddingIndexBusy={false}
        embeddingIndexError={null}
        onBaseUrlChange={() => undefined}
        onTitleProviderChange={() => undefined}
        onTitleModelChange={() => undefined}
        onPolishProviderChange={() => undefined}
        onPolishModelChange={() => undefined}
        onOrganizationProviderChange={() => undefined}
        onOrganizationModelChange={() => undefined}
        onGenerationControlsChange={() => undefined}
        onEmbeddingModelChange={() => undefined}
        onSemanticSearchEnabledChange={() => undefined}
        onPolishStrengthChange={() => undefined}
        onTaskInstructionChange={() => undefined}
        onProtectedTermsChange={() => undefined}
        onRefresh={() => undefined}
        onRefreshCloudModels={() => undefined}
        onSaveCloudCredential={async () => true}
        onDeleteCloudCredential={async () => true}
        onRefreshEmbeddingIndex={() => undefined}
        onRebuildEmbeddingIndex={() => undefined}
        onDeleteEmbeddingIndex={() => undefined}
        onClose={() => undefined}
      />
    );

    expect(markup).toContain('value="gpt-5-mini"');
    expect(markup).toContain("future-text-model");
    expect(markup).not.toContain("gpt-4-0613");
    expect(markup).not.toContain("text-embedding-3-large");
  });

  it("lists local models without inserting a model recommendation", () => {
    const markup = renderToStaticMarkup(
      <AiSettingsDialog
        settings={{
          baseUrl: "http://127.0.0.1:11434",
          titleProvider: "ollama",
          titleModel: "example-text:small",
          polishProvider: "ollama",
          polishModel: "example-text:medium",
          organizationProvider: "ollama",
          organizationModel: "example-text:small",
          titleControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          polishControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          organizationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          embeddingModel: "",
          semanticSearchEnabled: false,
          polishStrength: "light",
          taskInstructions: {
            title: "标题指令",
            polish: "润色指令",
            organization: "整理指令"
          },
          protectedTerms: ""
        }}
        models={[
          ...models,
          { ...models[0], name: "example-text:small" },
          { ...models[1], name: "example-text:medium" }
        ]}
        cloudModels={{ openai: [], gemini: [], claude: [] }}
        cloudCredentials={{ openai: false, gemini: false, claude: false }}
        cloudCredentialsLoading={false}
        cloudBusyProvider={null}
        cloudErrors={{}}
        connectionState="connected"
        error={null}
        embeddingIndexStatus={null}
        embeddingIndexLoading={false}
        embeddingIndexBusy={false}
        embeddingIndexError={null}
        onBaseUrlChange={() => undefined}
        onTitleProviderChange={() => undefined}
        onTitleModelChange={() => undefined}
        onPolishProviderChange={() => undefined}
        onPolishModelChange={() => undefined}
        onOrganizationProviderChange={() => undefined}
        onOrganizationModelChange={() => undefined}
        onGenerationControlsChange={() => undefined}
        onEmbeddingModelChange={() => undefined}
        onSemanticSearchEnabledChange={() => undefined}
        onPolishStrengthChange={() => undefined}
        onTaskInstructionChange={() => undefined}
        onProtectedTermsChange={() => undefined}
        onRefresh={() => undefined}
        onRefreshCloudModels={() => undefined}
        onSaveCloudCredential={async () => true}
        onDeleteCloudCredential={async () => true}
        onRefreshEmbeddingIndex={() => undefined}
        onRebuildEmbeddingIndex={() => undefined}
        onDeleteEmbeddingIndex={() => undefined}
        onClose={() => undefined}
      />
    );

    expect(markup).toContain("example-text:small");
    expect(markup).toContain("example-text:medium");
    expect(markup).not.toContain("本机实测建议");
  });
});
