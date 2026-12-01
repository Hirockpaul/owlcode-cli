import { useRef, useState, useCallback, useEffect } from "react";

import { TextAttributes } from "@opentui/core";

import type { TextareaRenderable, ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import type { KeyBinding } from "@opentui/core";
import { useNavigate } from "react-router";
import { StatusBar } from "./status_bar";
import { CommandMenu } from "./command-menu";
import type { Command } from "./command-menu/types";
import { useCommandMenu } from "./command-menu/use-command-menu";
import { useToast } from "../providers/toast";
import { useKeyboardLayer } from "../providers/keyboard-layer";
import { useDialog } from "../providers/dialog";
import { useTheme } from "../providers/theme";
import { usePromptConfig } from "../providers/prompt-config";
import { Mode } from "@owlcode/shared";
import { AgentsDialogContent } from "./dialogs";
import { FileMentionMenu } from "./file-mention-menu";
import {
  findActiveMention,
  getMentionCandidates,
  type MentionCandidate,
  type MentionMatch,
} from "../lib/file-mentions";


type Props = {
  onSubmit: (text: string) => void;
  disabled?: boolean;
  onLogin?: () => void;
  session?: boolean;
  draft?: { text: string; revision: number } | null;
};

export const TEXTAREA_KEY_BINDINGS: KeyBinding[] = [
  { name: "return", action: "submit" },
  { name: "enter", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "enter", shift: true, action: "newline" },
];

export function InputBar({ onSubmit, disabled = false, onLogin, session = false, draft }: Props) {
  const { mode, setMode, setModel } = usePromptConfig();
  const textareaRef = useRef<TextareaRenderable>(null);
  const onSubmitRef = useRef<() => void>(() => {});
  const activeMentionRef = useRef<MentionMatch | null>(null);
  const mentionScrollRef = useRef<ScrollBoxRenderable>(null);

  const renderer = useRenderer();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const { colors } = useTheme();
  const { isTopLayer, push, pop, setResponder } = useKeyboardLayer();
  const { width } = useTerminalDimensions();

  const [activeMention, setActiveMention] = useState<MentionMatch | null>(null);
  const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0);

  const {
    showCommandMenu,
    commandQuery,
    selectedIndex,
    scrollRef,
    handleContentChange,
    resolveCommand,
    setSelectedIndex,
  } = useCommandMenu();

  const showMentionMenu = activeMention !== null;

  const closeMentionMenu = useCallback(() => {
    activeMentionRef.current = null;
    setActiveMention(null);
    setMentionCandidates([]);
    pop("mention");
  }, [pop]);

  const syncMentionMenu = useCallback((text: string, cursorOffset: number) => {
    const nextMention = findActiveMention(text, cursorOffset);
    const previousMention = activeMentionRef.current;
    const mentionChanged =
      previousMention?.start !== nextMention?.start ||
      previousMention?.end !== nextMention?.end ||
      previousMention?.query !== nextMention?.query;

    if (!nextMention) {
      if (previousMention) {
        closeMentionMenu();
      }
      return;
    }

    activeMentionRef.current = nextMention;
    setActiveMention(nextMention);
    push("mention", () => {
      closeMentionMenu();
      return true;
    });

    if (mentionChanged) {
      setMentionSelectedIndex(0);
      mentionScrollRef.current?.scrollTo(0);
    }
  }, [closeMentionMenu, push]);

  const handleTextareaContentChange = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const text = textarea.plainText;

    handleContentChange(textarea.plainText);
    syncMentionMenu(text, textarea.cursorOffset);
  }, [handleContentChange, syncMentionMenu]);

  const handleSubmit = useCallback(() => {
    if (disabled) return;

    const textarea = textareaRef.current;
    if (!textarea) return;

    const text = textarea.plainText.trim();
    if (text.length === 0) return;

    onSubmit(text);
    textarea.setText("");
  }, [disabled, onSubmit])

  const handleMentionExecute = useCallback((index: number) => {
    const textarea = textareaRef.current;
    const mention = activeMentionRef.current;
    const candidate = mentionCandidates[index];

    if (!textarea || !mention || !candidate) return;

    const insertion = candidate.kind === "directory" 
      ? candidate.path 
      : `${candidate.path} `;

    const nextText = `${textarea.plainText.slice(0, mention.start)}@${insertion}${textarea.plainText.slice(mention.end)}`;

    textarea.replaceText(nextText);
    textarea.cursorOffset = mention.start + insertion.length + 1;
    syncMentionMenu(nextText, textarea.cursorOffset);
  }, [mentionCandidates, syncMentionMenu]);

  const handleTextareaCursorChange = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    syncMentionMenu(textarea.plainText, textarea.cursorOffset);
  }, [syncMentionMenu]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || !draft) return;

    textarea.setText(draft.text);
    textarea.cursorOffset = draft.text.length;
    handleContentChange(draft.text);
    syncMentionMenu(draft.text, draft.text.length);
  }, [draft, handleContentChange, syncMentionMenu]);

  const handleCommand = useCallback((
    command: Command | undefined
  ) => {
    const textarea = textareaRef.current;
    if (!textarea || !command) return;

    textarea.setText("");

    if (command.action) {
      command.action({
        exit: () => renderer.destroy(),
        toast,
        dialog,
        navigate,
        mode,
        setMode,
        setModel,
        onLogin,
      });
    } else {
      textarea.insertText(command.value + " ");
    }
  }, [renderer, toast, dialog, navigate, mode, setMode, setModel, onLogin]);

  const handleCommandExecute = useCallback(
    (index: number) => {
      const command = resolveCommand(index);
      handleCommand(command);
    },
    [resolveCommand, handleCommand],
  );

  // Keep the file picker in sync with the current @mention token.
  useEffect(() => {
    if (!activeMention) {
      setMentionCandidates([]);
      return;
    }

    let ignore = false;
    const loadCandidates = async () => {
      const nextCandidates = await getMentionCandidates(activeMention.query);
      if (ignore) return;

      setMentionCandidates(nextCandidates);
      setMentionSelectedIndex((currentIndex) => {
        if (nextCandidates.length === 0) {
          return 0;
        }
        return Math.min(currentIndex, nextCandidates.length - 1);
      });
    };

    void loadCandidates();

    return () => {
      ignore = true;
    };
  }, [activeMention]);

  // Wire up textarea submit handler once so it always reads the latest state.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    textarea.onSubmit = () => {
      onSubmitRef.current();
    };
  }, []);

  onSubmitRef.current = () => {
    if (disabled) return;

    if (showCommandMenu) {
      const command = resolveCommand(selectedIndex);
      handleCommand(command);
      return;
    }

    if (showMentionMenu) {
      const candidate = mentionCandidates[mentionSelectedIndex];
      if (candidate) {
        handleMentionExecute(mentionSelectedIndex);
        return;
      }
    }

    handleSubmit();
  };

  useKeyboard((key) => {
    if (disabled) return;
    if (!isTopLayer("base")) return;
    if (key.name === "tab") {
      key.preventDefault();
      dialog.open({
        title: "Agents",
        children: <AgentsDialogContent currentMode={mode} onSelectMode={setMode} />,
      });
    }
  });

  // Register the base layer responder for ctrl+c dismissal
  useEffect(() => {
    setResponder("base", () => {
      if (disabled) return false;

      const textarea = textareaRef.current;
      if (textarea && textarea.plainText.length > 0) {
        textarea.setText("");
        return true;
      }
      return false;
    });

    return () => setResponder("base", null);
  }, [disabled, setResponder]);

  useKeyboard((key) => {
    if (disabled) return;
    if (!showMentionMenu || !isTopLayer("mention")) return;

    if (key.name === "escape") {
      key.preventDefault();
      closeMentionMenu();
    } else if (key.name === "up") {
      key.preventDefault();
      setMentionSelectedIndex((currentIndex) => {
        const nextIndex = Math.max(0, currentIndex - 1);
        const scrollbox = mentionScrollRef.current;
        if (scrollbox && nextIndex < scrollbox.scrollTop) {
          scrollbox.scrollTo(nextIndex);
        }
        return nextIndex;
      });
    } else if (key.name === "down") {
      key.preventDefault();
      setMentionSelectedIndex((currentIndex) => {
        if (mentionCandidates.length === 0) {
          return 0;
        }

        const nextIndex = Math.min(mentionCandidates.length - 1, currentIndex + 1);
        const scrollbox = mentionScrollRef.current;

        if (scrollbox) {
          const viewportHeight = scrollbox.viewport.height;
          const visibleEnd = scrollbox.scrollTop + viewportHeight - 1;
          if (nextIndex > visibleEnd) {
            scrollbox.scrollTo(nextIndex - viewportHeight + 1);
          }
        }

        return nextIndex;
      });
    }
  });

  return (
    <box width="100%" alignItems="center" gap={0}>
      <box
        border={["top", "bottom", "left", "right"]}
        borderColor={mode === Mode.BUILD ? colors.primary : colors.planMode}
        width="100%"
      >
        <box
          position="relative"
          justifyContent="center"
          paddingX={1}
          paddingY={0}
          backgroundColor={colors.surface}
          width="100%"
          gap={session ? 0 : 1}
        >
          {showCommandMenu && (
            <box
              position="absolute"
              bottom="100%"
              left={0}
              width="100%"
              backgroundColor={colors.surface}
              zIndex={10}
            >
              <CommandMenu
                query={commandQuery}
                selectIndex={selectedIndex}
                scrollRef={scrollRef}
                onSelect={setSelectedIndex}
                onExecute={handleCommandExecute}
              />
            </box>
          )}
          {!showCommandMenu && showMentionMenu && (
            <box
              position="absolute"
              bottom="100%"
              left={0}
              width="100%"
              backgroundColor={colors.surface}
              zIndex={10}
            >
              <FileMentionMenu
                candidates={mentionCandidates}
                selectedIndex={mentionSelectedIndex}
                scrollRef={mentionScrollRef}
                onSelect={setMentionSelectedIndex}
                onExecute={handleMentionExecute}
              />
            </box>
          )}
          <box flexDirection="row" width="100%">
            <text fg={mode === Mode.PLAN ? colors.planMode : colors.primary}>› </text>
            <textarea
              ref={textareaRef}
              flexGrow={1}
              minHeight={1}
              maxHeight={6}
              focused={
                !disabled &&
                (isTopLayer("base") || isTopLayer("command") || isTopLayer("mention"))
              }
              keyBindings={TEXTAREA_KEY_BINDINGS}
              onContentChange={handleTextareaContentChange}
              onCursorChange={handleTextareaCursorChange}
              placeholder={session ? "Ask OwlCode to change something…" : "Ask anything…"}
              placeholderColor={colors.dimSeparator}
              cursorColor={mode === Mode.PLAN ? colors.planMode : colors.primary}
              cursorStyle={{ style: "line", blinking: true }}
              backgroundColor={colors.surface}
              focusedBackgroundColor={colors.surface}
            />
          </box>
          {!session && <StatusBar />}
        </box>
      </box>
      <box flexDirection="row" gap={1} paddingLeft={1}>
        <text attributes={TextAttributes.DIM}>Enter send</text>
        <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>·</text>
        <text attributes={TextAttributes.DIM}>Shift+Enter newline</text>
        {width >= 72 && <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>·</text>}
        {width >= 72 && <text attributes={TextAttributes.DIM}>/ commands</text>}
        {width >= 88 && <text attributes={TextAttributes.DIM} fg={colors.dimSeparator}>·</text>}
        {width >= 88 && <text attributes={TextAttributes.DIM}>@ files</text>}
      </box>
    </box>
  );
};
