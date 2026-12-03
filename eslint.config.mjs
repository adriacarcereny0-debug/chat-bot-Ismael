import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Las filas de postgres.js no están tipadas: se validan con zod en los puntos de entrada.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    // Componentes de servidor: se renderizan por petición, leer la hora actual es correcto.
    files: ["src/app/**/page.tsx", "src/app/**/layout.tsx"],
    rules: { "react-hooks/purity": "off" },
  },
  {
    // Rutas /api/* (descargas): no son páginas, <Link> no aplica.
    files: ["src/app/(panel)/settings/data/page.tsx"],
    rules: { "@next/next/no-html-link-for-pages": "off" },
  },
  {
    files: ["tests/**"],
    rules: { "react-hooks/rules-of-hooks": "off" },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "playwright-report/**", "test-results/**"]),
]);
