import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { Backdrop } from "../hooks/useBackdrop";
import { importBackdrop, pruneBackdrops } from "../services/backdrop";
import { BACKDROP_FITS, DEFAULT_BACKDROP_CHOICES, MAX_BACKDROP_ZOOM, backdropCssVariables, backdropPlacement, type BackdropFit, type BackdropPreferences } from "../utils/backdrop";
import { isDarkTheme, themePreferencesEqual, type ThemePreferences } from "../utils/themePreferences";
import { Icon } from "./Icon";
import { ToggleRow, rangeFill } from "./SettingsRows";
import { ThemeSettings } from "./ThemeSettings";

const limit = (value: number) => Math.min(100, Math.max(0, value));
const ALIGNMENTS = ["靠左上", "靠上", "靠右上", "靠左", "居中", "靠右", "靠左下", "靠下", "靠右下"];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };

/** The window in small. Dragging it moves the picture behind the page. */
function BackdropFrame({ preferences, colors, url, onMove }: {
  preferences: BackdropPreferences; colors: ThemePreferences; url: string; onMove: (x: number, y: number) => void;
}) {
  const { innerWidth, innerHeight } = window;
  const width = 300, scale = width / innerWidth, height = Math.round(innerHeight * scale);
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null);
  // The percentage shares out the room between picture and window, so what a pixel is worth depends on how much there is.
  const move = (frame: HTMLElement, from: { x: number; y: number }, right: number, down: number) => {
    const { fit, ratio, zoom, sidebar } = preferences;
    const room = width - (sidebar ? 0 : frame.firstElementChild!.getBoundingClientRect().width);
    const across = (fit === "fill" ? Math.max : Math.min)(room, height * ratio) * zoom;
    const shift = (at: number, moved: number, free: number) => Math.abs(free) < 1 ? at : limit(at + moved / free * 100);
    onMove(shift(from.x, right, room - across), shift(from.y, down, height - across / ratio));
  };
  const step = (event: KeyboardEvent<HTMLElement>) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    move(event.currentTarget, preferences, ...arrow);
  };
  return <div className="backdrop-frame" role="group" tabIndex={0} aria-label="图片位置" aria-description="拖动或按方向键移动" title="拖动调整位置"
    style={{ ...backdropCssVariables(preferences, colors, url), "--frame-directory": `calc(var(--directory) * ${scale})`,
      ...backdropPlacement(preferences, `${width}px`, `${height}px`, "var(--frame-directory)"), width, height, color: colors.bodyColor } as CSSProperties}
    onKeyDown={step} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
    onPointerMove={event => { if (drag.current) move(event.currentTarget, drag.current.from, event.clientX - drag.current.x, event.clientY - drag.current.y); }}
    onPointerDown={event => {
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, y: event.clientY, from: { x: preferences.x, y: preferences.y } };
    }}>
    <i />
    <div><b style={{ width: `min(100%, ${848 * scale}px)` }}>文</b></div>
  </div>;
}

