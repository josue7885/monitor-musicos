# LiveVoz Monitor

Prototipo instalable de mezcla personal para músicos.

## Probar

En el proyecto LiveVoz Teleprompter:

```sh
npm run monitor
```

Abre `http://localhost:4174`. Para este repositorio independiente, basta con servir la carpeta desde cualquier servidor estático o abrir la página publicada en GitHub Pages.

## Funciones de la demo

- Controles de volumen y paneo para voz, guitarra, bajo y batería.
- Selector del instrumento propio y botón **Más yo**.
- Volumen general con limitador digital de salida.
- Escenas por canción guardadas en el almacenamiento local del dispositivo.
- Metrónomo ajustable y guías habladas de intro, verso, coro y puente.
- Tonos sintéticos para probar los controles de audio.

Esta versión es una demo: no recibe ni transmite señales reales de instrumentos y no incluye talkback. El limitador digital no garantiza protección auditiva; usa audífonos con cable y empieza con volumen bajo.
