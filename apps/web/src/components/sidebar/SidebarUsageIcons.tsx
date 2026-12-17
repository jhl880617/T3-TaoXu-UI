import { xaiIcon } from "@t3tools/client-runtime/provider-clients";
import { ProviderDriverKind, type UsageProviderKind } from "@t3tools/contracts";
import type { ProviderIcon } from "@t3tools/provider-core/client";
import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { ANTIGRAVITY_ICON_DATA_URL, ClaudeAI, OpenAI } from "../Icons";
import { providerClients } from "../settings/providerDriverMeta";

function MonochromePackageSvg({
  icon,
  className,
}: {
  readonly icon: ProviderIcon;
  readonly className?: string | undefined;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox={icon.viewBox}
      fill="currentColor"
      className={cn("shrink-0", className)}
    >
      {icon.paths.map((path) => (
        <path
          key={path.d}
          d={path.d}
          fillRule={path.fillRule}
          fillOpacity={path.fill ? 0.35 : undefined}
        />
      ))}
    </svg>
  );
}

const PROVIDER_PACKAGE_ICONS: Partial<Record<UsageProviderKind, ProviderIcon | undefined>> = {
  grok: xaiIcon,
  cursor: providerClients.get(ProviderDriverKind.make("cursor"))?.icon,
  opencode: providerClients.get(ProviderDriverKind.make("opencode"))?.icon,
  pi: providerClients.get(ProviderDriverKind.make("pi"))?.icon,
  muse: providerClients.get(ProviderDriverKind.make("muse"))?.icon,
};

/** Monochrome provider glyph inheriting `currentColor` for sidebar rings and popover headers. */
export function MonochromeUsageProviderIcon({
  kind,
  className,
}: {
  readonly kind: UsageProviderKind;
  readonly className?: string | undefined;
}) {
  if (kind === "codex") {
    return <OpenAI aria-hidden="true" className={cn("shrink-0", className)} />;
  }
  if (kind === "claude") {
    return <ClaudeAI aria-hidden="true" className={cn("shrink-0 !fill-current", className)} />;
  }
  if (kind === "antigravity") {
    const maskStyle: CSSProperties = {
      maskImage: `url(${ANTIGRAVITY_ICON_DATA_URL})`,
      WebkitMaskImage: `url(${ANTIGRAVITY_ICON_DATA_URL})`,
      maskSize: "contain",
      WebkitMaskSize: "contain",
      maskRepeat: "no-repeat",
      WebkitMaskRepeat: "no-repeat",
      maskPosition: "center",
      WebkitMaskPosition: "center",
    };
    return (
      <span
        aria-hidden="true"
        className={cn("inline-block shrink-0 bg-current", className)}
        style={maskStyle}
      />
    );
  }
  const packageIcon = PROVIDER_PACKAGE_ICONS[kind];
  if (packageIcon) {
    return <MonochromePackageSvg icon={packageIcon} className={className} />;
  }
  return null;
}
