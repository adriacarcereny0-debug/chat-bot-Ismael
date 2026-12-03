import pino from "pino";

const level = process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info");

/** Logger estructurado. Redacta datos sensibles. */
export const logger = pino({
  level,
  base: { service: process.env.SERVICE_NAME ?? "mueblebot" },
  redact: {
    paths: ["*.access_token", "*.token", "*.apiKey", "*.authorization", "*.password", "headers.authorization", "*.phone", "*.wa_id"],
    censor: "[redactado]",
  },
});
