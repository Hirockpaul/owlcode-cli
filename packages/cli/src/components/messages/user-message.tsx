import { useState } from "react";
import { TextAttributes } from "@opentui/core";
import { useTheme } from "../../providers/theme";
import { Mode ,type ModeType } from "@owlcode/shared";
import { copyToClipboard } from "../../lib/clipboard";
import { useToast } from "../../providers/toast";

type Props =  {
    message : string
    mode: ModeType
}

export function UserMessage({message, mode}: Props ) {
    const { colors } = useTheme();
    const { show } = useToast();
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        if (!message.trim()) return;

        try {
            await copyToClipboard(message);
            setCopied(true);
            show({ variant: "success", message: "✓ Message copied" });
            setTimeout(() => setCopied(false), 1400).unref?.();
        } catch (error) {
            show({
                variant: "error",
                message: error instanceof Error ? error.message : "Failed to copy message",
            });
        }
    };

return (
    <box
      width="100%"
      marginTop={1}
      marginBottom={1}
      border={["top", "bottom", "left", "right"]}
      borderColor={mode === Mode.PLAN ? colors.planMode : colors.primary}
      backgroundColor={colors.surface}
      paddingX={1}
      flexDirection="row"
      onMouseDown={() => {
        void handleCopy();
      }}
    >
      <text attributes={TextAttributes.BOLD} fg={mode === Mode.PLAN ? colors.planMode : colors.primary}>› </text>
      <text>{message}</text>
      {copied && (
        <box flexGrow={1} alignItems="flex-end">
          <text
            selectable={false}
            fg={colors.success}
            attributes={TextAttributes.DIM}
          >
            ✓ Copied
          </text>
        </box>
      )}
    </box>
)






}
