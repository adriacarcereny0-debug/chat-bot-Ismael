import { PageHeader, Tabs } from "@/components/ui";
import { salesEnabled } from "@/lib/env";

export function AiHeader({ active, actions }: { active: string; actions?: React.ReactNode }) {
  return (
    <PageHeader title="Asistente IA" description="Cómo habla, qué puede decidir solo y qué sabe. Los precios y el stock nunca salen de aquí: se leen del catálogo." actions={actions}>
      <Tabs active={active} items={[
        { href: "/ai", label: "Comportamiento" },
        ...(salesEnabled() ? [{ href: "/ai/negotiation", label: "Negociación" }] : []),
        { href: "/ai/knowledge", label: "Conocimiento" },
      ]} />
    </PageHeader>
  );
}
