import { PageHeader, Tabs } from "@/components/ui";

export function LogisticsHeader({ active }: { active: string }) {
  return (
    <PageHeader title="Entregas" description="Zonas, tarifas y franjas reales. La IA sólo ofrece fechas con capacidad libre y nunca promete un plazo que no salga de aquí.">
      <Tabs active={active} items={[{ href: "/logistics", label: "Zonas y tarifas" }, { href: "/logistics/slots", label: "Franjas de reparto" }]} />
    </PageHeader>
  );
}
