"use strict";

const fs = require("node:fs");
const path = require("node:path");

const monitorRoot = path.resolve(__dirname, "..", "..");
const webRoot = path.resolve(__dirname, "..", "www");
const assets = ["index.html", "app.js", "manifest.json", "sw.js"];

fs.mkdirSync(webRoot, { recursive: true });
for (const name of assets) {
  const source = path.join(monitorRoot, name);
  if (!fs.existsSync(source)) throw new Error("Falta el recurso web requerido: " + name);
  fs.copyFileSync(source, path.join(webRoot, name));
}

console.log("LiveVoz Monitor Pro preparado para Android.");
