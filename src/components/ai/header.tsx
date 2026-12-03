import { PageHeader, Tabs } from "@/components/ui";

export function AiHeader({ active, actions }: { active: string; actions?: React.ReactNode }) {
  return (
    <PageHeader title="Asistente IA" description="Cómo habla, qué puede decidir solo y qué sabe. Los precios, el stock y los plazos nunca salen de aquí: se leen del catálogo y la logística." actions={actions}>
      <Tabs active={active} items={[
        { href: "/ai", label: "Comportamiento" },
        { href: "/ai/negotiation", label: "Negociación" },
        { href: "/ai/knowledge", label: "Conocimiento" },
      ]} />
    </PageHeader>
  );
}
