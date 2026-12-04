import { test, expect } from "@playwright/test";

test.describe("Puesta en marcha y seguridad comercial", () => {
  test("asistente de puesta en marcha (6 pasos) y simulador sin envíos reales", async ({ page }) => {
    await page.goto("/setup");
    await expect(page.getByRole("heading", { name: "Puesta en marcha" })).toBeVisible();
    await expect(page.locator("ol > li")).toHaveCount(6);
    await expect(page.getByText("Transporte", { exact: true })).toHaveCount(0);
    // Saludo: respuesta directa desde los datos de la tienda (no necesita clave de IA)
    await page.getByLabel("Mensaje de prueba").fill("hola");
    await page.getByRole("button", { name: "Enviar" }).click();
    await expect(page.getByText(/asistente virtual/).first()).toBeVisible();
    await expect(page.getByText("modelo sin IA").first()).toBeVisible();
    // La conversación de prueba no aparece en la bandeja
    await page.goto("/inbox");
    await expect(page.getByText("Cliente de prueba")).toHaveCount(0);
    await page.goto("/setup");
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Reiniciar la prueba" }).click();
    await expect(page.getByText("Aún no hay mensajes")).toBeVisible();
  });

  test("parada de emergencia y reactivación", async ({ page }) => {
    await page.goto("/settings/safety");
    await expect(page.getByRole("heading", { name: "Parada de emergencia" })).toBeVisible();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Detener la IA ahora" }).click();
    await expect(page.getByText(/IA detenida\. \d+ mensaje/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("link", { name: /IA detenida · reanudar/ })).toBeVisible();
    await page.getByRole("button", { name: "Reactivar la IA" }).click();
    await expect(page.getByText(/IA reactivada/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Parada de emergencia" })).toBeVisible();
  });

  test("límites de gasto: el diario no puede superar al mensual", async ({ page }) => {
    await page.goto("/settings/safety");
    await page.getByLabel("Límite diario (USD)").fill("500");
    await page.getByLabel("Límite mensual (USD)").fill("100");
    await page.getByRole("button", { name: "Guardar límites" }).click();
    await expect(page.getByText("El límite diario no puede superar al mensual.")).toBeVisible();
  });
});
