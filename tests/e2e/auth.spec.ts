import { test, expect } from "@playwright/test";

test("registro con email y contraseña: crea la sesión y lleva a dar de alta la tienda", async ({ page, context }) => {
  const email = `nuevo-${Date.now()}@tienda.test`;
  await page.goto("/signup");
  await page.getByLabel("Email de trabajo").fill(email);
  await page.getByLabel("Contraseña").fill("corta");
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  // El navegador exige 10 caracteres antes de enviar
  await expect(page).toHaveURL(/\/signup/);
  await page.getByLabel("Contraseña").fill("una-contraseña-segura");
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page).toHaveURL(/\/onboarding/);
  const cookie = (await context.cookies()).find((c) => c.name === "mb_session");
  expect(cookie?.httpOnly).toBe(true);
  // Mismo email otra vez: error claro
  await context.clearCookies();
  await page.goto("/signup");
  await page.getByLabel("Email de trabajo").fill(email.toUpperCase());
  await page.getByLabel("Contraseña").fill("una-contraseña-segura");
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page.getByText("Ya existe una cuenta con ese email")).toBeVisible();
});
