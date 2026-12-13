# LiveVoz Monitor Pro

Mezclador web de monitoreo personal para ensayos con entre 1 y 20 canales USB.

## Probar

Desde la raíz del proyecto LiveVoz Teleprompter:

```sh
npm run monitor
```

La app también está publicada en GitHub Pages. HTTPS es obligatorio para acceder al micrófono desde navegadores móviles.

## Flujo de uso

1. Conecta a la laptop una interfaz USB cuyo controlador exponga los canales de entrada independientes que vas a usar (de 1 a 20).
2. En la app, elige **Configurar laptop e interfaz**, concede permiso de audio, selecciona la interfaz y el número de canales; después abre la sala.
3. En cada dispositivo de músico, entra como músico, escribe el código y conecta audífonos.
4. Antes de transmitir, renombra las entradas físicas y usa las flechas para ordenar los canales. Esos nombres y el orden se guardan en la laptop y se comparten con los músicos.
5. Cada músico puede guardar varios perfiles locales con nombre, grupo, instrumento y mezcla personal. Las escenas por canción (incluido el BPM y la cuenta de entrada) se almacenan por perfil; se pueden exportar e importar como JSON.
6. El director mantiene presionado **Presiona y mantén para hablar** para enviar talkback a todos o a un grupo. El dispositivo del músico informa su grupo al anfitrión.
7. El estado de conexión muestra latencia y pérdida de paquetes cuando el navegador las expone. Si se corta la conexión, el cliente intenta reconectarse y solicita de nuevo el audio.
8. Para alimentar la mezcladora, conecta el AUX estéreo de 3.5 mm de la laptop (o las salidas 1/2 de la interfaz) a dos entradas LINE separadas: L/izquierda y R/derecha. Usa un cable estéreo TRS a dos conectores 2 RCA o 2 TS de 6.35 mm; blanco = L y rojo = R. Usa **Probar L / R** para confirmar el cableado.

## Requisitos y límites

- La entrada del navegador debe reportar al menos el número de canales seleccionado. Si el navegador o el controlador exponen menos entradas, la app no abre la sala; habilita el modo multicanal del controlador o selecciona una cantidad menor.
- El máximo de 20 es un límite de la aplicación, no una garantía de hardware. La cantidad disponible depende de la interfaz, su controlador y el navegador. WebRTC puede consumir bastante ancho de banda con muchas pistas; comprueba el funcionamiento con tu equipo y red antes del ensayo.
- La calidad de red se estima con estadísticas WebRTC del navegador; no es una medición de audio calibrada y puede no estar disponible en todos los dispositivos.
- Los grupos de talkback son autoseleccionados por los músicos y no autentican identidades. No los uses como mecanismo de privacidad o seguridad.
- La señal se transmite con WebRTC y PeerJS. Los dispositivos deben tener Internet para señalización; la primera prueba debe hacerse en la misma red Wi-Fi. Redes estrictas pueden requerir un servidor TURN que esta versión no configura.
- Esta versión no mezcla audio de instrumentos sintéticos durante el modo en vivo. **Probar canales** y **Probar L / R** reproducen tonos breves.
- El limitador es digital; no sustituye un limitador de hardware ni garantiza protección auditiva. Empieza con volumen bajo y usa audífonos con cable.
- El talkback solo se mantiene privado si la salida de los dispositivos músicos va a audífonos y no se devuelve a PA/FOH.
