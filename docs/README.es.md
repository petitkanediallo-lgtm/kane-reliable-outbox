# Kane Reliable Outbox

[Français](../README.md) · [العربية](README.ar.md) · [Apoyar el proyecto](SUPPORT.md)

**Mamadou Kane Diallo** · petitkanediallo@gmail.com · 0.1.0 · MIT

Un repartidor avisa que el paquete ha llegado. El servidor guarda el mensaje, pero la conexión se corta antes de devolver el recibo. Si el teléfono reintenta con otra clave, el destinatario podría ver dos mensajes.

## Reproduce el fallo

Usa Node.js 24. Desde la raíz del proyecto ejecuta `npm test` y después `npm run demo`. No necesitas instalar dependencias.

1. Abre [la demostración local](http://127.0.0.1:4173). Utiliza solo datos ficticios. La interfaz está en francés.
2. Activa **Perdre la prochaine confirmation** y pulsa **Ajouter**. El servidor interrumpe la respuesta justo después de confirmar la escritura en SQLite.
3. Compara las claves en las dos columnas. Tras el reintento, el contador de intentos sube y el servidor conserva una sola fila para esa clave.
4. Suspende los envíos, añade otro mensaje y recarga la página. Reactiva los envíos para probar la recuperación. Cierra las demás pestañas durante esta prueba.

## Cómo integrarlo

El cliente guarda primero el mensaje en IndexedDB y conserva su clave en cada reintento. Para repetir una misma acción, reutiliza el identificador con `enqueue(payload, {id})`. Con otra clave se crea otro mensaje. Llama a `flush()` al abrir la aplicación, al recuperar la conexión y periódicamente mientras esté activa. Dos pestañas comparten una reserva temporal por mensaje.

El servidor debe obtener la identidad de la sesión en cada petición, validar los permisos y rechazar un ámbito distinto. La clave y la cuenta identifican una sola escritura. Una repetición idéntica devuelve el primer recibo. Un cambio de contenido con la misma clave produce un error 409. Tras un 401 o un 403, comprueba la sesión y llama a `resumeAuthentication()` antes de reanudar los envíos.

La demo local usa una cuenta ficticia sin autenticación. Los datos quedan en texto claro. El navegador puede borrar el almacenamiento y la aplicación cerrada no garantiza envíos. El recibo solo acredita el registro en SQLite. Para SMS o correo se necesita deduplicación adicional. Consulta el [ejemplo de integración](../README.md) y la [licencia MIT](../LICENSE).
