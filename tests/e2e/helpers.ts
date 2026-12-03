import type { Page } from "@playwright/test";

/** Abre una conversación desde la bandeja y espera a la navegación (evita clics antes de hidratar). */
export async function openConversation(page: Page, name: string) {
  await page.getByRole("link", { name: new RegExp(name) }).first().click();
  await page.waitForURL(/\/inbox\/[0-9a-f-]{36}/);
}
