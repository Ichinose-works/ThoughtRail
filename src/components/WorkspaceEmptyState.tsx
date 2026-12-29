interface EmptyStateAction {
  label: string;
  onClick: () => void;
}

interface WorkspaceEmptyStateProps {
  title: string;
  description?: string;
  primaryAction?: EmptyStateAction;
  secondaryAction?: EmptyStateAction;
}

export function WorkspaceEmptyState({
  title,
  description,
  primaryAction,
  secondaryAction
}: WorkspaceEmptyStateProps) {
  return (
    <div className="workspace-empty-state" role="status" aria-live="polite">
      <div className="workspace-empty-state__content">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
        {(primaryAction || secondaryAction) && (
          <div className="workspace-empty-state__actions">
            {primaryAction && (
              <button type="button" className="is-primary" onClick={primaryAction.onClick}>
                {primaryAction.label}
              </button>
            )}
            {secondaryAction && (
              <button type="button" onClick={secondaryAction.onClick}>
                {secondaryAction.label}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
