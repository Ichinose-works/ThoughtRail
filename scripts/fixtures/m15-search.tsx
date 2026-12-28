import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { FlowSearchPanel } from "../../src/components/FlowSearchPanel";
import { Sidebar } from "../../src/components/Sidebar";
import { dispatchEditorSearchRequest, EDITOR_SEARCH_EVENT } from "../../src/utils/editorSearch";
import { buildMockDocuments } from "../../src/data/mock";
import { THEME_PRESETS, themeCssVariables } from "../../src/utils/themePreferences";
import { filterDocumentsForView, type DocumentSearchFields, type DocumentSearchMatch } from "../../src/utils/library";
import type { EditorRevealRequest } from "../../src/types";
import { DocumentTitleDisplayPreference } from "../../src/hooks/useDocumentTitleDisplay";
import { useTitleDrafts } from "../../src/hooks/useTitleDrafts";
import { documentDisplayTitle } from "../../src/utils/documentDisplayTitle";
import { DocumentTabs } from "../../src/components/DocumentTabs";
const initial = buildMockDocuments(2).map((doc, index) => ({ ...doc, folderId: "inbox", title: `搜索样本${index}`, body: "cat xx cat cat yy cat" }));
function Fixture() {
  const [docs, setDocs] = useState(initial), [mode, setMode] = useState("single"), [active, setActive] = useState(initial[0].id);
  const [open, setOpen] = useState(false), [replace, setReplace] = useState(true);
  const [query, setQuery] = useState(""), [fields, setFields] = useState<DocumentSearchFields>("all"), [whole, setWhole] = useState(false);
  const [fuzzy, setFuzzy] = useState(false);
  const [reveal, setReveal] = useState<EditorRevealRequest | null>(null);
  const [titleProbe, setTitleProbe] = useState(false), [showDraftTitles, setShowDraftTitles] = useState(false);
  const titles = useTitleDrafts(async (id, title) => setDocs(current => current.map(doc =>
    doc.id === id ? { ...doc, title, proposedTitle: null, titleOrigin: "manual", titleLocked: true } : doc)));
  const editTitle = (id: string) => titles.start(id, documentDisplayTitle(docs.find(doc => doc.id === id)!, showDraftTitles));
  const revealId = useRef(0);
  const preview = (id: string, match?: DocumentSearchMatch) => {
    setActive(id);
    setReveal(match?.documentStart != null && match.documentEnd != null ? {
      documentId: id, anchor: match.documentStart, head: match.documentEnd, sourceBody: match.sourceBody, requestId: ++revealId.current
    } : null);
  };
  useEffect(() => { const show = () => { if (mode === "flow") setOpen(true); }; window.addEventListener(EDITOR_SEARCH_EVENT, show); return () => window.removeEventListener(EDITOR_SEARCH_EVENT, show); }, [mode]);
  const update = (id: string, body: string) => setDocs(current => current.map(doc => doc.id === id ? { ...doc, body } : doc));
  Object.assign(window, { searchProbe: {
    layout: () => { setMode("single"); setDocs(buildMockDocuments(12).map((doc,i)=>({...doc,folderId:"inbox",title:`搜索结果 ${i}`,body:"前置中文".repeat(20)+"命中词 后续内容"}))); setWhole(true); setQuery("命中词"); },
    theme: (id:string) => { for(const [key,value] of Object.entries(themeCssVariables(THEME_PRESETS.find(theme=>theme.id===id)!.colors))) (document.querySelector('.app-shell') as HTMLElement).style.setProperty(key,value); },
    longText: () => { setMode("single"); setQuery(""); setDocs(initial.map(doc=>({...doc,body:Array.from({length:180},(_,i)=>`第 ${i} 行：普通光标与视口检查 abcdefghijklmnop`).join("\n")}))); setActive(initial[0].id); },
    syntax: (mode:string,body:string) => {setOpen(false);setMode(mode);setQuery("");setDocs(initial.map(doc=>({...doc,body})));setActive(initial[0].id);},
    reset: (mode: string) => { setOpen(false); setMode(mode); setDocs(initial); setActive(initial[0].id); },
    occurrences: (mode: string, wholeLibrary: boolean) => {
      setOpen(false); setMode(mode); setDocs(initial); setActive(initial[1].id);
      setReveal(null); setFields("body"); setWhole(wholeLibrary); setQuery("cat");
    },
    windowsText: () => {
      setMode("single"); setOpen(false); setReveal(null); setFields("all"); setWhole(true); setQuery("针");
      setDocs(initial.map(doc => ({ ...doc, title: "针线笔记", body: "🙂针\r\n第二针\r\n第三针。" })));
      setActive(initial[1].id);
    },
    titleSample: (mode: string) => {
      setTitleProbe(true); setShowDraftTitles(true); setQuery(""); setWhole(false); setMode(mode); setReveal(null);
      setDocs(initial.map(doc => ({ ...doc, title: "无标题 29", proposedTitle: "窗外的雨", titleOrigin: "temporary", titleLocked: false })));
      setActive(initial[0].id);
    },
    showDraftTitles: setShowDraftTitles,
    view: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!),
    open: () => dispatchEditorSearchRequest("replace"), docs: () => docs,
    external: () => update(active, "external cat cat"),
    snippet: () => { update(initial[0].id, "前置中文非常长".repeat(20) + "命中词" + "后文".repeat(20)); setWhole(true); setQuery("命中词"); }
  } });
  return <DocumentTitleDisplayPreference.Provider value={showDraftTitles}><div className="app-shell">
    <Sidebar libraryName="验收库" onCreateDocumentInFolder={id=>Object.assign(window,{createdFolder:id})} documents={docs} folders={[{ id: "inbox", name: "未整理", parentId: null, rank: "a0", accent: "#df7c20", sortMode: "manual" }]}
      activeFolderId="inbox" activeDocumentId={active} previewGuideHeld={false} onFolderChange={() => {}} onPreview={preview} onPin={setActive} onPeek={() => {}}
      query={query} onQueryChange={setQuery} searchFields={fields} onSearchFieldsChange={setFields} searchWholeLibrary={whole} onSearchWholeLibraryChange={setWhole}
      fuzzySearchEnabled={fuzzy} onFuzzySearchChange={setFuzzy}
      showDraftTitles={showDraftTitles} visibleDocuments={filterDocumentsForView(docs, "all", query, undefined, [], fields, showDraftTitles)} />
    <section className="workspace">
    {titleProbe && <DocumentTabs documentMap={new Map(docs.map(doc => [doc.id, doc]))} activeId={active}
      previewId={active} pinnedIds={[]} onActivate={setActive} onClosePinned={() => {}} />}
    {mode === "flow" ? <FlowView documents={docs} viewKey="search-test" activeDocumentId={active} onActivate={setActive} onChange={update} searchRevealRequest={reveal}
      titleEditing={titles} onEditTitle={editTitle}
      searchPanel={<FlowSearchPanel open={open} replaceExpanded={replace} documents={docs} activeDocumentId={active} selectedDocumentIds={[]}
        onClose={() => setOpen(false)} onReplaceExpandedChange={setReplace} onReveal={match => {
          const view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
          view.dispatch({ selection: { anchor: match.anchor, head: match.head } });
        }} onReplaceAll={async replacements => {
          setDocs(current => current.map(doc => { const plan = replacements.find(item => item.documentId === doc.id); return plan ? { ...doc, body: plan.newBody } : doc; }));
          return true;
        }} />}/>
      : <SingleDocumentView document={docs.find(doc => doc.id === active)!} quickMode={mode === "quick"} onChange={update}
        revealRequest={reveal} titleEditor={titles.editorProps(active)} onEditTitle={editTitle} />}
    </section>
  </div></DocumentTitleDisplayPreference.Provider>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
