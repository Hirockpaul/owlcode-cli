import { useEffect, useMemo, useState } from "react";
import prettyMs from "pretty-ms";
import { EmptyBorder } from "../border";
import { useTheme } from "../../providers/theme";
import type { Message } from "../../hooks/use-chat";
import type { ModeType } from "@owlcode/shared";
import { SyntaxStyle, TextAttributes } from "@opentui/core";
import { copyToClipboard } from "../../lib/clipboard";
import { useToast } from "../../providers/toast";
import { summarizeToolOutput } from "../../lib/ui-metrics";

type ClientMessagePart = Message["parts"][number];
type ToolPart = Extract<ClientMessagePart, { type: `tool-${string}` | "dynamic-tool" }>;

type Props = {
  parts: ClientMessagePart[];
  model: string;
  mode: ModeType;
  durationMs?: number;
  streaming?: boolean;
  canRegenerate?: boolean;
  onRegenerate?: () => void;
};

function formatToolName(name: string): string {
  const labels: Record<string, string> = {
    readFile: "Read",
    listDirectory: "List",
    grep: "Search",
    glob: "Glob",
    writeFile: "Write",
    editFile: "Edit",
    bash: "Bash",
  };
  if (labels[name]) return labels[name];
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
};

function isToolPart(part: ClientMessagePart): part is ToolPart {
  return part.type.startsWith("tool-");
};

function isTextPart(part: ClientMessagePart): part is ClientMessagePart & { type: "text"; text: string } {
  return part.type === "text" && "text" in part;
}

function formatToolArgs(tc: ToolPart): string {
  if (!("input" in tc) || tc.input == null) return "";
  if (typeof tc.input !== "object") return String(tc.input);

  const input = tc.input as Record<string, unknown>;
  const path = typeof input.path === "string" ? input.path : null;
  const pattern = typeof input.pattern === "string" ? input.pattern : null;
  if (path) return pattern ? `${path}, ${pattern}` : path;

  return Object.entries(input)
    .filter(([key]) => !["content", "oldString", "newString"].includes(key))
    .map(([key, value]) => {
      const rendered =
        value == null || typeof value !== "object"
          ? String(value)
          : JSON.stringify(value);

      return `${key}: ${rendered.length > 80 ? `${rendered.slice(0, 77)}…` : rendered}`;
    })
    .join(", ");
}

function toolStatus(part: ToolPart, colors: ReturnType<typeof useTheme>["colors"]) {
  if (part.state === "output-error") return { symbol: "×", color: colors.error };
  if (part.state === "output-available") return { symbol: "●", color: colors.success };
  return { symbol: "○", color: colors.thinking };
}

