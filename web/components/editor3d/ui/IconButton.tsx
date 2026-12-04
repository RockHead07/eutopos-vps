import type { ComponentProps } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type IconButtonProps = ComponentProps<"button"> & {
  icon: LucideIcon;
  label: string;
  text?: string;
  primary?: boolean;
};

export function IconButton({ icon: Icon, label, text, primary, disabled, className, ...props }: IconButtonProps) {
  const button = (
    <Button {...props} type="button" disabled={disabled} variant={primary ? "default" : "ghost"}
      aria-label={label} className={`editor-icon-button ${className ?? ""}`}>
      <Icon aria-hidden="true" />
      {text && <span>{text}</span>}
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>{disabled ? <span className="editor-icon-disabled">{button}</span> : button}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6} className="editor-tooltip">{label}</TooltipContent>
    </Tooltip>
  );
}
