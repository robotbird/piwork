"use client";

import type { ReactNode } from "react";
import { LoaderIcon } from "@/components/chat/icons";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * 内置查看器共用的小型 UI 原语（工具栏 / 图标按钮 / 提示条）。
 * 只在 artifact-viewers/* 内部使用，不属于 contract。
 */

export function ViewerToolbar({
  children,
  end,
}: {
  children?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div
      className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-sidebar px-2 py-1"
      data-slot="artifact-viewer-toolbar"
    >
      <div className="flex min-w-0 items-center gap-1">{children}</div>
      {end ? (
        <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {end}
        </div>
      ) : null}
    </div>
  );
}

export function ViewerIconButton({
  active,
  children,
  disabled,
  label,
  onClick,
  testId,
}: {
  active?: boolean;
  children: ReactNode;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={label}
          className={cn(
            "size-7 text-muted-foreground hover:text-foreground",
            active && "bg-muted text-foreground"
          )}
          data-testid={testId}
          disabled={disabled}
          onClick={onClick}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function ViewerNotice({ children }: { children: ReactNode }) {
  return (
    <p
      className="shrink-0 border-t border-border/40 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
      data-slot="artifact-viewer-notice"
    >
      {children}
    </p>
  );
}

/** 查看器内部的加载 / 错误态（宿主兜底之外的解析阶段失败） */
export function ViewerState({
  action,
  children,
  kind,
}: {
  action?: ReactNode;
  children: ReactNode;
  kind: "error" | "loading";
}) {
  return (
    <div
      className={cn(
        "flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center text-sm text-muted-foreground",
        kind === "error" && "text-destructive"
      )}
      data-slot="artifact-viewer-state"
      role={kind === "error" ? "alert" : "status"}
    >
      {kind === "loading" ? (
        <div className="animate-spin">
          <LoaderIcon size={16} />
        </div>
      ) : null}
      <div className="max-w-md whitespace-pre-line break-words">{children}</div>
      {action}
    </div>
  );
}
