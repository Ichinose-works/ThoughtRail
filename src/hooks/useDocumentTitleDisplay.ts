import { createContext, useContext } from "react";
import { documentDisplayTitle } from "../utils/documentDisplayTitle";

export const DocumentTitleDisplayPreference = createContext(false);
type NamedDocument = Parameters<typeof documentDisplayTitle>[0];
const formalName = (document: NamedDocument) => documentDisplayTitle(document);
const withProposal = (document: NamedDocument) => documentDisplayTitle(document, true);

export function useDocumentTitleDisplay() {
  return useContext(DocumentTitleDisplayPreference) ? withProposal : formalName;
}
