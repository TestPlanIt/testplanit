import { MessageSquareCode, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "~/utils";

interface PromptConfigNameDisplayProps {
  name: string;
  /** The system default configuration: marked with the star other selects use. */
  isDefault?: boolean;
  className?: string;
  iconClassName?: string;
}

/**
 * A prompt configuration's name behind its icon, with a star when it is the
 * system default. Every place that shows a prompt configuration by name
 * renders it through this.
 */
export function PromptConfigNameDisplay({
  name,
  isDefault = false,
  className,
  iconClassName,
}: PromptConfigNameDisplayProps) {
  const tCommon = useTranslations("common");
  return (
    <span
      className={cn("flex min-w-0 items-center gap-1", className)}
      data-testid="prompt-config-name"
    >
      <MessageSquareCode className={cn("h-4 w-4 shrink-0", iconClassName)} />
      <span className="truncate">{name}</span>
      {isDefault && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge
              variant="secondary"
              className="shrink-0"
              data-testid="prompt-config-default-badge"
            >
              <Star className="h-3 w-3 fill-current" />
            </Badge>
          </TooltipTrigger>
          <TooltipContent>{tCommon("defaultOption")}</TooltipContent>
        </Tooltip>
      )}
    </span>
  );
}
