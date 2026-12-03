import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Empty, Field, Input, Notice, Page, Select, Table, Td, Th, buttonClass } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { AiHeader } from "@/components/ai/header";
import { KB_KINDS, KbEditor } from "@/components/ai/kb-editor";
import { kbOp, uploadKbFile } from "@/server/actions/ai";
import { searchKnowledge } from "@/domain/kb/service";
import { providerKey } from "@/ai/providers";
import { relTime } from "@/lib/format";

export const metadata = { title: "Conocimiento" };

export default async function KnowledgePage({ searchParams }: { searchParams: Promise<{ kind?: string; edit?: string; test?: string; archived?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const sql = db();
  const kind = sp.kind && KB_KINDS[sp.kind] ? sp.kind : null;
  const docs = await sql`select d.id, d.kind, d.title, d.question, d.status, d.storage_path, d.updated_at, length(d.content) as size,
      (select count(*)::int from kb_chunks k where k.document_id = d.id) as chunks,
      (select count(*)::int from kb_chunks k where k.document_id = d.id and k.embedding is not null) as vectors
    from kb_documents d where d.org_id = ${ctx.orgId} ${kind ? sql`and d.kind = ${kind}` : sql``}
      ${sp.archived ? sql`` : sql`and d.status <> 'archived'`}
    order by d.updated_at desc limit 300`;
  const editing = sp.edit && /^[0-9a-f-]{36}$/i.test(sp.edit) ? (await sql`select id, kind, title, content, question from kb_documents where id = ${sp.edit} and org_id = ${ctx.orgId}`)[0] : null;
  const test = (sp.test ?? "").trim().slice(0, 300);
  const hits = test ? await searchKnowledge(ctx.orgId, test, 4) : [];
  const editable = can(ctx, "manager");
  const hasEmbeddings = !!(await providerKey(ctx.orgId, "openai"));
  return (
    <>
      <AiHeader active="/ai/knowledge" actions={editable && docs.length > 0 && (
        <ActionForm action={kbOp}><input type="hidden" name="op" value="reindex_all" /><SubmitButton variant="ghost" size="sm" pendingText="Reindexando…">Reindexar todo</SubmitButton></ActionForm>
      )} />
      <Page className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="grid min-w-0 content-start gap-4">
          {!hasEmbeddings && <Notice>Búsqueda por texto completo activa. Para búsqueda semántica (entiende sinónimos y paráfrasis) añade una clave de OpenAI en Ajustes → Integraciones y pulsa «Reindexar todo».</Notice>}
          <form className="flex flex-wrap gap-2">
            <Select name="kind" defaultValue={kind ?? ""} className="w-56">
              <option value="">Todos los tipos</option>
              {Object.entries(KB_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
            <label className="flex items-center gap-1.5 text-[13px] text-ink-2"><input type="checkbox" name="archived" value="1" defaultChecked={!!sp.archived} className="accent-[var(--color-accent)]" /> Incluir archivados</label>
            <button className={buttonClass("secondary")}>Filtrar</button>
          </form>
          {docs.length === 0 ? (
            <Empty title="La base de conocimiento está vacía">Añade preguntas frecuentes, políticas, argumentarios o sube PDFs. La IA sólo usa lo que esté aquí y en el catálogo.</Empty>
          ) : (
            <Table>
              <thead><tr><Th>Documento</Th><Th>Tipo</Th><Th>Índice</Th><Th className="w-0" /></tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id} className={d.status === "archived" ? "text-ink-3" : ""}>
                    <Td>
                      <Link href={`/ai/knowledge?edit=${d.id}`} className="font-medium hover:underline">{d.title}</Link>
                      <p className="text-[12px] text-ink-3">{d.question ? `«${d.question.slice(0, 80)}» · ` : ""}{relTime(d.updated_at)} · {Number(d.size).toLocaleString("es-ES")} car.{d.storage_path ? " · archivo original" : ""}</p>
                    </Td>
                    <Td><Badge>{KB_KINDS[d.kind] ?? (d.kind === "pdf" ? "PDF" : d.kind)}</Badge></Td>
                    <Td className="text-[12.5px] text-ink-2 tabular">
                      {d.status === "archived" ? "Archivado" : d.status === "error" ? <span className="text-danger">Error</span> : `${d.chunks} frag.${d.vectors ? " · semántico" : ""}`}
                    </Td>
                    <Td>
                      {editable && (
                        <div className="flex gap-1">
                          <ActionForm action={kbOp}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="op" value={d.status === "archived" ? "restore" : "archive"} /><SubmitButton variant="ghost" size="sm" pendingText="…">{d.status === "archived" ? "Reactivar" : "Archivar"}</SubmitButton></ActionForm>
                          <ActionForm action={kbOp}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="op" value="delete" /><ConfirmSubmit variant="ghost" message="¿Eliminar definitivamente este documento?">Eliminar</ConfirmSubmit></ActionForm>
                        </div>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </div>
        <aside className="grid content-start gap-8">
          <section className="grid gap-2">
            <h2 className="text-[13.5px] font-semibold">Probar la búsqueda</h2>
            <p className="text-[12.5px] text-ink-2">Escribe lo que preguntaría un cliente y comprueba qué fragmentos recibiría la IA.</p>
            <form className="flex gap-2"><Input name="test" defaultValue={test} placeholder="¿Puedo devolver un colchón?" /><button className={buttonClass("secondary")}>Buscar</button></form>
            {test && (hits.length === 0 ? <p className="text-[12.5px] text-warn">Nada relevante: la IA respondería que lo consulta con el equipo.</p> : (
              <ol className="grid gap-2">
                {hits.map((h, i) => (
                  <li key={i} className="rounded-md border border-line p-2.5 text-[12.5px]">
                    <p className="font-medium">{h.title}</p>
                    <p className="mt-0.5 line-clamp-4 whitespace-pre-wrap text-ink-2">{h.content}</p>
                  </li>
                ))}
              </ol>
            ))}
          </section>
          {editable && (
            <>
              <section className="grid gap-2">
                <h2 className="text-[13.5px] font-semibold">{editing ? "Editar documento" : "Nuevo documento"}</h2>
                {editing && <Link href="/ai/knowledge" className="text-[12.5px] text-accent hover:underline">Cancelar edición</Link>}
                <KbEditor key={editing?.id ?? "new"} doc={editing as never} />
              </section>
              <section className="grid gap-2">
                <h2 className="text-[13.5px] font-semibold">Subir archivo</h2>
                <ActionForm action={uploadKbFile} resetOnSuccess className="grid gap-2">
                  <Input type="file" name="file" accept=".pdf,.txt,.md,.csv,application/pdf,text/plain" required className="h-auto py-1.5" />
                  <Field label="Título (opcional)"><Input name="title" /></Field>
                  <Select name="kind" defaultValue="other">{Object.entries(KB_KINDS).filter(([k]) => !["faq", "approved_answer"].includes(k)).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
                  <div><SubmitButton size="sm" variant="secondary" pendingText="Procesando…">Subir e indexar</SubmitButton></div>
                </ActionForm>
                <p className="text-[12px] text-ink-3">PDF con texto, TXT, MD o CSV, hasta 15 MB. Los PDF escaneados (imagen) no se pueden leer.</p>
              </section>
            </>
          )}
        </aside>
      </Page>
    </>
  );
}
