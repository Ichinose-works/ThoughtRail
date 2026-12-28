import { useState, type CSSProperties } from "react";
import {
  DEFAULT_EDITOR_DISPLAY_PREFERENCES,
  EDITOR_FONT_FAMILIES,
  EDITOR_FONT_SCALE_OPTIONS,
  TITLE_FONT_SIZES,
  QUICK_TOOLBAR_ITEMS,
  customImagePreviewPercent,
  editorDisplayCssVariables,
  type EditorDisplayPreferences,
  type EditorFontFamily,
  type TitleFontFamily
} from "../utils/editorDisplayPreferences";
import type { ThemePreferences } from "../utils/themePreferences";
import { DialogPresentation } from "./DialogPresentation";
import { ThemeSettings } from "./ThemeSettings";
import { LocalFontPicker } from "./LocalFontPicker";
import { AppIconSettings } from "./AppIconSettings";
import { COMPACT_IMAGE_HEIGHT, DEFAULT_IMAGE_HEIGHT_PERCENT, MIN_IMAGE_HEIGHT_PERCENT, TALL_IMAGE_HEIGHT } from "../utils/imageDimensions";
import { EDITOR_BOLD_STYLE, editorHeadingStyle } from "../utils/editorTypography";
import { Icon } from "./Icon";
import { SettingsGroup, ToggleRow } from "./SettingsRows";

/** Lets the stylesheet colour the part of the track up to the thumb. */
const rangeFill = (value: number, min: number, max: number) =>
  ({ "--range-fill": `${(value - min) / (max - min) * 100}%` }) as CSSProperties;

