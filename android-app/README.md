# LiveVoz Monitor Pro para Android

## Requisitos

- Node.js 20 o posterior.
- JDK 21 (incluido con Android Studio).
- Android SDK con Android 36 y Build Tools 36.0.0.

## Generar el APK de prueba

Desde esta carpeta, en PowerShell:

```powershell
npm install
npm run android:apk
```

El APK de depuración se crea en `android/app/build/outputs/apk/debug/app-debug.apk`. Android solicita permiso de micrófono al iniciar la sala. El dispositivo debe tener Internet para conectar con PeerJS y otros músicos.

La app Android usa el micrófono del teléfono para una sala propia de un canal. Para enviar entre 1 y 20 entradas independientes, abre la versión de laptop con una interfaz de audio compatible.

El proyecto Android Studio está incluido. Ejecuta `npm run android:add` solo si necesitas regenerar ese proyecto nativo.
