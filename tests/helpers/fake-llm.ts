import { setProviderFactory, type LLMProvider, type LLMSession, type NeutralMessage, type SessionConfig, type ToolCall, type TurnResult } from "@/ai/providers";

/**
 * Proveedor de IA simulado y determinista. El "guion" recibe el estado del
 * turno (texto del cliente, resultados de herramientas previos) y decide qué
 * herramientas llamar o qué responder, como haría el modelo real.
 */
export interface ScriptState {
  customerText: string;
  systemNotes: string[];
  toolResults: { name: string; content: string; isError?: boolean }[];
  iteration: number;
  config: SessionConfig;
}
export type Script = (s: ScriptState) => { tools?: Omit<ToolCall, "id">[]; text?: string; refusal?: boolean } | Promise<{ tools?: Omit<ToolCall, "id">[]; text?: string; refusal?: boolean }>;

export const calls: { config: SessionConfig; state: ScriptState }[] = [];

function lastUserText(messages: NeutralMessage[]): string {
  const u = [...messages].reverse().find((m) => m.role === "user");
  if (!u || u.role !== "user") return "";
  return u.content.map((b) => (b.type === "text" ? b.text : "")).join(" ").replace(/<\/?customer_message>/g, "");
}

export function useFakeLLM(script: Script, opts: { failTimes?: number; error?: Error } = {}) {
  let failures = opts.failTimes ?? 0;
  calls.length = 0;
  const provider: LLMProvider = {
    name: "anthropic",
    createSession(cfg) {
      const state: ScriptState = { customerText: lastUserText(cfg.messages), systemNotes: cfg.messages.filter((m) => m.role === "system").map((m) => m.content as string), toolResults: [], iteration: 0, config: cfg };
      let pendingNames: Map<string, string> = new Map();
      calls.push({ config: cfg, state });
      const session: LLMSession = {
        async next(): Promise<TurnResult> {
          if (failures > 0) {
            failures--;
            throw opts.error ?? new Error("fallo simulado");
          }
          state.iteration++;
          const r = await script(state);
          const usage = { inputTokens: 1000, outputTokens: 80, cachedTokens: 3000, cacheWriteTokens: 0 };
          if (r.refusal) return { text: "", toolCalls: [], stopReason: "refusal", usage, model: cfg.model };
          if (r.tools?.length) {
            const toolCalls = r.tools.map((t, i) => ({ ...t, id: `tu_${state.iteration}_${i}` }));
            pendingNames = new Map(toolCalls.map((t) => [t.id, t.name]));
            return { text: "", toolCalls, stopReason: "tool_use", usage, model: cfg.model };
          }
          return { text: r.text ?? "", toolCalls: [], stopReason: "end_turn", usage, model: cfg.model };
        },
        addToolResults(results) {
          for (const r of results) state.toolResults.push({ name: pendingNames.get(r.id) ?? "?", content: r.content, isError: r.isError });
        },
        addSystemNote(text) {
          state.systemNotes.push(text);
        },
      };
      return session;
    },
    async complete(cfg) {
      return { text: `Resumen: ${lastUserText(cfg.messages).slice(0, 50)}`, toolCalls: [], stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 0, cacheWriteTokens: 0 }, model: cfg.model };
    },
  };
  setProviderFactory(async () => provider);
  return provider;
}

export function lastResult(s: ScriptState, name: string): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = [...s.toolResults].reverse().find((t) => t.name === name);
  return r ? JSON.parse(r.content) : null;
}
