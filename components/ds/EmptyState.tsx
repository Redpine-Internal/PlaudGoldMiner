import React from "react";
import { Icon } from "./Icon";

export interface EmptyStateProps {
  icon?: string;
  title?: string;
  heading?: "h2" | "h3";
  message?: string;
  style?: React.CSSProperties;
  className?: string;
}

/** Generic empty state — dashed border, centered icon + heading + message. */
export function EmptyState({ icon = "file-text", title, heading: Heading = "h3", message, style, className = "" }: EmptyStateProps) {
  return (
    <div className={("ds-empty " + className).trim()} style={style}>
      <Icon name={icon} size={48} />
      <Heading>{title}</Heading>
      <p>{message}</p>
    </div>
  );
}
