import { useAppIcon } from "../hooks/useAppIcon";
export function BrandMark() {
  const { preview } = useAppIcon();
  return preview ? <img className="brand__custom-mark" src={preview} alt="" />
    : <span className="brand__mark" aria-hidden="true"><span /><span /><span /></span>;
}
