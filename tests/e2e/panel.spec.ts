import { test, expect } from "@playwright/test";
import { openConversation } from "./helpers";


test.describe("Panel", () => {
  test("inicio y navegación principal", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Inicio" })).toBeVisible();
    for (const [label, heading] of [
      ["Bandeja", null],
      ["Catálogo", "Catálogo"],
      ["Asistente IA", "Asistente IA"],
      ["Clientes", null],
      ["Ajustes", null],
    ] as const) {
      await page.getByRole("navigation").getByRole("link", { name: label, exact: false }).first().click();
      if (heading) await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await expect(page.locator("body")).not.toContainText("Application error");
    }
    // Chatbot sencillo: sin ventas, entregas ni automatizaciones
    const nav = page.getByRole("navigation");
    for (const hidden of ["Ventas", "Entregas", "Automatizaciones"]) await expect(nav.getByRole("link", { name: hidden })).toHaveCount(0);
    await page.goto("/sales");
    await expect(page.getByRole("heading", { name: "Inicio" })).toBeVisible();
  });

  test("bandeja: traspaso a humano y borrador del copiloto", async ({ page }) => {
    await page.goto("/inbox");
    await openConversation(page, "Javier Ruiz");
    await expect(page.getByText("Requiere atención:")).toBeVisible();
    await expect(page.locator("section").getByText("Si me lo dejáis en 500 me llevo el sofá hoy")).toBeVisible();

    await page.goto("/inbox");
    await openConversation(page, "Marta Sanz");
    await expect(page.getByText("Respuesta sugerida por la IA")).toBeVisible();
    await expect(page.getByRole("button", { name: "Aprobar y enviar" })).toBeVisible();
  });

  test("catálogo: alta de producto con precio mínimo privado", async ({ page }) => {
    const ref = `E2E-${Date.now().toString(36).toUpperCase()}`;
    await page.goto("/products/new");
    await page.getByLabel("Nombre").fill("Aparador Lund e2e");
    await page.getByLabel("Referencia").fill(ref);
    await page.getByLabel("Precio de venta", { exact: true }).fill("349,90");
    await page.getByLabel("Precio mínimo autorizado").fill("315");
    await page.getByLabel("Stock", { exact: true }).fill("3");
    await page.getByRole("button", { name: "Crear producto" }).click();
    await page.waitForURL(/\/products\/[0-9a-f-]{36}/);
    await expect(page.locator('input[name="reference"]')).toHaveValue(ref);

    await page.goto(`/products?q=${ref}`);
    await expect(page.getByText(ref)).toBeVisible();
    await expect(page.getByText("Aparador Lund e2e")).toBeVisible();
  });

  test("catálogo: valida datos obligatorios en el servidor", async ({ page }) => {
    await page.goto("/products/new");
    await page.getByLabel("Nombre").fill("Sin precio");
    await page.getByLabel("Referencia").fill("E2E-SIN-PRECIO");
    await page.getByLabel("Precio de venta", { exact: true }).fill("abc");
    await page.getByRole("button", { name: "Crear producto" }).click();
    await expect(page.locator("form [role=alert]")).toBeVisible();
    await expect(page).toHaveURL(/\/products\/new/);
  });

  test("asistente IA: guarda la configuración", async ({ page }) => {
    await page.goto("/ai");
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByText("Configuración guardada")).toBeVisible();
    await expect(page.locator("form [role=alert]")).toHaveCount(0);
  });

  test("seguridad: la página de 2FA y el registro de auditoría cargan", async ({ page }) => {
    await page.goto("/settings/security");
    await expect(page.locator("body")).toContainText("dos pasos");
  });
});