function getToolInputValue(input: unknown, key: string) {
  if (!input || typeof input !== "object") return null;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

function getEditPreviewLines(part: ToolPart) {
  if (part.type !== "tool-editFile") return null;

  const oldString = getToolInputValue(part.input, "oldString");
  const newString = getToolInputValue(part.input, "newString");
  if (oldString == null || newString == null) return null;

  return [
    ...oldString.split("\n").map((line) => ({ kind: "removed" as const, text: `- ${line}` })),
    ...newString.split("\n").map((line) => ({ kind: "added" as const, text: `+ ${line}` })),
  ].slice(0, 80);
}

type PartGroup = {
  type: ClientMessagePart["type"];
  parts: ClientMessagePart[];
  key: string;
};

function groupConsecutiveParts(parts: ClientMessagePart[]): PartGroup[] {
  const groups: PartGroup[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const lastGroup = groups[groups.length - 1];

     if (lastGroup && lastGroup.type === part.type) {
      lastGroup.parts.push(part);
     } else {
      const key = 
        isToolPart(part) ? `group-tc-${part.toolCallId}` : `group-${part.type}-${i}`;
      groups.push({ type: part.type, parts: [part], key });
     }
  }

  return groups;
};

export function BotMessage({ 
  parts,
  durationMs,
  streaming = false,
  canRegenerate = false,
  onRegenerate,
}: Props) {
  const { colors } = useTheme();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const markdownStyle = useMemo(() => SyntaxStyle.fromStyles({
    default: { fg: "#E7E7E7" },
    conceal: { fg: colors.dimSeparator, dim: true },
    "markup.heading": { fg: colors.primary, bold: true },
    "markup.strong": { fg: "#E7E7E7", bold: true },
    "markup.italic": { fg: "#A0A0A0", italic: true },
    "markup.strikethrough": { fg: "#666666", dim: true },
    "markup.raw": { fg: colors.primary },
    "markup.link": { fg: colors.primary },
    "markup.link.label": { fg: colors.primary },
    "markup.link.url": { fg: colors.dimSeparator, underline: true },
    "markup.list": { fg: colors.primary },
    "markup.quote": { fg: "#A0A0A0", italic: true },
    // Classic Monokai syntax colors for fenced code blocks. OpenTUI resolves
    // Tree-sitter capture names from the most specific entry to the base name.
    comment: { fg: "#75715E", italic: true },
    keyword: { fg: "#F92672" },
    "keyword.function": { fg: "#F92672" },
    "keyword.operator": { fg: "#F92672" },
    "keyword.return": { fg: "#F92672" },
    string: { fg: "#E6DB74" },
    "string.escape": { fg: "#AE81FF" },
    number: { fg: "#AE81FF" },
    boolean: { fg: "#AE81FF" },
    constant: { fg: "#AE81FF" },
    function: { fg: "#A6E22E" },
    "function.call": { fg: "#A6E22E" },
    "function.method": { fg: "#A6E22E" },
    constructor: { fg: "#A6E22E" },
    type: { fg: "#66D9EF", italic: true },
    "type.builtin": { fg: "#66D9EF", italic: true },
    variable: { fg: "#F8F8F2" },
    "variable.builtin": { fg: "#66D9EF", italic: true },
    "variable.parameter": { fg: "#FD971F", italic: true },
    property: { fg: "#A6E22E" },
    operator: { fg: "#F92672" },
    tag: { fg: "#F92672" },
    attribute: { fg: "#A6E22E" },
    punctuation: { fg: "#F8F8F2" },
  }), [colors]);
  const copyText = useMemo(() => {
    return parts
      .filter(isTextPart)
      .map((part) => part.text)
      .join("");
  }, [parts]);

  useEffect(() => {
    return () => markdownStyle.destroy();
  }, [markdownStyle]);

  const handleCopy = async () => {
    if (!copyText.trim()) return;

    try {
      await copyToClipboard(copyText);
      setCopied(true);
      toast.show({ variant: "success", message: "✓ Response copied" });
      setTimeout(() => setCopied(false), 1400).unref?.();
    } catch (err) {
      toast.show({
        variant: "error",
        message: err instanceof Error ? err.message : "Failed to copy response",
      });
    }
  };

  return (
    <box width="100%" paddingX={1} paddingBottom={1}>
      {groupConsecutiveParts(parts).map((group, i) => (
        <box key={group.key} width="100%" paddingTop={i === 0 ? 0 : 1} paddingLeft={1}>
          {group.parts.map((part, j) => {
            if (part.type === "reasoning") {
              return (
                <box
                  key={`reasoning-${j}`}
                  border={["left"]}
                  borderColor={colors.thinkingBorder}
                  customBorderChars={{
                    ...EmptyBorder,
                    vertical: "│",
                  }}
                  width="100%"
                  paddingLeft={1}
                >
                  <text attributes={TextAttributes.DIM}>
                    <em fg={colors.thinking}>▸ Thinking ·</em> {part.text}
                  </text>
                </box>
              );
            }

            if (isToolPart(part)) {
              const toolName = part.type.slice("tool-".length);
              const editPreviewLines = getEditPreviewLines(part);
              const status = toolStatus(part, colors);
              const summary = summarizeToolOutput(part.state, part.output);

              return (
                <box
                  key={part.toolCallId}
                  width="100%"
                  paddingLeft={0}
                  paddingTop={j === 0 ? 0 : 1}
                >
                  <text>
                    <span fg={status.color}>{status.symbol}</span>{" "}
                    <em>{formatToolName(toolName)}</em>
                    {formatToolArgs(part) ? `(${formatToolArgs(part)})` : ""}
                    {part.state !== "output-available" && part.state !== "output-error" ? " …" : ""}
                  </text>
                  {(summary || part.errorText) && <text attributes={TextAttributes.DIM} fg={part.errorText ? colors.error : undefined}>  └ {part.errorText ?? summary}</text>}
                  {editPreviewLines && (
                    <box paddingTop={1} width="100%">
                      <text attributes={TextAttributes.DIM} fg={colors.info}>
                        Edit preview:
                      </text>
                      <box paddingTop={1} width="100%">
                        {editPreviewLines.map((line, index) => (
                          <text
                            key={`${line.kind}-${index}`}
                            fg={line.kind === "removed" ? colors.error : colors.success}
                          >
                            {line.text}
                          </text>
                        ))}
                      </box>
                    </box>
                  )}
                </box>
              );
            }

            if (part.type === "text") {
              return (
                <box key={`text-${j}`} width="100%">
                  <markdown
                    content={part.text}
                    syntaxStyle={markdownStyle}
                    conceal
                    streaming={streaming}
                    width="100%"
                    internalBlockMode="top-level"
                  />
                </box>
              );
            }
            
            return null;
          })}
        </box>
      ))}

      {((copyText.trim().length > 0) || canRegenerate) && !streaming && (
        <box paddingLeft={1} paddingTop={1} width="100%" flexDirection="row" gap={2}>
          {durationMs != null && (
            <text attributes={TextAttributes.DIM}>{prettyMs(durationMs)}</text>
          )}
          {copyText.trim().length > 0 && (
            <box
              flexDirection="row"
              flexShrink={0}
              onMouseDown={() => {
                void handleCopy();
              }}
            >
              <text
                selectable={false}
                fg={copied ? colors.success : colors.info}
                attributes={TextAttributes.DIM}
              >
                {copied ? "✓ Copied" : "Copy"}
              </text>
            </box>
          )}
          {canRegenerate && onRegenerate && (
            <box
              flexDirection="row"
              flexShrink={0}
              onMouseDown={() => {
                onRegenerate();
              }}
            >
              <text
                selectable={false}
                fg={colors.info}
                attributes={TextAttributes.DIM}
              >
                Regenerate
              </text>
            </box>
          )}
        </box>
      )}

    </box>
  );
};
