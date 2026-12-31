# Sustento: qué se aplicó, dónde y qué lo respalda

Cada fila trae la frase de la página que la sostiene, en su idioma. Lo que se decidió sin guía dice «decisión propia».

## Recibir

| Qué se aplicó | Archivo | Guía | Lo que dice |
|---|---|---|---|
| HMAC-SHA256 sobre los bytes originales, probado con el ejemplo publicado | `src/signatures.ts` | [GitHub: validar entregas](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) | «uses an HMAC hex digest to compute the hash» |
| Comparación en tiempo constante, comprobando antes la longitud | `src/signatures.ts` | [Node: `timingSafeEqual`](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptotimingsafeequala-b) | «This function does not leak timing information that would allow an attacker» |
| Varias firmas `v1` a la vez, para cuando se cambia la clave | `src/signatures.ts` | [Stripe: webhooks](https://docs.stripe.com/webhooks) | «Verify that at least one v1 entry matches the expected signature» |
| Tolerancia de 5 minutos para la hora firmada | `src/signatures.ts` | [Stripe: webhooks](https://docs.stripe.com/webhooks) | «Our libraries have a default tolerance of 5 minutes» |
| Firma Standard Webhooks: clave en base64 y `v1,` | `src/signatures.ts` | [Especificación](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) | «The signature is the HMAC-SHA256 of the signed content» |
| `X-GitHub-Delivery` para reconocer un aviso repetido | `src/signatures.ts` | [GitHub: buenas prácticas](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks) | «to ensure that each delivery is unique per event» |
| Contestar primero y entregar aparte | `src/ingest.ts` | [GitHub: buenas prácticas](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks) | «set up a queue to process webhook payloads asynchronously» |
| `202 Accepted`, solo después de guardar | `src/ingest.ts` | [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#name-202-accepted) | «accepted for processing, but the processing has not been completed» |

## No perder nada

| Qué se aplicó | Archivo | Guía | Lo que dice |
|---|---|---|---|
| WAL con `synchronous=FULL`: con `NORMAL`, un corte de luz puede deshacer lo último | `src/store.ts` | [SQLite: `synchronous`](https://www.sqlite.org/pragma.html#pragma_synchronous) | «might roll back following a power loss or system crash» |
| `locking_mode=EXCLUSIVE`: dos procesos no entregan lo mismo | `src/store.ts` | [SQLite: `locking_mode`](https://www.sqlite.org/pragma.html#pragma_locking_mode) | «prevent other processes from accessing the database file» |
| Espera creciente entre intentos, con azar de ±20 % | `src/retry.ts` | [Especificación de Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) | «to retry delivery following a retry schedule spanning multiple days, with an exponential backoff» |
| Un índice que solo guarda lo pendiente: buscar qué toca cuesta lo mismo con 10 que con 20 000 | `src/store.ts` | [SQLite: índices parciales](https://www.sqlite.org/partialindex.html) | «A partial index is an index over a subset of the rows» |
| «En camino» no se guarda: tras una caída no hay nada que reparar | `src/delivery.ts` | Decisión propia; lo prueba `test/e2e.test.ts` con `SIGKILL` | |
| Al terminar una entrega sale la siguiente. Cuatro a la vez por destino, sin tope global | `src/delivery.ts` | Decisión propia; lo prueba `test/delivery.test.ts` | |

## Seguridad

| Riesgo y medida | Archivo | Guía | Lo que dice |
|---|---|---|---|
| SSRF: no se siguen redirecciones | `src/delivery.ts` | [OWASP SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) | «Disable the support for the following of the redirection in your web client» |
| SSRF: la IP se revisa al conectar. **Desvío:** se permiten localhost y la red privada, porque ahí están tus destinos | `src/net-guard.ts` | [OWASP SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) | «connect only to an IP address validated in step 2» |
| CSRF: `Sec-Fetch-Site` u `Origin`, y si no hay ninguno se rechaza | `src/panel.ts` | [OWASP CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) | «the primary signal for CSRF protection» |
| XSS: toda interpolación se escapa y no hay JavaScript | `src/views.ts` | [OWASP XSS](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html) | «display data exactly as a user types it in, output encoding is recommended» |
| CSP con `frame-ancestors` | `src/panel.ts` | [OWASP cabeceras HTTP](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html) | «Use Content Security Policy (CSP) frame-ancestors directive if possible» |
| `nosniff` y `no-store` | `src/http-util.ts` | [OWASP cabeceras HTTP](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html) | «for sensitive responses to prohibit storage in compliant HTTP caches» |
| Tiempo máximo para recibir una petición | `src/app.ts` | [Node: http](https://nodejs.org/docs/latest-v24.x/api/http.html#serverrequesttimeout) | «timeout value in milliseconds for receiving the entire request from the client» |
| Acciones del CI fijadas por su huella | `.github/workflows/ci.yml` | [GitHub: uso seguro](https://docs.github.com/en/actions/reference/security/secure-use) | «Pin references to actions to a commit SHA in your workflow files» |
| Permisos mínimos en el CI | `.github/workflows/ci.yml` | [GitHub: uso seguro](https://docs.github.com/en/actions/reference/security/secure-use) | «to read access only for repository contents» |
| DNS rebinding: el panel exige un `Host` local | `src/panel.ts` | Decisión propia | |
| 1 MB por aviso, solo `127.0.0.1` y panel en otro puerto | `src/ingest.ts` | Decisión propia | |

## Herramientas

| Decisión | Archivo | Guía | Lo que dice |
|---|---|---|---|
| TypeScript ejecutado directo por Node: sin compilar, `tsc` solo revisa tipos | `tsconfig.json` | [Node: TypeScript](https://nodejs.org/docs/latest-v24.x/api/typescript.html) | «The type stripping feature is designed to be lightweight» |
| `node:sqlite`: sin dependencias ni compilar nada. Todavía no es estable | `src/store.ts` | [Node: sqlite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) | «Stability: 1.2 - Release candidate» |
| `node:test`: pruebas y cobertura sin instalar un marco | `package.json` | [Node: test](https://nodejs.org/docs/latest-v24.x/api/test.html) | «facilitates the creation of JavaScript tests» |
| HTML desde el servidor: tres páginas no justifican un marco de interfaz | `src/views.ts` | Decisión propia | |
