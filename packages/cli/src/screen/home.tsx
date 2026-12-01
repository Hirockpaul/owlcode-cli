import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { Header } from "../components/header";
import { InputBar } from "../components/input-bar";
import { usePromptConfig } from "../providers/prompt-config";
import { getUserDisplayName } from "../lib/auth";
import { useTheme } from "../providers/theme";
import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useKeyboardLayer } from "../providers/keyboard-layer";
import { getWelcomeLayout } from "../lib/welcome-layout";

const QUICK_ACTIONS = [
  { label: "Build a feature", prompt: "Build a feature: " },
  { label: "Debug an issue", prompt: "Debug this issue: " },
  { label: "Explore this codebase", prompt: "Explore this codebase and explain how it works." },
] as const;

export function Home() {
  const navigate = useNavigate();
  const { mode, model } = usePromptConfig();
  const { colors } = useTheme();
  const [userDisplayName, setUserDisplayName] = useState(getUserDisplayName);
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(null);
  const { width, height } = useTerminalDimensions();
  const { isTopLayer } = useKeyboardLayer();
  const layout = getWelcomeLayout(width, height);
  const dividerLength = Math.max(3, Math.floor((Math.min(96, width - 4) - 17) / 2));

  const chooseQuickAction = useCallback((index: number) => {
    const action = QUICK_ACTIONS[index];
    if (!action) return;
    setDraft((current) => ({ text: action.prompt, revision: (current?.revision ?? 0) + 1 }));
  }, []);

  useKeyboard((key) => {
    if (!layout.showActions || !isTopLayer("base") || !key.meta) return;
    const index = Number(key.name) - 1;
    if (index < 0 || index >= QUICK_ACTIONS.length) return;
    key.preventDefault();
    chooseQuickAction(index);
  });

  const handleSubmit = useCallback(
    (text: string) => {
      navigate("/sessions/new", { state: { message: text, mode, model  } });
    },
    [navigate, mode, model],
  );

  return (
    <box
      alignItems="center"
      flexGrow={1}
      width="100%"
      height="100%"
      paddingX={2}
      paddingTop={1}
    >
      <box width="100%" maxWidth={110} flexDirection="column">
        <Header />
      </box>
      <box
        flexGrow={1}
        width="100%"
        maxWidth={96}
        justifyContent="center"
        paddingBottom={layout.spacious ? 2 : 0}
      >
      <box width="100%" flexDirection="column" gap={layout.spacious ? 1 : 0}>
        {layout.showLogo && <box alignItems="center"><Header welcome /></box>}
        <box alignItems="center" flexDirection="column">
          <text attributes={TextAttributes.BOLD}>
            {userDisplayName
              ? <>Welcome back, <span fg={colors.primary}>{userDisplayName}</span>.</>
              : <>Welcome to <span fg={colors.primary}>OwlCode</span>.</>}
          </text>
          <text fg={colors.dimSeparator}>Your next idea starts here.</text>
        </box>
        <InputBar
          onSubmit={handleSubmit}
          onLogin={() => setUserDisplayName(getUserDisplayName())}
          draft={draft}
        />
        {layout.showActions && (
          <box width="100%" flexDirection="column" gap={layout.spacious ? 1 : 0}>
            <box flexDirection="row" width="100%" alignItems="center">
              <box flexGrow={1}><text fg={colors.thinkingBorder}>{"─".repeat(dividerLength)}</text></box>
              <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}> START SOMETHING </text>
              <box flexGrow={1}><text fg={colors.thinkingBorder}>{"─".repeat(dividerLength)}</text></box>
            </box>
            <box
              width="100%"
              flexDirection={layout.stackActions ? "column" : "row"}
              justifyContent="center"
              alignItems="center"
              gap={layout.stackActions ? 0 : 2}
            >
              {QUICK_ACTIONS.map((action, index) => (
                <box key={action.label} flexDirection="row" gap={1}>
                  {!layout.stackActions && index > 0 && (
                    <text fg={colors.thinkingBorder}>│</text>
                  )}
                  <text
                    selectable={false}
                    onMouseDown={() => chooseQuickAction(index)}
                  >
                    <span fg={colors.primary}>›</span> {action.label} <span fg={colors.dimSeparator}>Alt+{index + 1}</span>
                  </text>
                </box>
              ))}
            </box>
          </box>
        )}
        {layout.showTip && (
          <box alignItems="center">
            <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>
              Tip: Use @ to add files or / to browse commands.
            </text>
          </box>
        )}
      </box>
      </box>
    </box>
  );
};
