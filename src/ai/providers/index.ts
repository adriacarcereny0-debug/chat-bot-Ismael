import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AnthropicProvider } from "./anthropic";
import { OpenAIProvider } from "./openai";
import type { LLMProvider } from "./types";

export * from "./types";

/** Claves: primero las propias de la empresa (cifradas), si no las de la plataforma. */
export async function providerKey(orgId: string, provider: "anthropic" | "openai"): Promise<string | null> {
  const [c] = await db()`select data_enc from integration_credentials where org_id = ${orgId} and provider = ${provider}`;
  if (c) return (JSON.parse(decrypt(c.data_enc)) as { apiKey: string }).apiKey;
  return (provider === "anthropic" ? env().ANTHROPIC_API_KEY : env().OPENAI_API_KEY) ?? null;
}

type Factory = (orgId: string, provider: "anthropic" | "openai") => Promise<LLMProvider | null>;

let override: Factory | null = null;
/** Permite inyectar un proveedor (pruebas / simulaciones). */
export function setProviderFactory(f: Factory | null) {
  override = f;
}

export async function getProvider(orgId: string, provider: "anthropic" | "openai"): Promise<LLMProvider | null> {
  if (override) return override(orgId, provider);
  const key = await providerKey(orgId, provider);
  if (!key) return null;
  return provider === "anthropic" ? new AnthropicProvider(key) : new OpenAIProvider(key);
}
