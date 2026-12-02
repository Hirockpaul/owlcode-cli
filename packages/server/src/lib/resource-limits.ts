function positiveInteger(name: string, fallback: number) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

export const RESOURCE_LIMITS = {
  maxPromptCharacters: positiveInteger("OWLCODE_MAX_PROMPT_CHARACTERS", 50_000),
  maxRequestBytes: positiveInteger("OWLCODE_MAX_REQUEST_BYTES", 1_048_576),
  maxSerializedToolResultBytes: positiveInteger("OWLCODE_MAX_TOOL_RESULT_BYTES", 1_048_576),
  maxToolContextCharacters: positiveInteger("OWLCODE_MAX_TOOL_CONTEXT_CHARACTERS", 64_000),
  authenticatedRequestsPerMinute: positiveInteger("OWLCODE_AUTH_REQUESTS_PER_MINUTE", 30),
  unauthenticatedRequestsPerMinute: positiveInteger("OWLCODE_IP_REQUESTS_PER_MINUTE", 60),
  maxConcurrentGenerationsPerUser: positiveInteger("OWLCODE_MAX_GENERATIONS_PER_USER", 2),
  maxConcurrentGenerationsPerSession: positiveInteger("OWLCODE_MAX_GENERATIONS_PER_SESSION", 1),
  generationTimeoutMs: positiveInteger("OWLCODE_GENERATION_TIMEOUT_MS", 600_000),
  maxGeneratedCharacters: positiveInteger("OWLCODE_MAX_GENERATED_CHARACTERS", 1_000_000),
  maxAgentSteps: 50,
  reservedOutputTokens: positiveInteger("OWLCODE_RESERVED_OUTPUT_TOKENS", 24_576),
  contextSafetyMarginTokens: positiveInteger("OWLCODE_CONTEXT_SAFETY_MARGIN_TOKENS", 4_096),
} as const;

