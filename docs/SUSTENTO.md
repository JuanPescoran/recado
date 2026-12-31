# Sustento: qué se aplicó, dónde y con qué guía

## Recibir

| Qué se aplicó | Archivo | Guía |
|---|---|---|
| HMAC-SHA256 sobre los bytes originales; probado con el vector publicado | `src/signatures.ts` | [GitHub: validar entregas](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) |
| Comparación en tiempo constante, comprobando antes la longitud | `src/signatures.ts` | [Node: `timingSafeEqual`](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptotimingsafeequala-b) |
| Firma con hora, tolerancia de 5 minutos, varias `v1`, `id` del evento contra repetidos | `src/signatures.ts` | [Stripe: webhooks](https://docs.stripe.com/webhooks) |
| Standard Webhooks, contrastado en las pruebas contra su librería oficial | `test/signatures.test.ts` | [standardwebhooks.com](https://www.standardwebhooks.com/) |
| Contestar 2xx pronto y entregar aparte; `X-GitHub-Delivery` contra repetidos | `src/ingest.ts` | [GitHub: buenas prácticas](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks) |
| `202 Accepted` solo después de guardar | `src/ingest.ts` | [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#name-202-accepted) |

## No perder nada

| Qué se aplicó | Archivo | Guía |
|---|---|---|
| WAL con `synchronous=FULL`: con `NORMAL`, un corte de luz puede deshacer lo último | `src/store.ts` | [SQLite: WAL](https://www.sqlite.org/wal.html), [`synchronous`](https://www.sqlite.org/pragma.html#pragma_synchronous) |
| `locking_mode=EXCLUSIVE`: dos procesos no entregan lo mismo | `src/store.ts` | [SQLite: `locking_mode`](https://www.sqlite.org/pragma.html#pragma_locking_mode) |
| «En camino» no se guarda: tras una caída no hay nada que reparar | `src/delivery.ts` | Decisión propia; lo prueba `test/e2e.test.ts` con `SIGKILL` |
| Espera creciente con azar de ±20 % y estado final `dead` | `src/retry.ts` | Decisión propia; [Stripe](https://docs.stripe.com/webhooks) también reintenta con espera exponencial |

## Seguridad

| Riesgo y medida | Archivo | Guía |
|---|---|---|
| SSRF: sin redirecciones, IP revisada al conectar, metadatos de nube bloqueados. **Desvío:** se permiten localhost y la red privada, porque ahí están tus destinos | `src/net-guard.ts`, `src/delivery.ts` | [OWASP SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) |
| CSRF: `Sec-Fetch-Site` u `Origin`, y si no hay ninguno se rechaza | `src/panel.ts` | [OWASP CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) |
| DNS rebinding: el panel exige un `Host` local | `src/panel.ts` | Decisión propia |
| XSS: toda interpolación se escapa por defecto y no hay JavaScript | `src/views.ts` | [OWASP XSS](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html) |
| CSP, `nosniff`, `no-store` | `src/panel.ts`, `src/http-util.ts` | [OWASP cabeceras HTTP](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html) |
| Límite de tamaño y de tiempo por petición; solo `127.0.0.1`; panel en otro puerto | `src/ingest.ts`, `src/app.ts` | [Node: http](https://nodejs.org/docs/latest-v24.x/api/http.html) |
| Permisos mínimos en CI | `.github/workflows/ci.yml` | [GitHub Actions con Node](https://docs.github.com/en/actions/use-cases-and-examples/building-and-testing/building-and-testing-nodejs) |

## Herramientas

| Decisión | Por qué | Guía |
|---|---|---|
| TypeScript ejecutado directo por Node | Sin paso de compilación; `tsc` solo revisa tipos | [Node: TypeScript](https://nodejs.org/docs/latest-v24.x/api/typescript.html) |
| `node:sqlite` | Sin dependencias ni compilar nada. En Node 24 es *release candidate* (1.2) | [Node: sqlite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) |
| `node:test` | Pruebas y cobertura sin instalar un marco | [Node: test](https://nodejs.org/docs/latest-v24.x/api/test.html) |
| HTML desde el servidor | Tres páginas no justifican un marco de interfaz | Decisión propia |

## Lo que no se verificó

La especificación detallada de Standard Webhooks está fuera de los sitios que se podían consultar. El formato se comprobó ejecutando su librería oficial, no leyendo el texto.
