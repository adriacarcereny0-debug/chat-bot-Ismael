export default function PagoLayout({ children }: { children: React.ReactNode }) {
  return <main className="grid min-h-dvh place-items-center bg-bg px-6"><div className="w-full max-w-sm text-center">{children}</div></main>;
}
