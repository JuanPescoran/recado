# Recado

Recibe los avisos (webhooks) que te mandan GitHub, una pasarela de pagos u otro programa, comprueba su firma, los guarda y los entrega a tu aplicación, aunque esté caída un rato.

> **In English:** a small self-hosted webhook relay. It verifies GitHub, Stripe and Standard Webhooks signatures, stores each event in SQLite before answering, ignores duplicates, retries with exponential backoff, keeps dead events for manual retry, and has a web dashboard. TypeScript on Node 24, **zero runtime dependencies**, one command: `npm start`.

![Panel de Recado con avisos entregados y uno fallido](docs/panel.png)

## Pruébalo

Necesitas [Node.js](https://nodejs.org) 24.15 o superior. No hace falta `npm install` para usarlo.

```bash
npm run demo    # datos de ejemplo: un destino sano, uno inestable y uno caído
npm start       # tu Recado de verdad
```

El panel queda en <http://127.0.0.1:8788>.

## Uso

1. En **Destinos**, crea uno: nombre (`tienda`), dirección (`http://localhost:3000/webhooks`), tipo de firma y clave.
2. Configura al emisor para que mande sus avisos a `http://127.0.0.1:8787/in/tienda`, con la misma clave.
3. Mira en **Avisos** qué llegó, qué se entregó, qué espera y qué falló.

| Tipo de firma | Para | Identifica el repetido por |
|---|---|---|
| `github` | GitHub y quien firme con `X-Hub-Signature-256` | `X-GitHub-Delivery` (sin ella, el contenido) |
| `stripe` | Stripe | `id` del evento |
| `standard` | [Standard Webhooks](https://www.standardwebhooks.com/) (clave `whsec_…`) | `webhook-id` |

### Recibir desde internet

Recado solo escucha en tu computadora. Para probar con los servicios reales, usa su propia herramienta:

```bash
stripe listen --forward-to 127.0.0.1:8787/in/pagos
gh extension install cli/gh-webhook   # una vez
gh webhook forward --repo=usuario/repo --events=push --url=http://127.0.0.1:8787/in/repo --secret=TU_CLAVE
```

Si usas un túnel, expón **solo el puerto 8787**. El panel (8788) no tiene contraseña.

## Cómo funciona

```
emisor ──POST──▶ :8787  firma ▶ repetido ▶ SQLite en disco ▶ 202
                                              │
                                   repartidor ▼ ──POST──▶ tu aplicación
                                   reintenta: 10 s, 1 min, 5 min, 30 min, 2 h, 5 h, 12 h ▶ "Falló"
tú ──────────▶ :8788  panel: ver y reintentar
```

- Cualquier respuesta 2xx es entrega. Todo lo demás, incluidas redirecciones y más de 10 s sin respuesta, es fallo.
- Son 8 intentos en unas 20 horas. Después el aviso queda en **Falló** hasta que lo reintentes.
- A tu aplicación le llegan el cuerpo original byte por byte, sus cabeceras de firma y `recado-event-id`. En `stripe` y `standard` la firma se rehace con la hora del intento, para que no llegue vencida: tu código de verificación no cambia.

## Lo que conviene saber

- **«Una sola vez».** Un aviso repetido por el emisor se guarda y entrega una vez. Pero si Recado muere justo después de que tu aplicación recibió y antes de anotarlo, lo manda de nuevo: ningún sistema por HTTP puede evitarlo. Si importa (cobros), descarta en tu aplicación los `recado-event-id` ya vistos.
- El orden de entrega no está garantizado. Salen hasta 16 a la vez (4 por destino): con cuatro destinos colgados, los demás esperan.
- `X-GitHub-Delivery` no va firmada: quien capture un aviso válido podría reenviarlo con otra.
- Las claves se guardan sin cifrar en `data/recado.db` (permisos `600`), porque hacen falta para verificar. No compartas ese archivo.
- Todavía no se pueden editar ni borrar destinos, y los avisos no se purgan.
- Los avisos con firma inválida no se guardan; quedan anotados en la consola.

## Configuración

| Variable | Por defecto |
|---|---|
| `RECADO_IN_PORT` / `RECADO_PANEL_PORT` | `8787` / `8788` |
| `RECADO_DB` | `data/recado.db` |
| `RECADO_RETRY_SECONDS` | `10,60,300,1800,7200,18000,43200` |
| `RECADO_TIMEOUT_SECONDS` | `10` |

## Desarrollo

```bash
npm install       # solo para desarrollar
npm test          # unitarias, integración y de punta a punta
npm run coverage  # exige 90 % de líneas
npm run typecheck
npm run bench     # cuánto tarda en contestar
```

En un servidor con AMD EPYC 7763 y Node 24.22, `npm run bench` dio unos 450 avisos por segundo, cada uno en disco antes de contestar, con p50 de 40 ms y 20 envíos a la vez. En tu equipo dará otra cifra.

| Carpeta o archivo | Qué tiene |
|---|---|
| `src/ingest.ts` | Puerta de entrada |
| `src/signatures.ts` | Verificar y volver a firmar |
| `src/store.ts` | SQLite |
| `src/delivery.ts`, `src/retry.ts` | Entrega y esperas |
| `src/panel.ts`, `src/views.ts` | Pantalla |
| `src/net-guard.ts` | A qué direcciones se puede entregar |

Las decisiones y sus fuentes están en [docs/SUSTENTO.md](docs/SUSTENTO.md).
