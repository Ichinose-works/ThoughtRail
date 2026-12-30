import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { Backdrop } from "../hooks/useBackdrop";
import { importBackdrop, pruneBackdrops } from "../services/backdrop";
import { DEFAULT_BACKDROP_CHOICES, MAX_BACKDROP_ZOOM, backdropCssVariables, backdropSize, type BackdropPreferences } from "../utils/backdrop";
import { isDarkTheme, themePreferencesEqual, type ThemePreferences } from "../utils/themePreferences";
import { Icon } from "./Icon";
import { ToggleRow, rangeFill } from "./SettingsRows";
import { ThemeSettings } from "./ThemeSettings";

const limit = (value: number) => Math.min(100, Math.max(0, value));

/** The window in small. Dragging it moves the picture behind the page. */
function BackdropFrame({ preferences, colors, url, onMove }: {
  preferences: BackdropPreferences; colors: ThemePreferences; url: string; onMove: (x: number, y: number) => void;
}) {
  const { innerWidth, innerHeight } = window;
  const width = 300, height = Math.round(width * innerHeight / innerWidth);
  const imageWidth = Math.max(width, height * preferences.ratio) * preferences.zoom;
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  // The percentage shares out the overhang, so a drag of one pixel depends on how much there is.
  const shift = (from: number, moved: number, overhang: number) => overhang < 1 ? from : limit(from - moved / overhang * 100);
  const move = (event: PointerEvent) => {
    if (!drag.current) return;
    onMove(shift(drag.current.left, event.clientX - drag.current.x, imageWidth - width),
      shift(drag.current.top, event.clientY - drag.current.y, imageWidth / preferences.ratio - height));
  };
  const step = (event: KeyboardEvent) => {
    const [x, y] = { ArrowLeft: [5, 0], ArrowRight: [-5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[event.key] ?? [];
    if (x === undefined) return;
    event.preventDefault();
    onMove(limit(preferences.x + x), limit(preferences.y + y));
  };
  const share = (pixels: number) => `${pixels / innerWidth * 100}%`;
  return <div className="backdrop-frame" role="group" tabIndex={0} aria-label="图片位置" aria-description="拖动或按方向键移动" title="拖动调整位置"
    style={{ ...backdropCssVariables(preferences, colors, url), "--backdrop-size": backdropSize(preferences, `${width}px`, `${height}px`),
      width, height, color: colors.bodyColor } as CSSProperties}
    onKeyDown={step} onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
    onPointerDown={event => {
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, y: event.clientY, left: preferences.x, top: preferences.y };
    }}>
    <i style={{ width: share(276) }} />
    <div><b style={{ width: `${Math.min(100, 848 / Math.max(1, innerWidth - 276) * 100)}%` }}>文</b></div>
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
      change({ ...(preferences ?? DEFAULT_BACKDROP_CHOICES), ...picture, on: true, x: 50, y: 50, zoom: 1 });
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
      <section className="editor-display-setting">
        <div><strong>图片大小</strong></div>
        <label className="editor-spacing-control">
          <input type="range" aria-label="图片大小" min="1" max={MAX_BACKDROP_ZOOM} step="0.05" style={rangeFill(preferences.zoom, 1, MAX_BACKDROP_ZOOM)}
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
