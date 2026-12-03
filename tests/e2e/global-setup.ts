import { spawn } from "node:child_process";
import { E2E_ENV } from "./env";

/** Arranca el worker de colas contra la base de datos de e2e (ya preparada por el webServer). */
export default async function globalSetup() {
  const worker = spawn("node", ["--import", "tsx", "src/worker/index.ts"], { env: { ...process.env, ...E2E_ENV }, stdio: ["ignore", "inherit", "inherit"] });
  return async () => {
    worker.kill("SIGTERM");
    await new Promise((r) => worker.once("exit", r));
  };
}
