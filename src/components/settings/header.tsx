import { PageHeader, Tabs } from "@/components/ui";

export function SettingsHeader({ active, title = "Ajustes", description, tabs = true }: { active: string; title?: string; description?: string; tabs?: boolean }) {
  return (
    <PageHeader title={title} description={description}>
      {tabs && <Tabs active={active} items={[
        { href: "/settings", label: "Empresa" },
        { href: "/settings/team", label: "Equipo" },
        { href: "/settings/whatsapp", label: "WhatsApp" },
        { href: "/settings/safety", label: "Seguridad comercial" },
        { href: "/settings/integrations", label: "Integraciones" },
        { href: "/settings/security", label: "Seguridad" },
        { href: "/settings/quick-replies", label: "Respuestas rápidas" },
        { href: "/settings/limits", label: "Uso y límites" },
        { href: "/settings/data", label: "Datos y RGPD" },
      ]} />}
    </PageHeader>
  );
}
