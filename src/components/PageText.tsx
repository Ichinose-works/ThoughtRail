import { useEffect, useMemo, useState } from "react";
import { loadVaultImagePresentation, type ImagePresentation } from "../services/vault";
import type { ImageAsset } from "../types";
import { parseThoughtRailImageReferences } from "../utils/images";

function Picture({ asset, alt, width }: { asset?: ImageAsset; alt: string; width?: number }) {
  const [shown, setShown] = useState<ImagePresentation | "failed" | null>(null);
  useEffect(() => {
    if (!asset) return;
    let current = true;
    loadVaultImagePresentation(asset).then(value => { if (current) setShown(value); }, () => { if (current) setShown("failed"); });
    return () => { current = false; };
  }, [asset]);
  if (!asset || shown === "failed") return <span className="page-text__missing">图片暂不可用 · {alt || "未命名"}</span>;
  return shown ? <img className="page-text__image" src={shown.url} alt={alt} width={width ?? shown.width} height={shown.height * (width ?? shown.width) / shown.width} draggable={false} /> : null;
}

/** A draft to read, not to write: its words as they stand, its pictures in place. */
export function PageText({ body, assets }: { body: string; assets: readonly ImageAsset[] }) {
  const byId = useMemo(() => new Map(assets.map(asset => [asset.id.toLowerCase(), asset])), [assets]);
  let end = 0;
  const parts = parseThoughtRailImageReferences(body).flatMap(image => {
    const before = body.slice(end, image.syntaxFrom);
    end = image.syntaxTo;
    return [before, <Picture key={image.syntaxFrom} asset={byId.get(image.assetId.toLowerCase())} alt={image.alt} width={image.displayWidth} />];
  });
  return <>{parts}{body.slice(end)}</>;
}
