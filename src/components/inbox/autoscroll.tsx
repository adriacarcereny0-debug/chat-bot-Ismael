"use client";
import { useEffect, useRef } from "react";

/** Mantiene el hilo abajo al llegar mensajes, salvo que el usuario esté leyendo arriba. */
export function AutoScroll({ children, count }: { children: React.ReactNode; count: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [count]);
  return (
    <div
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="flex-1 overflow-y-auto bg-[#f6f5f2] px-3 py-4 md:px-6"
    >
      {children}
    </div>
  );
}
