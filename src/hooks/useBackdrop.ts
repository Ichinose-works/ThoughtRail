import { useEffect, useState } from "react";
import { backdropUrl } from "../services/backdrop";
import { BACKDROP_KEY, loadBackdrop, parseBackdrop, persistBackdrop, type BackdropPreferences } from "../utils/backdrop";

export interface Backdrop {
  preferences: BackdropPreferences | null;
  /** Null until the picture has been read, and while there is none. */
  url: string | null;
  error: string | null;
  change: (preferences: BackdropPreferences | null) => void;
}

/** The picture behind the page, shared by every window like the theme colours. */
export function useBackdrop(): Backdrop {
  const [preferences, setPreferences] = useState(loadBackdrop);
  const [loaded, setLoaded] = useState<{ url: string | null; error: string | null }>({ url: null, error: null });
  // Choosing the same picture again restores its file but not its name, so a failed read is repeated on the next change.
  const [attempt, setAttempt] = useState(0);
  const image = preferences?.image;
  useEffect(() => persistBackdrop(preferences), [preferences]);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === BACKDROP_KEY) setPreferences(parseBackdrop(event.newValue)); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useEffect(() => {
    if (!image) return;
    let active = true, current: string | null = null;
    backdropUrl(image).then(url => {
      if (!active) return URL.revokeObjectURL(url);
      current = url;
      setLoaded({ url, error: null });
    }, error => { if (active) setLoaded({ url: null, error: String(error) }); });
    return () => {
      active = false;
      setLoaded({ url: null, error: null });
      if (current) URL.revokeObjectURL(current);
    };
  }, [image, attempt]);
  const change = (next: BackdropPreferences | null) => {
    setPreferences(next);
    if (loaded.error) setAttempt(count => count + 1);
  };
  return { preferences, ...loaded, change };
}
