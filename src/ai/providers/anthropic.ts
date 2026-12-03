import Anthropic from "@anthropic-ai/sdk";
import { logger } from "@/lib/logger";
import { ProviderError, type LLMProvider, type LLMSession, type NeutralMessage, type SessionConfig, type ToolResult, type TurnResult } from "./types";

type BetaParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;

// Modelos con fallback de servidor ante rechazos de seguridad (refusal)
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1", "claude-opus-5"]);
// Modelos que aceptan mensajes "system" a mitad de conversación
const MIDCONV_SYSTEM_MODELS = /^(claude-(opus-5|opus-5-5|opus-4-8|sonnet-5-5|haiku-5-5|fable-5|mythos-5))/;

function toNative(messages: NeutralMessage[], model: string): BetaParam[] {
  const out: BetaParam[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      if (MIDCONV_SYSTEM_MODELS.test(model)) out.push({ role: "system", content: m.content } as unknown as BetaParam);
      else out.push({ role: "user", content: [{ type: "text", text: `<operator_note>${m.content}</operator_note>` }] });
      continue;
    }
    if (m.role === "assistant") {
      out.push({ role: "assistant", content: m.content || "…" });
      continue;
    }
    out.push({
      role: "user",
      content: m.content.map(
        (b): BetaBlockParam =>
          b.type === "text"
            ? { type: "text", text: b.text }
            : { type: "image", source: { type: "base64", media_type: b.mediaType as "image/jpeg", data: b.dataBase64 } },
      ),
    });
  }
  return out;
}

function mapStop(s: string | null | undefined): TurnResult["stopReason"] {
  if (s === "end_turn" || s === "tool_use" || s === "max_tokens" || s === "refusal") return s;
  return "other";
}

export class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic" as const;
  private client: Anthropic;
  private fallbackSupported = true;

  constructor(apiKey: string, client?: Anthropic) {
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 2, timeout: 90_000 });
  }

  private async call(cfg: SessionConfig, native: BetaParam[]): Promise<Anthropic.Beta.Messages.BetaMessage> {
    const useFallback = this.fallbackSupported && FALLBACK_MODELS.has(cfg.model);
    const params = {
      model: cfg.model,
      max_tokens: cfg.maxTokens,
      // Instrucciones estables primero y cacheadas; el historial usa caché automática
      system: [{ type: "text" as const, text: cfg.system, cache_control: { type: "ephemeral" as const } }],
      cache_control: { type: "ephemeral" as const },
      messages: native,
      output_config: { effort: cfg.effort },
      ...(cfg.tools.length
        ? {
            tools: cfg.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema })),
            tool_choice: { type: "auto" as const },
          }
        : {}),
      ...(useFallback ? { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const } : {}),
    };
    try {
      return await this.client.beta.messages.create(params as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
    } catch (e) {
      if (useFallback && e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message)) {
        logger.warn("Fallback de servidor no disponible; se reintenta sin él");
        this.fallbackSupported = false;
        return this.call(cfg, native);
      }
      if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError || e instanceof Anthropic.APIConnectionError) {
        throw new ProviderError(`Anthropic temporalmente no disponible: ${e.message}`, true, e);
      }
      if (e instanceof Anthropic.APIError) throw new ProviderError(`Anthropic API ${e.status}: ${e.message}`, (e.status ?? 0) >= 500, e);
      throw e;
    }
  }

  private toResult(res: Anthropic.Beta.Messages.BetaMessage): TurnResult {
    const text = res.content
      .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    const toolCalls = res.content
      .filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use")
      .map((b) => ({ id: b.id, name: b.name, input: b.input }));
    const u = res.usage;
    return {
      text,
      toolCalls,
      stopReason: mapStop(res.stop_reason),
      model: res.model,
      usage: {
        inputTokens: u.input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        cachedTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      },
    };
  }

  createSession(cfg: SessionConfig): LLMSession {
    const native = toNative(cfg.messages, cfg.model);
    let pendingResults: ToolResult[] | null = null;
    const call = (n: typeof native) => this.call(cfg, n);
    const toResult = (r: Awaited<ReturnType<typeof call>>) => this.toResult(r);
    return {
      async next() {
        if (pendingResults) {
          native.push({
            role: "user",
            content: pendingResults.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.content, is_error: r.isError ?? false })),
          });
          pendingResults = null;
        }
        const res = await call(native);
        // El contenido del asistente (incl. bloques de razonamiento) se devuelve sin modificar
        native.push({ role: "assistant", content: res.content as unknown as BetaBlockParam[] });
        return toResult(res);
      },
      addToolResults(results) {
        pendingResults = results;
      },
      addSystemNote(text) {
        native.push(...toNative([{ role: "system", content: text }], cfg.model));
      },
    };
  }

  async complete(cfg: Omit<SessionConfig, "tools">): Promise<TurnResult> {
    const res = await this.call({ ...cfg, tools: [] }, toNative(cfg.messages, cfg.model));
    return this.toResult(res);
  }
}
