"use strict";

const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const appRoot = __dirname;
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json"
};
let localServer;
let localOrigin;

function requestsAudioOnly(details) {
  const mediaTypes = details && details.mediaTypes;
  return Array.isArray(mediaTypes) && mediaTypes.length > 0 && mediaTypes.every(type => type === "audio");
}

function createLocalServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      } catch (error) {
        response.writeHead(400).end("Invalid request");
        return;
      }
      const requestedPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = path.resolve(appRoot, requestedPath);
      if (!filePath.startsWith(appRoot + path.sep)) {
        response.writeHead(403).end("Forbidden");
        return;
      }
      fs.readFile(filePath, (error, data) => {
        if (error) {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
          return;
        }
        response.writeHead(200, {
          "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream",
          "Cache-Control": "no-store"
        });
        response.end(data);
      });
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      localServer = server;
      localOrigin = "http://127.0.0.1:" + address.port;
      resolve(localOrigin);
    });
  });
}

function configureMediaPermissions() {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    let requestOrigin = "";
    try {
      requestOrigin = new URL(webContents.getURL()).origin;
    } catch (error) {
      callback(false);
      return;
    }
    callback(requestOrigin === localOrigin && permission === "media" && requestsAudioOnly(details));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    permission === "media" && requestingOrigin === localOrigin && requestsAudioOnly(details) &&
    webContents.getURL().startsWith(localOrigin + "/")
  );
}

async function createWindow() {
  const origin = localOrigin || await createLocalServer();
  configureMediaPermissions();
  const window = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 760,
    minHeight: 600,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.once("ready-to-show", () => window.show());
  await window.loadURL(origin);
}

app.whenReady().then(createWindow).catch(error => {
  console.error("No se pudo iniciar LiveVoz Monitor Pro:", error);
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow().catch(error => {
    console.error("No se pudo abrir la ventana:", error);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  if (localServer) localServer.close();
});
