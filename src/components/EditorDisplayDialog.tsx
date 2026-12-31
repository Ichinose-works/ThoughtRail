import { useState, type CSSProperties } from "react";
import {
  DEFAULT_EDITOR_DISPLAY_PREFERENCES,
  EDITOR_FONT_FAMILIES,
  EDITOR_FONT_SCALE_OPTIONS,
  TITLE_FONT_SIZES,
  customImagePreviewPercent,
  editorDisplayCssVariables,
  type EditorDisplayPreferences,
  type EditorFontFamily,
  type TitleFontFamily
} from "../utils/editorDisplayPreferences";
import type { ThemePreferences } from "../utils/themePreferences";
import type { Backdrop } from "../hooks/useBackdrop";
import { DialogPresentation } from "./DialogPresentation";
import { ThemeSettings } from "./ThemeSettings";
import { BackdropSettings } from "./BackdropSettings";
import { LocalFontPicker } from "./LocalFontPicker";
import { AppIconSettings } from "./AppIconSettings";
import { COMPACT_IMAGE_HEIGHT, DEFAULT_IMAGE_HEIGHT_PERCENT, MIN_IMAGE_HEIGHT_PERCENT, TALL_IMAGE_HEIGHT } from "../utils/imageDimensions";
import { EDITOR_BOLD_STYLE, editorHeadingStyle } from "../utils/editorTypography";
import { Icon } from "./Icon";
import { SettingsGroup, ToggleRow, rangeFill } from "./SettingsRows";
import { LanguageSetting } from "./LanguageSetting";

