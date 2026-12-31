import { MAX_BODY_BYTES } from "./ingest.ts";
import { SCHEMES } from "./signatures.ts";
import { PAGE_SIZE, type Destination, type EventDetail, type EventSummary, type Status } from "./store.ts";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]!);
}

class Html {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
}

/** Plantilla que escapa todo lo que se interpola, salvo lo que ya salió de otra plantilla. */
function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  const render = (value: unknown): string =>
    value instanceof Html ? value.text : Array.isArray(value) ? value.map(render).join("") : escapeHtml(value);
  return new Html(strings.reduce((out, part, index) => out + render(values[index - 1]) + part));
}

export const STYLES = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { max-width: 70rem; margin: 0 auto; padding: 1rem; }
nav a { margin-right: 1rem; }
.cards { display: flex; flex-wrap: wrap; gap: .75rem; margin: 1rem 0; }
.card { border: 1px solid #8886; border-radius: .5rem; padding: .75rem 1.25rem; text-decoration: none; color: inherit; }
.card strong { display: block; font-size: 1.8rem; }
.card[aria-current] { border-width: 3px; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: .4rem .6rem; border-bottom: 1px solid #8884; vertical-align: top; }
.delivered { color: #1a7f37; } .pending { color: #9a6700; } .dead { color: #cf222e; font-weight: bold; }
label { display: block; margin: .75rem 0; }
input, select { display: block; font: inherit; padding: .4rem; width: min(30rem, 100%); box-sizing: border-box; }
button { font: inherit; min-height: 44px; padding: .3rem .8rem; cursor: pointer; }
pre { overflow: auto; padding: .75rem; border: 1px solid #8886; border-radius: .5rem; white-space: pre-wrap; word-break: break-all; }
.error { color: #cf222e; }
@media (max-width: 45rem) {
  thead { display: block; position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tr { display: block; padding: .5rem 0; border-bottom: 1px solid #8886; }
  td { display: flex; gap: .75rem; padding: .2rem 0; border: 0; overflow-wrap: anywhere; }
  td::before { content: attr(data-label); flex: 0 0 5.5rem; color: CanvasText; font-weight: normal; opacity: .75; }
  td:empty { display: none; }
}
`;

const LABELS: Record<Status, string> = { pending: "Esperando", delivered: "Entregado", dead: "Falló" };

const time = (ms: number) => new Date(ms).toLocaleString("es", { dateStyle: "short", timeStyle: "medium" });

function page(title: string, content: Html, refresh = false): string {
  return html`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh ? html`<meta http-equiv="refresh" content="5">` : ""}
<title>${title} · Recado</title>
<link rel="stylesheet" href="/estilo.css">
</head>
<body>
<header><h1>Recado</h1><nav><a href="/">Avisos</a><a href="/destinos">Destinos</a></nav></header>
<main>${content}</main>
</body>
</html>`.text;
}

function retryButton(event: EventSummary): Html | string {
  if (event.status === "delivered") return "";
  return html`<form method="post" action="/avisos/${event.id}/reintentar">
<button aria-label="Reintentar aviso ${event.id}">Reintentar</button></form>`;
}

function detailOf(event: EventSummary): string {
  if (event.status === "delivered") return time(event.deliveredAt!);
  const next = event.status === "pending" ? `Próximo intento: ${time(event.nextAttemptAt)}. ` : "";
  return next + (event.lastError ? `Último error: ${event.lastError}` : "");
}

export function eventsPage(events: EventSummary[], counts: Record<Status, number>, filter?: Status): string {
  const total = counts.pending + counts.delivered + counts.dead;
  const card = (label: string, amount: number, status?: Status) =>
    html`<a class="card" href="${status ? `/?estado=${status}` : "/"}" ${filter === status ? html`aria-current="page"` : ""}>
<strong>${amount}</strong>${label}</a>`;
  const rows = events.map(
    (event) => html`<tr>
<td data-label="Aviso"><a href="/avisos/${event.id}">#${event.id}</a></td>
<td data-label="Llegó">${time(event.receivedAt)}</td>
<td data-label="Destino">${event.destination}</td>
<td data-label="Estado" class="${event.status}">${LABELS[event.status]}</td>
<td data-label="Intentos">${event.attempts}</td>
<td data-label="Detalle">${detailOf(event)}</td>
<td data-label="">${retryButton(event)}</td>
</tr>`,
  );
  const older = `/?${filter ? `estado=${filter}&` : ""}antes=${events.at(-1)?.id}`;
  const table = html`<div class="scroll"><table>
<thead><tr><th>Aviso</th><th>Llegó</th><th>Destino</th><th>Estado</th><th>Intentos</th><th>Detalle</th><th>Acción</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<p>${events.length} avisos en esta página, del más reciente al más antiguo. Se actualiza cada 5 segundos.
${events.length === PAGE_SIZE ? html`<a href="${older}">Ver anteriores</a>` : ""}</p>`;
  return page(
    "Avisos",
    html`<div class="cards">${card("Llegaron", total)}${card("Entregados", counts.delivered, "delivered")}
${card("Esperando", counts.pending, "pending")}${card("Fallaron", counts.dead, "dead")}</div>
${events.length ? table : html`<p>No hay avisos aquí todavía. Para recibir el primero, <a href="/destinos">crea un destino</a> y copia su dirección.</p>`}`,
    true,
  );
}

export function eventPage(event: EventDetail): string {
  const headers = Object.entries(event.headers).map(([name, value]) => `${name}: ${value}`).join("\n");
  return page(
    `Aviso #${event.id}`,
    html`<h2>Aviso #${event.id}</h2>
<p><span class="${event.status}">${LABELS[event.status]}</span> · destino ${event.destination} · ${event.attempts} intentos</p>
<p>Identificador: <code>${event.key}</code></p>
<p>${detailOf(event)}</p>
${retryButton(event)}
<h3>Cabeceras</h3><pre>${headers}</pre>
<h3>Cuerpo</h3><pre>${event.body.toString("utf8")}</pre>`,
  );
}

export type FormValues = { name?: string; url?: string; scheme?: string };

export function destinationsPage(destinations: Destination[], inUrl: string, error = "", values: FormValues = {}): string {
  const rows = destinations.map(
    (destination) => html`<tr><td data-label="Nombre">${destination.name}</td><td data-label="Entrega a">${destination.url}</td>
<td data-label="Firma">${destination.scheme}</td><td data-label="Recibe en"><code>${inUrl}/in/${destination.name}</code></td></tr>`,
  );
  const options = SCHEMES.map((scheme) => html`<option ${values.scheme === scheme ? html`selected` : ""}>${scheme}</option>`);
  return page(
    "Destinos",
    html`<h2>Destinos</h2>
${destinations.length
  ? html`<div class="scroll"><table><thead><tr><th>Nombre</th><th>Entrega a</th><th>Firma</th><th>Envía los avisos a</th></tr></thead>
<tbody>${rows}</tbody></table></div>`
  : html`<p>Crea el primero.</p>`}
<h2>Nuevo destino</h2>
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<form method="post" action="/destinos">
<label>Nombre (minúsculas, números y guiones)
<input name="name" required pattern="[a-z0-9\\-]{1,40}" value="${values.name ?? ""}"></label>
<label>Dirección a la que entregar
<input name="url" type="url" required placeholder="http://localhost:3000/webhooks" value="${values.url ?? ""}"></label>
<label>Tipo de firma<select name="scheme">${options}</select></label>
<label>Clave de firma (mínimo 16 caracteres; no se vuelve a mostrar)
<input name="secret" type="password" required minlength="16" autocomplete="off"></label>
<button>Crear destino</button>
</form>
<p>Cada aviso puede pesar hasta ${MAX_BODY_BYTES / 1024 / 1024} MB.</p>`,
  );
}
