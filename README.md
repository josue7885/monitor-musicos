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
4. Ajusta cada canal por separado. Los primeros cuatro aparecen como voz, guitarra, bajo y batería; los canales adicionales se nombran Canal 5–20. El click y las escenas se guardan/localizan en el dispositivo del músico.
5. El director puede habilitar el talkback; su audio llega a los clientes conectados, no a una salida FOH controlada por la aplicación.
6. Para alimentar la mezcladora, conecta el AUX estéreo de 3.5 mm de la laptop (o las salidas 1/2 de la interfaz) a dos entradas LINE separadas: L/izquierda y R/derecha. Usa un cable estéreo TRS a dos conectores 2 RCA o 2 TS de 6.35 mm; blanco = L y rojo = R. Usa **Probar L / R** para confirmar el cableado.

## Requisitos y límites

- La entrada del navegador debe reportar al menos el número de canales seleccionado. Si el navegador o el controlador exponen menos entradas, la app no abre la sala; habilita el modo multicanal del controlador o selecciona una cantidad menor.
- El máximo de 20 es un límite de la aplicación, no una garantía de hardware. La cantidad disponible depende de la interfaz, su controlador y el navegador. WebRTC puede consumir bastante ancho de banda con muchas pistas; comprueba el funcionamiento con tu equipo y red antes del ensayo.
- La señal se transmite con WebRTC y PeerJS. Los dispositivos deben tener Internet para señalización; la primera prueba debe hacerse en la misma red Wi-Fi. Redes estrictas pueden requerir un servidor TURN que esta versión no configura.
- Esta versión no mezcla audio de instrumentos sintéticos durante el modo en vivo. **Probar canales** y **Probar L / R** reproducen tonos breves.
- El limitador es digital; no sustituye un limitador de hardware ni garantiza protección auditiva. Empieza con volumen bajo y usa audífonos con cable.
- El talkback solo se mantiene privado si la salida de los dispositivos músicos va a audífonos y no se devuelve a PA/FOH.