/** The theme choices plus the one made from a picture. A replaced or removed picture can be brought back until the settings are left. */
export function BackdropSettings({ backdrop, colors, onColorsChange }: {
  backdrop: Backdrop; colors: ThemePreferences; onColorsChange: (colors: ThemePreferences) => void;
}) {
  const { preferences, url, change } = backdrop;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ picture: BackdropPreferences; colors: ThemePreferences; notice: string } | null>(null);
  const input = useRef<HTMLInputElement>(null), image = useRef<string | null>(null);
  image.current = preferences?.image ?? null;
  // Files go once the settings are left, or when an import still running at that moment has arrived.
  const files = useRef({ stale: false, importing: false, left: false }).current;
  const prune = () => { if (files.stale && files.left && !files.importing) void pruneBackdrops(image.current).catch(() => undefined); };
  useEffect(() => { files.left = false; return () => { files.left = true; prune(); }; }, []);
  const update = (changes: Partial<BackdropPreferences>) => preferences && change({ ...preferences, ...changes });

  const importPicture = async (file: File) => {
    setBusy(true); setError(null); files.importing = true;
    try {
      const picture = await importBackdrop(file);
      files.stale = true; image.current = picture.image;
      setUndo(preferences && { picture: preferences, colors, notice: "已更换图片" });
      // A chosen alignment suits any picture; a place found by dragging was for the last one.
      const { x, y, ...choices } = preferences ?? DEFAULT_BACKDROP_CHOICES, aligned = x % 50 === 0 && y % 50 === 0;
      change({ ...choices, ...picture, on: true, ...(aligned ? { x, y } : { x: 50, y: 50 }), zoom: BACKDROP_FITS[choices.fit].zoom });
      // Whoever writes on a dark page keeps one.
      onColorsChange(picture.palettes.find(palette => isDarkTheme(palette) === isDarkTheme(colors)) ?? picture.palettes[0]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { files.importing = false; prune(); setBusy(false); }
  };
  const remove = () => {
    if (!preferences) return;
    files.stale = true;
    setUndo({ picture: preferences, colors, notice: "已移除图片" });
    change(null);
  };
  const wear = () => {
    if (!preferences) input.current?.click();
    else if (!preferences.on) { update({ on: true }); onColorsChange(preferences.colors ?? preferences.palettes[0]); }
  };

  const sample = preferences && (preferences.on ? colors : preferences.colors ?? preferences.palettes[0]);
  const tile = <button type="button" className={preferences?.on ? "is-active" : ""} aria-pressed={!!preferences?.on} disabled={busy} onClick={wear}>
    <span className="theme-preset-list__sample backdrop-sample" aria-hidden="true"
      style={sample ? { ...(url && backdropCssVariables(preferences, sample, url)), color: sample.bodyColor } as CSSProperties : undefined}>
      {sample ? <><i><b style={{ background: sample.accentColor }} /></i><span>文</span></> : <Icon name="plus" size={20} />}
    </span>
    <strong>{busy ? "正在读取…" : preferences ? "图片" : "图片…"}</strong>
  </button>;

  return <>
    <ThemeSettings preferences={colors} onChange={onColorsChange}
      picture={{ tile, on: !!preferences?.on, onLeave: () => update({ on: false, colors }) }} />
    <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="选择背景图片" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ""; if (file) void importPicture(file);
    }} />
    {(error || undo) && <section className="settings-inline-section">
      {error ? <div role="alert">{error}</div> : undo && <div role="status">{undo.notice}</div>}
      {!error && undo && <button type="button" onClick={() => { change(undo.picture); onColorsChange(undo.colors); setUndo(null); }}>撤销</button>}
    </section>}
    {preferences?.on && <>
      <section className="backdrop-picture">
        {url ? <BackdropFrame preferences={preferences} colors={colors} url={url} onMove={(x, y) => update({ x, y })} />
          : <div role={backdrop.error ? "alert" : undefined}>{backdrop.error && "图片读不出来，请更换"}</div>}
        <div className="backdrop-align" role="group" aria-label="图片对齐">
          {ALIGNMENTS.map((name, index) => {
            const x = index % 3 * 50, y = Math.floor(index / 3) * 50;
            return <button type="button" key={index} aria-label={name} title={name} aria-pressed={preferences.x === x && preferences.y === y} onClick={() => update({ x, y })} />;
          })}
        </div>
        <div className="backdrop-picture__actions">
          <button type="button" disabled={busy} onClick={() => input.current?.click()}>更换…</button>
          <button type="button" disabled={busy} onClick={remove}>移除</button>
        </div>
      </section>
      <section className="editor-display-setting">
        <div><strong>图片浓淡</strong></div>
        <label className="editor-spacing-control">
          <input type="range" aria-label="图片浓淡" min="0" max="100" step="1" style={rangeFill(preferences.strength, 0, 100)}
            value={preferences.strength} onChange={event => update({ strength: Number(event.target.value) })} />
          <output>{preferences.strength}%</output>
        </label>
      </section>
      <section className="editor-display-setting" title="填满会裁掉超出的部分，完整显示可能留边">
        <div><strong>图片摆放</strong></div>
        <label className="editor-font-family-picker">
          <select aria-label="图片摆放" value={preferences.fit} onChange={event => {
            const fit = event.target.value as BackdropFit; update({ fit, zoom: BACKDROP_FITS[fit].zoom });
          }}>
            <option value="fill">填满</option>
            <option value="whole">完整显示</option>
            <option value="tile">平铺</option>
          </select>
        </label>
      </section>
      <section className="editor-display-setting">
        <div><strong>图片大小</strong></div>
        <label className="editor-spacing-control">
          <input type="range" aria-label="图片大小" min={BACKDROP_FITS[preferences.fit].least} max={MAX_BACKDROP_ZOOM} step="0.05" style={rangeFill(preferences.zoom, BACKDROP_FITS[preferences.fit].least, MAX_BACKDROP_ZOOM)}
            value={preferences.zoom} onChange={event => update({ zoom: Number(event.target.value) })} />
          <output>{Math.round(preferences.zoom * 100)}%</output>
        </label>
      </section>
      <ToggleRow label="正文垫纸" tip="图片调浓时，在文字下面垫一层底色。关掉后整页一样浓，文字可能看不清"
        checked={preferences.paper} onToggle={() => update({ paper: !preferences.paper })} />
      <ToggleRow label="延伸到目录" checked={preferences.sidebar} onToggle={() => update({ sidebar: !preferences.sidebar })} />
      <section className="editor-display-setting" title="信息栏、设置、历史和回收站透出多少图片。底下的文字不会透出来">
        <div><strong>信息栏与设置</strong></div>
        <label className="editor-spacing-control">
          <input type="range" aria-label="信息栏与设置" min="0" max="100" step="5" style={rangeFill(preferences.surfaces, 0, 100)}
            value={preferences.surfaces} onChange={event => update({ surfaces: Number(event.target.value) })} />
          <output>{preferences.surfaces}%</output>
        </label>
      </section>
      <section className="editor-display-setting">
        <div><strong>取自图片的配色</strong></div>
        <div className="backdrop-palettes" role="group" aria-label="取自图片的配色">
          {preferences.palettes.map((palette, index) => {
            const name = isDarkTheme(palette) ? "深色" : index ? "同色" : "点缀色";
            return <button type="button" key={index} aria-label={name} title={name} aria-pressed={themePreferencesEqual(palette, colors)}
              onClick={() => onColorsChange(palette)}>
              {[palette.sidebarBackground, palette.editorBackground, palette.selectionBackground, palette.accentColor]
                .map((color, part) => <i key={part} style={{ background: color }} />)}
            </button>;
          })}
        </div>
      </section>
    </>}
  </>;
}
