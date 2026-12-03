import OpenAI from "openai";
import { ProviderError, type LLMProvider, type LLMSession, type NeutralMessage, type SessionConfig, type ToolResult, type TurnResult } from "./types";

type Msg = OpenAI.Chat.Completions.ChatCompletionMessageParam;

function toNative(system: string, messages: NeutralMessage[]): Msg[] {
  const out: Msg[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "system") out.push({ role: "system", content: m.content });
    else if (m.role === "assistant") out.push({ role: "assistant", content: m.content });
    else
      out.push({
        role: "user",
        content: m.content.map((b) =>
          b.type === "text"
            ? { type: "text" as const, text: b.text }
            : { type: "image_url" as const, image_url: { url: `data:${b.mediaType};base64,${b.dataBase64}` } },
        ),
      });
  }
  return out;
}

export class OpenAIProvider implements LLMProvider {
  readonly name = "openai" as const;
  private client: OpenAI;

  constructor(apiKey: string, client?: OpenAI) {
    this.client = client ?? new OpenAI({ apiKey, maxRetries: 2, timeout: 90_000 });
  }

  private async call(cfg: SessionConfig, native: Msg[]): Promise<TurnResult> {
    try {
      const res = await this.client.chat.completions.create({
        model: cfg.model,
        messages: native,
        max_completion_tokens: cfg.maxTokens,
        reasoning_effort: cfg.effort,
        ...(cfg.tools.length
          ? { tools: cfg.tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.inputSchema } })), tool_choice: "auto" as const }
          : {}),
      });
      const choice = res.choices[0];
      const msg = choice.message;
      native.push(msg as Msg);
      const toolCalls = (msg.tool_calls ?? [])
        .filter((c) => c.type === "function")
        .map((c) => {
          const fn = (c as OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall).function;
          let input: unknown = {};
          try {
            input = JSON.parse(fn.arguments || "{}");
          } catch {
            input = { __invalid_json: fn.arguments };
          }
          return { id: c.id, name: fn.name, input };
        });
      const fr = choice.finish_reason;
      return {
        text: (msg.content ?? "").trim(),
        toolCalls,
        stopReason: fr === "tool_calls" ? "tool_use" : fr === "length" ? "max_tokens" : fr === "content_filter" ? "refusal" : "end_turn",
        model: res.model,
        usage: {
          inputTokens: (res.usage?.prompt_tokens ?? 0) - (res.usage?.prompt_tokens_details?.cached_tokens ?? 0),
          outputTokens: res.usage?.completion_tokens ?? 0,
          cachedTokens: res.usage?.prompt_tokens_details?.cached_tokens ?? 0,
          cacheWriteTokens: 0,
        },
      };
    } catch (e) {
      if (e instanceof OpenAI.RateLimitError || e instanceof OpenAI.InternalServerError || e instanceof OpenAI.APIConnectionError) {
        throw new ProviderError(`OpenAI temporalmente no disponible: ${e.message}`, true, e);
      }
      if (e instanceof OpenAI.APIError) throw new ProviderError(`OpenAI API ${e.status}: ${e.message}`, false, e);
      throw e;
    }
  }

  createSession(cfg: SessionConfig): LLMSession {
    const native = toNative(cfg.system, cfg.messages);
    const self = this;
    return {
      next: () => self.call(cfg, native),
      addToolResults(results: ToolResult[]) {
        for (const r of results) native.push({ role: "tool", tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content });
      },
      addSystemNote(text: string) {
        native.push({ role: "system", content: text });
      },
    };
  }

  complete(cfg: Omit<SessionConfig, "tools">): Promise<TurnResult> {
    return this.call({ ...cfg, tools: [] }, toNative(cfg.system, cfg.messages));
  }
}
