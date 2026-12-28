import type { ReactNode } from "react";

interface DialogPresentationProps {
  embedded?: boolean;
  onClose: () => void;
  children: ReactNode;
}

export function DialogPresentation({
  embedded = false,
  onClose,
  children
}: DialogPresentationProps) {
  if (embedded) return <>{children}</>;
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      {children}
    </div>
  );
}