interface EditorDisplayDialogProps {
  preferences: EditorDisplayPreferences;
  themePreferences: ThemePreferences;
  onChange: (preferences: EditorDisplayPreferences) => void;
  onThemeChange: (preferences: ThemePreferences) => void;
  onClose: () => void;
  embedded?: boolean;
  onReassignFolderColors?: () => void;
}
export function EditorDisplayDialog({
  preferences,
  themePreferences,
  onChange,
  onThemeChange,
  onClose,
  onReassignFolderColors,
  embedded = false
}: EditorDisplayDialogProps) {
  const [colorNotice, setColorNotice] = useState<string | null>(null);
  const customImageHeight = customImagePreviewPercent(preferences);
  const scaleIndex = EDITOR_FONT_SCALE_OPTIONS.findIndex(
    (value) => Math.abs(value - preferences.fontScale) < 0.001
  );
  const safeScaleIndex = Math.max(0, scaleIndex);
  const decreaseAvailable = safeScaleIndex > 0;
  const increaseAvailable = safeScaleIndex < EDITOR_FONT_SCALE_OPTIONS.length - 1;
  const previewStyle = editorDisplayCssVariables(preferences) as CSSProperties;

  const changeScale = (index: number) => {
    const fontScale = EDITOR_FONT_SCALE_OPTIONS[index];
    if (fontScale === undefined) return;
    onChange({ ...preferences, fontScale });
  };

  return (
    <DialogPresentation embedded={embedded} onClose={onClose}>
      <section
        className={`vault-dialog editor-display-dialog${embedded ? " settings-embedded-dialog" : ""}`}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : "true"}
        aria-labelledby="editor-display-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">更改即时生效；主题颜色在点「应用主题」后生效</span>
            <h2 id="editor-display-title">编辑与显示</h2>
          </div>
          <button type="button" className="dialog-close" aria-label={embedded ? "返回设置首页" : "关闭正文显示设置"} onClick={onClose}><Icon name={embedded ? "chevronLeft" : "close"} size={18} /></button>
        </header>
        <div className="vault-dialog__body editor-display-body">
          <SettingsGroup title="正文">
            <section className="editor-display-setting">
              <div>
                <strong>正文字号</strong>
                <span>只缩放正文，不放大目录、工具栏或弹窗。</span>
              </div>
              <div className="editor-font-scale" role="group" aria-label="调整正文字号">
                <button
                  type="button"
                  aria-label="缩小正文字号"
                  disabled={!decreaseAvailable}
                  onClick={() => changeScale(safeScaleIndex - 1)}
                >
                  −
                </button>
                <output aria-label="当前正文字号">{Math.round(preferences.fontScale * 100)}%</output>
                <button
                  type="button"
                  aria-label="放大正文字号"
                  disabled={!increaseAvailable}
                  onClick={() => changeScale(safeScaleIndex + 1)}
                >
                  ＋
                </button>
              </div>
            </section>
            <section className="editor-display-setting">
              <div>
                <strong>正文字体</strong>
                <span>单篇与一图流使用相同正文排版；注释与引号继承正文。</span>
              </div>
              <label className="editor-font-family-picker">
                <span>字体方案</span>
                <select
                  value={preferences.fontFamily}
                  onChange={(event) => onChange({
                    ...preferences,
                    fontFamily: event.target.value as EditorFontFamily
                  })}
                >
                  {EDITOR_FONT_FAMILIES.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <small>
                  {EDITOR_FONT_FAMILIES.find((option) => option.value === preferences.fontFamily)
                    ?.description}
                </small>
              </label>
            </section>
            {preferences.fontFamily === "custom" && <LocalFontPicker value={preferences.customFontName ?? ""}
              onChange={customFontName => onChange({ ...preferences, customFontName })} />}
            <section className="editor-display-setting">
              <div><strong>行高倍率</strong><span>按当前正文行高调整，100% 保持默认排版。</span></div>
              <label className="editor-spacing-control">
                <input type="range" style={rangeFill(preferences.lineHeightScale ?? 1, 0.8, 1.6)} aria-label="正文行高倍率" min="0.8" max="1.6" step="0.05"
                  value={preferences.lineHeightScale ?? 1}
                  onChange={event => onChange({ ...preferences, lineHeightScale: Number(event.target.value) })} />
                <output>{Math.round((preferences.lineHeightScale ?? 1) * 100)}%</output>
              </label>
            </section>
            <section className="editor-display-setting">
              <div><strong>字符间距</strong><span>随正文字号缩放；0 em 保持默认间距。</span></div>
              <label className="editor-spacing-control">
                <input type="range" style={rangeFill(preferences.letterSpacing ?? 0, -0.04, 0.2)} aria-label="正文字符间距" min="-0.04" max="0.2" step="0.01"
                  value={preferences.letterSpacing ?? 0}
                  onChange={event => onChange({ ...preferences, letterSpacing: Number(event.target.value) })} />
                <output>{(preferences.letterSpacing ?? 0).toFixed(2)} em</output>
              </label>
            </section>
            <section className="editor-display-preview" style={previewStyle} aria-label="正文显示预览">
              <span>预览</span>
              <p>快速记下一段中文、かな交じりの日本語，以及 ThoughtRail 123。</p>
              <p><strong style={EDITOR_BOLD_STYLE}>粗体对照：中文、ABC 123，— − + ±。</strong></p>
              <p className="editor-preview-heading" style={editorHeadingStyle(3)}>###标题层级预览</p>
            </section>
          </SettingsGroup>
          <SettingsGroup title="稿名">
            <section className="editor-display-setting manuscript-title-setting" style={previewStyle} aria-label="单篇稿名样式">
              <div>
                <strong>单篇稿名</strong>
                <span>稿名和原位改名使用同一种样式。</span>
                <p className="manuscript-title-preview" aria-label="稿名预览">雨停以后</p>
              </div>
              <div className="manuscript-title-controls">
                <label className="editor-font-family-picker"><span>稿名字体</span>
                  <select value={preferences.titleFontFamily ?? "serif"} onChange={event =>
                    onChange({ ...preferences, titleFontFamily: event.target.value as TitleFontFamily })}>
                    <option value="serif">宋体（默认）</option>
                    <option value="system">系统无衬线</option>
                    <option value="body">跟随正文字体</option>
                    <option value="custom">自定义本机字体</option>
                  </select>
                </label>
                <label className="editor-font-family-picker"><span>稿名字号</span>
                  <select value={preferences.titleFontSize ?? "auto"} onChange={event =>
                    onChange({ ...preferences, titleFontSize: TITLE_FONT_SIZES.find(size => size === Number(event.target.value)) ?? "auto" })}>
                    <option value="auto">随窗宽（默认）</option>
                    {TITLE_FONT_SIZES.map(size => <option key={size} value={size}>{size} px</option>)}
                  </select>
                </label>
                <label className="manuscript-title-divider"><input type="checkbox" checked={preferences.titleDividerVisible !== false}
                  onChange={event => onChange({ ...preferences, titleDividerVisible: event.target.checked })} />显示题下线</label>
              </div>
              {preferences.titleFontFamily === "custom" && <LocalFontPicker scope="稿名" value={preferences.titleCustomFontName ?? ""}
                onChange={titleCustomFontName => onChange({ ...preferences, titleCustomFontName })} />}
            </section>
          </SettingsGroup>
          <SettingsGroup title="主题与颜色">
            <ThemeSettings preferences={themePreferences} onChange={onThemeChange} />
            {onReassignFolderColors && <section className="editor-display-setting">
              <div><strong>文件夹颜色</strong><span>重新安排当前库普通及总集子文件夹颜色；日常操作继续保留已分配颜色。</span>
                {colorNotice && <span role="status">{colorNotice}</span>}</div>
              <button type="button" onClick={() => { try { onReassignFolderColors(); setColorNotice("文件夹颜色已重新分配并保存。"); }
                catch (error) { setColorNotice(`颜色未能保存：${String(error)}`); } }}>重新分配文件夹颜色</button>
            </section>}
          </SettingsGroup>
          <SettingsGroup title="图片">
            <section className="editor-display-setting">
              <div><strong>图片预览限高</strong><span>紧凑缩略图的横图高 {COMPACT_IMAGE_HEIGHT} 像素；竖图以宽 {COMPACT_IMAGE_HEIGHT} 像素为准，最高 {TALL_IMAGE_HEIGHT} 像素。矮窗口随可见高度缩小。用 + − 调过的图片按所设宽度显示。双击可查看原图。</span></div>
              <label>
                <select aria-label="图片预览方式" value={customImageHeight === undefined ? "compact" : "percent"}
                  onChange={event => onChange({ ...preferences, imagePreviewHeightMode: event.target.value === "percent" ? "percent" : "compact" })}>
                  <option value="compact">紧凑缩略图</option>
                  <option value="percent">自定编辑区占比</option>
                </select>
              </label>
              {customImageHeight !== undefined &&
              <label className="editor-spacing-control">
                <input type="range" style={rangeFill(customImageHeight, MIN_IMAGE_HEIGHT_PERCENT, 100)} aria-label="图片预览限高" min={MIN_IMAGE_HEIGHT_PERCENT} max="100" step="1"
                  value={customImageHeight}
                  onChange={event => onChange({ ...preferences, imagePreviewHeightPercent: Number(event.target.value) })} />
                <output>{customImageHeight}%</output>
              </label>}
            </section>
          </SettingsGroup>
          <SettingsGroup title="编辑辅助">
            <ToggleRow label="显示字数统计" checked={preferences.wordCountVisible !== false}
              hint="位于编辑区右下角。保存异常和临时文档路径不受影响。"
              onToggle={() => onChange({ ...preferences, wordCountVisible: preferences.wordCountVisible === false })} />
            <ToggleRow label="高亮与选区相同的文字" checked={preferences.highlightMatchingSelection === true}
              hint="查找结果的高亮与括号匹配不受此设置影响。"
              onToggle={() => onChange({ ...preferences, highlightMatchingSelection: !preferences.highlightMatchingSelection })} />
            <ToggleRow label="启用正文自动补全" checked={preferences.autoCompletion !== false}
              hint="符号配对、选区包裹和换行后的列表延续；不影响脚注、格式快捷键或输入法候选。"
              onToggle={() => onChange({ ...preferences, autoCompletion: preferences.autoCompletion === false })} />
          </SettingsGroup>
          <SettingsGroup title="快速记录">
            <section className="editor-display-setting editor-display-setting--quick">
              <div>
                <strong>快速记录模式</strong>
                <span>分别控制左上角的小标题与工具栏下方分隔线。</span>
              </div>
              <div className="editor-quick-options" role="group" aria-label="快速记录模式显示选项">
                <label>
                  <input
                    type="checkbox"
                    checked={preferences.quickIdeaTitleVisible}
                    onChange={(event) => onChange({
                      ...preferences,
                      quickIdeaTitleVisible: event.target.checked
                    })}
                  />
                  <span>显示小标题</span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={preferences.quickIdeaTopDividerVisible}
                    onChange={(event) => onChange({
                      ...preferences,
                      quickIdeaTopDividerVisible: event.target.checked
                    })}
                  />
                  <span>显示顶部分隔线</span>
                </label>
              </div>
            </section>
            <section className="editor-display-setting editor-display-setting--quick">
              <div><strong>快速记录工具栏</strong><span>仅控制快速记录模式中的显示。设置、返回标准视图与必要异常反馈始终保留。</span></div>
              <div className="editor-quick-options" role="group" aria-label="快速记录工具栏项目">
                {QUICK_TOOLBAR_ITEMS.map(({ id, label }) => <label key={id}>
                  <input type="checkbox" checked={!preferences.quickToolbarHidden?.includes(id)} onChange={(event) => onChange({
                    ...preferences,
                    quickToolbarHidden: event.target.checked ? (preferences.quickToolbarHidden ?? []).filter((item) => item !== id)
                      : [...(preferences.quickToolbarHidden ?? []), id]
                  })} /><span>{label}</span>
                </label>)}
                <button type="button" onClick={() => onChange({ ...preferences, quickToolbarHidden: DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden })}>恢复工具栏默认</button>
              </div>
            </section>
          </SettingsGroup>
          <SettingsGroup title="应用图标">
            <AppIconSettings />
          </SettingsGroup>
        </div>
        <footer className="vault-dialog__footer editor-display-footer">
          <button
            type="button"
            disabled={
              preferences.fontScale === DEFAULT_EDITOR_DISPLAY_PREFERENCES.fontScale &&
              (preferences.lineHeightScale ?? 1) === 1 && (preferences.letterSpacing ?? 0) === 0 &&
              (preferences.imagePreviewHeightPercent ?? DEFAULT_IMAGE_HEIGHT_PERCENT) === DEFAULT_IMAGE_HEIGHT_PERCENT &&
              customImageHeight === undefined &&
              preferences.fontFamily === DEFAULT_EDITOR_DISPLAY_PREFERENCES.fontFamily &&
              !(preferences.customFontName ?? "") && QUICK_TOOLBAR_ITEMS.every(({ id }) =>
                Boolean(preferences.quickToolbarHidden?.includes(id)) === DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden?.includes(id)) &&
              (preferences.titleFontFamily ?? "serif") === "serif" && !preferences.titleCustomFontName &&
              (preferences.titleFontSize ?? "auto") === "auto" && preferences.titleDividerVisible !== false &&
              preferences.highlightMatchingSelection !== true && preferences.wordCountVisible !== false &&
              preferences.quickIdeaTitleVisible === DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickIdeaTitleVisible &&
              preferences.quickIdeaTopDividerVisible === DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickIdeaTopDividerVisible
            }
            onClick={() => onChange({
              ...preferences,
              fontScale: DEFAULT_EDITOR_DISPLAY_PREFERENCES.fontScale,
              lineHeightScale: 1,
              imagePreviewHeightPercent: DEFAULT_IMAGE_HEIGHT_PERCENT,
              imagePreviewHeightMode: "compact",
              letterSpacing: 0,
              fontFamily: DEFAULT_EDITOR_DISPLAY_PREFERENCES.fontFamily,
              customFontName: "",
              titleFontFamily: DEFAULT_EDITOR_DISPLAY_PREFERENCES.titleFontFamily,
              titleCustomFontName: "",
              titleFontSize: DEFAULT_EDITOR_DISPLAY_PREFERENCES.titleFontSize,
              titleDividerVisible: true,
              quickToolbarHidden: DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden,
              highlightMatchingSelection: false,
              wordCountVisible: true,
              quickIdeaTitleVisible: DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickIdeaTitleVisible,
              quickIdeaTopDividerVisible: DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickIdeaTopDividerVisible
            })}
          >
            恢复显示默认
          </button>
          {!embedded && <button type="button" className="primary-dialog-action" onClick={onClose}>完成</button>}
        </footer>
      </section>
    </DialogPresentation>
  );
}
