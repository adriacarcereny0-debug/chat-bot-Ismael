/** Capa neutral de proveedores de IA (Anthropic / OpenAI intercambiables). */

export type NeutralBlock =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; dataBase64: string };

export type NeutralMessage =
  | { role: "user"; content: NeutralBlock[] }
  | { role: "assistant"; content: string }
  | { role: "system"; content: string }; // instrucción de operador a mitad de conversación

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema (object)
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  id: string;
  content: string;
  isError?: boolean;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
}

export interface TurnResult {
  text: string;
  toolCalls: ToolCall[];
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "refusal" | "other";
  usage: Usage;
  model: string;
}

export interface SessionConfig {
  model: string;
  /** Instrucciones estables (cacheables). */
  system: string;
  messages: NeutralMessage[];
  tools: ToolDef[];
  maxTokens: number;
  effort: "low" | "medium" | "high";
}

/** Sesión de un turno con bucle de herramientas; conserva el historial nativo. */
export interface LLMSession {
  next(): Promise<TurnResult>;
  addToolResults(results: ToolResult[]): void;
  addSystemNote(text: string): void;
}

export interface LLMProvider {
  readonly name: "anthropic" | "openai";
  createSession(cfg: SessionConfig): LLMSession;
  /** Llamada simple sin herramientas (resúmenes, descripciones de imagen). */
  complete(cfg: Omit<SessionConfig, "tools">): Promise<TurnResult>;
}

export class ProviderError extends Error {
  constructor(message: string, public readonly retryable: boolean, public readonly cause?: unknown) {
    super(message);
    this.name = "ProviderError";
  }
}
