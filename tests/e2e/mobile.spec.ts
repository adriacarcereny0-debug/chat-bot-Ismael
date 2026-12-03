import { test, expect } from "@playwright/test";
import { openConversation } from "./helpers";

test("panel usable en móvil: menú y bandeja", async ({ page }) => {
  await page.goto("/inbox");
  await expect(page.getByText("Laura Gómez").first()).toBeVisible();
  await page.getByRole("button", { name: "Abrir menú" }).click();
  await expect(page.getByRole("link", { name: /Catálogo/ })).toBeVisible();
  await page.getByRole("button", { name: "Cerrar menú" }).click();
  await openConversation(page, "Laura Gómez");
  await expect(page.getByLabel("Volver a la bandeja")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
