import { homedir } from "node:os";
import { relative } from "node:path";
import { TextAttributes } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/react";
import { Mode } from "@owlcode/shared";
import packageMetadata from "../../../../package.json" with { type: "json" };
import { getLocalProjectDirectory } from "../lib/local-tools";
import { usePromptConfig } from "../providers/prompt-config";
import { useTheme } from "../providers/theme";

function displayProjectPath() {
  const project = getLocalProjectDirectory();
  const fromHome = relative(homedir(), project);
  return fromHome && !fromHome.startsWith("..") ? `~/${fromHome}` : project;
}

export function Header({ welcome = false, fullWidth = false }: { welcome?: boolean; fullWidth?: boolean }) {
  const { colors } = useTheme();
  const { mode, model } = usePromptConfig();
  const { width } = useTerminalDimensions();
  const showProject = width >= 62;
  const showModel = width >= 92;
  const showVersion = width >= 112;
  const separatorWidth = Math.max(1, fullWidth ? width - 6 : Math.min(108, width - 6));

  if (welcome) {
    return (
      <box flexDirection="row" alignItems="center">
        <ascii-font font="tiny" text="Owl" color={colors.primary} />
        <ascii-font font="tiny" text="Code" />
      </box>
    );
  }

  return (
    <box flexDirection="column" width="100%" flexShrink={0} paddingX={1}>
      <box flexDirection="row" width="100%" justifyContent="space-between">
        <box flexDirection="row" gap={1} overflow="hidden">
          <text attributes={TextAttributes.BOLD}>
            <span fg={colors.primary}>OWL</span><span>CODE</span>
          </text>
          <text fg={colors.dimSeparator}>│</text>
          <text fg={mode === Mode.PLAN ? colors.planMode : colors.primary}>{mode} MODE</text>
          {showProject && <text fg={colors.dimSeparator}>│</text>}
          {showProject && <text attributes={TextAttributes.DIM}>{displayProjectPath()}</text>}
        </box>
        {(showModel || showVersion) && (
          <box flexDirection="row" gap={1} flexShrink={0}>
            {showModel && <text fg={colors.success}>●</text>}
            {showModel && <text attributes={TextAttributes.DIM}>{model}</text>}
            {showVersion && <text fg={colors.dimSeparator}>│</text>}
            {showVersion && <text attributes={TextAttributes.DIM}>v{packageMetadata.version}</text>}
          </box>
        )}
      </box>
      <text fg={colors.thinkingBorder}>{"─".repeat(separatorWidth)}</text>
    </box>
  );
}