interface EditorDisplayDialogProps {
  preferences: EditorDisplayPreferences;
  themePreferences: ThemePreferences;
  onChange: (preferences: EditorDisplayPreferences) => void;
  onThemeChange: (preferences: ThemePreferences) => void;
  backdrop?: Backdrop;
  onClose: () => void;
  embedded?: boolean;
  onReassignFolderColors?: () => void;
}
export function EditorDisplayDialog({
  preferences,
  themePreferences,
  onChange,
  onThemeChange,
  backdrop,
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
            <h2 id="editor-display-title">外观</h2>
          </div>
          <button type="button" className={`dialog-close${embedded ? " is-back" : ""}`} aria-label={embedded ? "返回设置首页" : "关闭正文显示设置"} onClick={onClose}><Icon name={embedded ? "chevronLeft" : "close"} size={18} /></button>
        </header>
        <div className="vault-dialog__body editor-display-body">
          <SettingsGroup title="语言（Language）"><LanguageSetting /></SettingsGroup>
          <SettingsGroup title="主题">
            {backdrop ? <BackdropSettings backdrop={backdrop} colors={themePreferences} onColorsChange={onThemeChange} />
              : <ThemeSettings preferences={themePreferences} onChange={onThemeChange} />}
            {onReassignFolderColors && <section className="editor-display-setting">
              <div><strong>文件夹颜色</strong>{colorNotice && <span role="status">{colorNotice}</span>}</div>
              <button type="button" onClick={() => { try { onReassignFolderColors(); setColorNotice("已重新分配"); }
                catch (error) { setColorNotice(`颜色未能保存：${String(error)}`); } }}>重新分配</button>
            </section>}
          </SettingsGroup>
          <SettingsGroup title="正文">
            <section className="editor-display-setting">
              <div>
                <strong>正文字号</strong>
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
              </div>
              <label className="editor-font-family-picker">
                <select aria-label="正文字体方案"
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
              </label>
            </section>
            {preferences.fontFamily === "custom" && <LocalFontPicker value={preferences.customFontName ?? ""}
              onChange={customFontName => onChange({ ...preferences, customFontName })} />}
            <section className="editor-display-setting">
              <div><strong>行高</strong></div>
              <label className="editor-spacing-control">
                <input type="range" style={rangeFill(preferences.lineHeightScale ?? 1, 0.8, 1.6)} aria-label="正文行高倍率" min="0.8" max="1.6" step="0.05"
                  value={preferences.lineHeightScale ?? 1}
                  onChange={event => onChange({ ...preferences, lineHeightScale: Number(event.target.value) })} />
                <output>{Math.round((preferences.lineHeightScale ?? 1) * 100)}%</output>
              </label>
            </section>
            <section className="editor-display-setting">
              <div><strong>字距</strong></div>
              <label className="editor-spacing-control">
                <input type="range" style={rangeFill(preferences.letterSpacing ?? 0, -0.04, 0.2)} aria-label="正文字符间距" min="-0.04" max="0.2" step="0.01"
                  value={preferences.letterSpacing ?? 0}
                  onChange={event => onChange({ ...preferences, letterSpacing: Number(event.target.value) })} />
                <output>{(preferences.letterSpacing ?? 0).toFixed(2)} em</output>
              </label>
            </section>
            <section className="editor-display-preview" style={previewStyle} aria-label="正文显示预览">
              <p>快速记下一段中文、かな交じりの日本語，以及 ThoughtRail 123。</p>
              <p><strong style={EDITOR_BOLD_STYLE}>粗体对照：中文、ABC 123，— − + ±。</strong></p>
              <p className="editor-preview-heading" style={editorHeadingStyle(3)}>### 标题层级预览</p>
            </section>
          </SettingsGroup>
          <SettingsGroup title="稿名">
            <section className="editor-display-setting manuscript-title-setting" style={previewStyle} aria-label="单篇稿名样式">
              <div>
                <p className="manuscript-title-preview" aria-label="稿名预览">雨停以后</p>
              </div>
              <div className="manuscript-title-controls">
                <label className="editor-font-family-picker"><span>字体</span>
                  <select value={preferences.titleFontFamily ?? "serif"} onChange={event =>
                    onChange({ ...preferences, titleFontFamily: event.target.value as TitleFontFamily })}>
                    <option value="serif">宋体（默认）</option>
                    <option value="system">系统无衬线</option>
                    <option value="body">跟随正文字体</option>
                    <option value="custom">自定义本机字体</option>
                  </select>
                </label>
                <label className="editor-font-family-picker"><span>字号</span>
                  <select value={preferences.titleFontSize ?? "auto"} onChange={event =>
                    onChange({ ...preferences, titleFontSize: TITLE_FONT_SIZES.find(size => size === Number(event.target.value)) ?? "auto" })}>
                    <option value="auto">随窗宽（默认）</option>
                    {TITLE_FONT_SIZES.map(size => <option key={size} value={size}>{size} px</option>)}
                  </select>
                </label>
              </div>
              {preferences.titleFontFamily === "custom" && <LocalFontPicker scope="稿名" value={preferences.titleCustomFontName ?? ""}
                onChange={titleCustomFontName => onChange({ ...preferences, titleCustomFontName })} />}
            </section>
            <ToggleRow label="题下线" checked={preferences.titleDividerVisible !== false}
              onToggle={() => onChange({ ...preferences, titleDividerVisible: preferences.titleDividerVisible === false })} />
          </SettingsGroup>
          <SettingsGroup title="图片">
            <section className="editor-display-setting">
              <div title={`紧凑时横图高 ${COMPACT_IMAGE_HEIGHT} 像素，竖图最高 ${TALL_IMAGE_HEIGHT} 像素；单独调过宽度的图片不受影响`}><strong>正文里的图片</strong></div>
              <label>
                <select aria-label="图片预览方式" value={customImageHeight === undefined ? "compact" : "percent"}
                  onChange={event => onChange({ ...preferences, imagePreviewHeightMode: event.target.value === "percent" ? "percent" : "compact" })}>
                  <option value="compact">紧凑</option>
                  <option value="percent">按编辑区高度</option>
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
              !(preferences.customFontName ?? "") &&
              (preferences.titleFontFamily ?? "serif") === "serif" && !preferences.titleCustomFontName &&
              (preferences.titleFontSize ?? "auto") === "auto" && preferences.titleDividerVisible !== false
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
              titleDividerVisible: true
            })}
          >
            恢复默认外观
          </button>
          <span />
          {!embedded && <button type="button" className="primary-dialog-action" onClick={onClose}>完成</button>}
        </footer>
      </section>
    </DialogPresentation>
  );
}
