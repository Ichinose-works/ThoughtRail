import { measuredInvoke as invoke } from "./diagnostics";
import type {
  AiGenerationControls,
  AiPromptSnapshot,
  AiProvider,
  AiProviderModel,
  CloudAiProvider,
  CloudCredentialStatus,
  OllamaModel,
  OrganizationProposal,
  PolishProposal,
  PolishStrength,
  ThoughtDocument,
  TitleCandidate
} from "../types";

export interface AiDocumentSource {
  libraryId: string;
  documentId: string;
  selectionStart?: number;
}

export async function listOllamaModels(baseUrl: string): Promise<OllamaModel[]> {
  return invoke<OllamaModel[]>("list_ollama_models", { input: { baseUrl } });
}

export async function listCloudAiModels(provider: CloudAiProvider): Promise<AiProviderModel[]> {
  return invoke<AiProviderModel[]>("list_cloud_ai_models", { input: { provider } });
}

export async function listCloudCredentialStatuses(): Promise<CloudCredentialStatus[]> {
  return invoke<CloudCredentialStatus[]>("list_cloud_ai_credential_statuses");
}

export async function saveCloudCredential(
  provider: CloudAiProvider,
  apiKey: string
): Promise<CloudCredentialStatus> {
  return invoke<CloudCredentialStatus>("save_cloud_ai_credential", {
    input: { provider, apiKey }
  });
}

export async function deleteCloudCredential(
  provider: CloudAiProvider
): Promise<CloudCredentialStatus> {
  return invoke<CloudCredentialStatus>("delete_cloud_ai_credential", {
    input: { provider }
  });
}

export async function generateAiTitle(
  taskId: string,
  source: AiDocumentSource,
  provider: AiProvider,
  baseUrl: string,
  model: string,
  body: string,
  controls: AiGenerationControls,
  promptSnapshot: AiPromptSnapshot,
  queueAttempt?: number,
  proposalLibrary?: string
): Promise<TitleCandidate> {
  return invoke<TitleCandidate>("generate_document_title", {
    input: { taskId, source, provider, baseUrl, model, body, controls, ...promptSnapshot, ...(proposalLibrary ? { proposalLibrary } : {}), ...(queueAttempt ? { queueAttempt } : {}) }
  });
}

export async function generateAiPolish(
  taskId: string,
  source: AiDocumentSource,
  provider: AiProvider,
  baseUrl: string,
  model: string,
  text: string,
  strength: PolishStrength,
  controls: AiGenerationControls,
  promptSnapshot: AiPromptSnapshot,
  queueAttempt?: number
): Promise<PolishProposal> {
  return invoke<PolishProposal>("generate_polish_proposal", {
    input: { taskId, source, provider, baseUrl, model, text, selectionStart: source.selectionStart ?? 0, strength, controls, ...promptSnapshot, ...(queueAttempt ? { queueAttempt } : {}) }
  });
}

export async function generateAiOrganization(
  taskId: string,
  source: AiDocumentSource,
  provider: AiProvider,
  baseUrl: string,
  model: string,
  document: ThoughtDocument,
  controls: AiGenerationControls,
  promptSnapshot: AiPromptSnapshot,
  queueAttempt?: number
): Promise<OrganizationProposal> {
  return invoke<OrganizationProposal>("generate_organization_proposal", {
    input: {
      taskId,
      source,
      ...(queueAttempt ? { queueAttempt } : {}),
      provider,
      baseUrl,
      model,
      body: document.body,
      controls,
      ...promptSnapshot
    }
  });
}

export async function cancelAiTask(taskId: string): Promise<boolean> {
  return invoke<boolean>("cancel_ai_task", { input: { taskId } });
}

export async function validateLocalPolishProtectedTerms(
  original: string,
  revised: string,
  terms: string[]
): Promise<void> {
  return invoke<void>("validate_polish_protected_terms", {
    input: { original, revised, terms }
  });
}
