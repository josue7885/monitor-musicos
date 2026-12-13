# LiveVoz Monitor Pro

Mezclador web de monitoreo personal para ensayos con entre 1 y 20 canales USB.

## Probar

Desde la raíz del proyecto LiveVoz Teleprompter:

```sh
npm run monitor
```

La app también está publicada en GitHub Pages. HTTPS es obligatorio para acceder al micrófono desde navegadores móviles.

## Aplicaciones instalables

- **Laptop Windows x64:** desde esta carpeta ejecuta `npm install` y `npm run dist:win`. El instalador portable queda en `dist-desktop/`.
- **Android:** consulta [android-app/README.md](./android-app/README.md). El APK debug queda en `android-app/android/app/build/outputs/apk/debug/app-debug.apk`.

El APK usa el micrófono del teléfono para crear una sala de un canal. Para transmitir hasta 20 entradas independientes, usa la versión de laptop con una interfaz de audio compatible.

## Descargas

- [APK Android](https://github.com/josue7885/monitor-musicos/releases/download/v1.0.0/LiveVoz-Monitor-Pro-1.0.0-Android.apk)
- [Aplicación portable Windows x64](https://github.com/josue7885/monitor-musicos/releases/download/v1.0.0/LiveVoz-Monitor-Pro-1.0.0-Windows-x64.exe)

Ambos instaladores se publican como activos de la release `v1.0.0`. El APK está firmado con la clave de depuración de Android.

## Flujo de uso

1. Abre la app en la laptop y permite el micrófono. La app intenta abrir una sala usando la última interfaz elegida (o la predeterminada la primera vez); si el navegador no da permiso o la interfaz no admite el número de canales configurado, selecciona el dispositivo y pulsa **Iniciar transmisión**.
2. Usa **Copiar enlace para músicos** en la laptop. El enlace contiene el código y permite que el móvil intente conectarse al abrirlo. También puedes compartir el código manualmente.
3. En móvil, el último código usado se guarda en ese dispositivo y la app intenta reconectarse al volver a abrirla. Si no hay sala guardada o no conecta, escribe otro código o pulsa **Crear mi propia sala**.
4. Una sala creada desde el móvil transmite su micrófono como un canal; necesita permiso de micrófono y conexión a Internet. Para monitorizar una banda multicanal, usa la laptop y una interfaz multicanal.
5. Si el navegador bloquea el audio automático, pulsa **Activar audio**. Esto es una restricción de reproducción de los navegadores móviles y de escritorio.
6. Antes de transmitir, renombra las entradas físicas y usa las flechas para ordenar los canales. Esos nombres y el orden se guardan en la laptop y se comparten con los músicos.
7. Cada músico puede guardar varios perfiles locales con nombre, grupo, instrumento y mezcla personal. Las escenas por canción (incluido el BPM y la cuenta de entrada) se almacenan por perfil; se pueden exportar e importar como JSON.
8. El director mantiene presionado **Presiona y mantén para hablar** para enviar talkback a todos o a un grupo. El dispositivo del músico informa su grupo al anfitrión.
9. El estado de conexión muestra latencia y pérdida de paquetes cuando el navegador las expone. Si se corta la conexión, el cliente intenta reconectarse y solicita de nuevo el audio.
10. Para alimentar la mezcladora, conecta el AUX estéreo de 3.5 mm de la laptop (o las salidas 1/2 de la interfaz) a dos entradas LINE separadas: L/izquierda y R/derecha. Usa un cable estéreo TRS a dos conectores 2 RCA o 2 TS de 6.35 mm; blanco = L y rojo = R. Usa **Probar L / R** para confirmar el cableado.

## Requisitos y límites

- La entrada del navegador debe reportar al menos el número de canales seleccionado. Si el navegador o el controlador exponen menos entradas, la app no abre la sala; habilita el modo multicanal del controlador o selecciona una cantidad menor.
- El máximo de 20 es un límite de la aplicación, no una garantía de hardware. La cantidad disponible depende de la interfaz, su controlador y el navegador. WebRTC puede consumir bastante ancho de banda con muchas pistas; comprueba el funcionamiento con tu equipo y red antes del ensayo.
- La calidad de red se estima con estadísticas WebRTC del navegador; no es una medición de audio calibrada y puede no estar disponible en todos los dispositivos.
- Los grupos de talkback son autoseleccionados por los músicos y no autentican identidades. No los uses como mecanismo de privacidad o seguridad.
- La señal se transmite con WebRTC y PeerJS. Los dispositivos deben tener Internet para señalización; la primera prueba debe hacerse en la misma red Wi-Fi. Redes estrictas pueden requerir un servidor TURN que esta versión no configura.
- La sala es un anfitrión WebRTC en el navegador, no un servidor local persistente. La laptop debe mantener la página abierta mientras los músicos estén conectados.
- Esta versión no mezcla audio de instrumentos sintéticos durante el modo en vivo. **Probar canales** y **Probar L / R** reproducen tonos breves.
- El limitador es digital; no sustituye un limitador de hardware ni garantiza protección auditiva. Empieza con volumen bajo y usa audífonos con cable.
- El talkback solo se mantiene privado si la salida de los dispositivos músicos va a audífonos y no se devuelve a PA/FOH.
