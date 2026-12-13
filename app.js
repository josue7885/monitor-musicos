(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const channelSpecs = [
    { id: "voice", name: "Voz", frequency: 220 },
    { id: "guitar", name: "Guitarra", frequency: 330 },
    { id: "bass", name: "Bajo", frequency: 110 },
    { id: "drums", name: "Batería", frequency: 82 }
  ];
  const storageKey = "livevoz-monitor-scenes";
  let context = null;
  let master = null;
  let limiter = null;
  let clipper = null;
  let analyser = null;
  let channels = {};
  let moreMe = false;
  let clickTimer = null;
  let nextBeat = 0;
  let beatCount = 0;
  let meterFrame = null;
  let deferredPrompt = null;
  let scenes = loadScenes();

  function loadScenes() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved;
      $("sceneStatus").textContent = "No se pudieron cargar las escenas guardadas.";
    } catch (error) {
      $("sceneStatus").textContent = "Error al leer escenas: " + error.message;
    }
    return {};
  }

  function buildChannelControls() {
    const container = $("channels");
    channelSpecs.forEach(channel => {
      const article = document.createElement("article");
      article.className = "channel";
      article.innerHTML =
        '<h3>' + channel.name + '</h3>' +
        '<label for="' + channel.id + 'Volume">Volumen <span class="range-value" id="' + channel.id + 'Value">50%</span></label>' +
        '<input id="' + channel.id + 'Volume" type="range" min="0" max="100" value="50">' +
        '<label for="' + channel.id + 'Pan">Paneo <span class="range-value" id="' + channel.id + 'PanValue">Centro</span></label>' +
        '<input id="' + channel.id + 'Pan" type="range" min="-100" max="100" value="0">';
      container.appendChild(article);
      $(channel.id + "Volume").addEventListener("input", applyMix);
      $(channel.id + "Pan").addEventListener("input", applyMix);
    });
  }

  function createAudioGraph() {
    if (context) return;
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) throw new Error("Este navegador no es compatible con Web Audio.");

    context = new AudioContextConstructor({ latencyHint: "interactive" });
    master = context.createGain();
    limiter = context.createDynamicsCompressor();
    clipper = context.createWaveShaper();
    analyser = context.createAnalyser();
    analyser.fftSize = 256;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.12;
    master.connect(limiter).connect(clipper).connect(analyser).connect(context.destination);

    channelSpecs.forEach(channel => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const pan = context.createStereoPanner();
      oscillator.type = "sine";
      oscillator.frequency.value = channel.frequency;
      oscillator.connect(gain).connect(pan).connect(master);
      oscillator.start();
      channels[channel.id] = { oscillator: oscillator, gain: gain, pan: pan };
    });
    applyMix();
  }

  function setRangeText(id, text) {
    $(id).textContent = text;
  }

  function applyMix() {
    channelSpecs.forEach(channel => {
      const volume = Number($(channel.id + "Volume").value);
      const pan = Number($(channel.id + "Pan").value);
      setRangeText(channel.id + "Value", volume + "%");
      setRangeText(channel.id + "PanValue", pan === 0 ? "Centro" : Math.abs(pan) + "% " + (pan < 0 ? "izq." : "der."));
      if (channels[channel.id]) {
        const selected = $("myInstrument").value === channel.id;
        channels[channel.id].gain.gain.value = volume / 100 * 0.16 * (moreMe && selected ? 1.6 : 1);
        channels[channel.id].pan.pan.value = pan / 100;
      }
    });

    const masterValue = Number($("master").value);
    const limitValue = Number($("limit").value);
    setRangeText("masterValue", masterValue + "%");
    setRangeText("limitValue", limitValue + "%");
    if (master) master.gain.value = masterValue / 100;
    if (limiter) limiter.threshold.value = 20 * Math.log10(limitValue / 100);
    if (clipper) {
      const ceiling = limitValue / 100;
      const curve = new Float32Array(2049);
      for (let index = 0; index < curve.length; index += 1) {
        const sample = index / 1024 - 1;
        curve[index] = Math.max(-ceiling, Math.min(ceiling, sample));
      }
      clipper.curve = curve;
    }
    setRangeText("clickVolumeValue", $("clickVolume").value + "%");
  }

  async function resumeAudio() {
    createAudioGraph();
    if (context.state !== "running") await context.resume();
    startMeter();
    $("audioToggle").setAttribute("aria-pressed", "true");
    $("audioToggle").textContent = "Pausar audio de prueba";
    $("audioStatus").textContent = "Audio de prueba activo: tonos de referencia, no entradas reales.";
  }

  function pauseAudio() {
    if (context && context.state === "running") context.suspend();
    stopClick();
    cancelAnimationFrame(meterFrame);
    meterFrame = null;
    $("outputMeter").style.width = "0%";
    $("outputMeter").parentElement.setAttribute("aria-valuenow", "0");
    $("audioToggle").setAttribute("aria-pressed", "false");
    $("audioToggle").textContent = "Activar audio de prueba";
    $("audioStatus").textContent = "Audio de prueba apagado.";
  }

  function startMeter() {
    if (!analyser || meterFrame !== null) return;
    const values = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(values);
      let peak = 0;
      for (const value of values) peak = Math.max(peak, Math.abs(value - 128) / 128);
      const level = Math.round(Math.min(1, peak) * 100);
      $("outputMeter").style.width = level + "%";
      $("outputMeter").parentElement.setAttribute("aria-valuenow", String(level));
      if (context && context.state === "running") meterFrame = requestAnimationFrame(tick);
      else meterFrame = null;
    };
    meterFrame = requestAnimationFrame(tick);
  }

  function stopClick() {
    if (clickTimer !== null) window.clearInterval(clickTimer);
    clickTimer = null;
    nextBeat = 0;
    beatCount = 0;
    $("clickToggle").setAttribute("aria-pressed", "false");
    $("clickToggle").textContent = "Iniciar click";
  }

  function scheduleClick() {
    if (!context || context.state !== "running") return;
    const beatLength = 60 / Math.min(240, Math.max(40, Number($("bpm").value) || 90));
    while (nextBeat < context.currentTime + 0.12) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const time = Math.max(nextBeat, context.currentTime);
      const accentedBeat = beatCount % 4 === 0;
      oscillator.frequency.value = accentedBeat ? 1320 : 980;
      gain.gain.setValueAtTime(Number($("clickVolume").value) / 200, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.055);
      oscillator.connect(gain).connect(master);
      oscillator.start(time);
      oscillator.stop(time + 0.06);
      nextBeat = time + beatLength;
      beatCount += 1;
    }
  }

  async function startClick() {
    await resumeAudio();
    nextBeat = context.currentTime;
    beatCount = 0;
    scheduleClick();
    clickTimer = window.setInterval(scheduleClick, 25);
    $("clickToggle").setAttribute("aria-pressed", "true");
    $("clickToggle").textContent = "Detener click";
  }

  function readScene() {
    const scene = {
      myInstrument: $("myInstrument").value,
      moreMe: moreMe,
      master: $("master").value,
      limit: $("limit").value,
      bpm: $("bpm").value,
      clickVolume: $("clickVolume").value,
      channels: {}
    };
    channelSpecs.forEach(channel => {
      scene.channels[channel.id] = {
        volume: $(channel.id + "Volume").value,
        pan: $(channel.id + "Pan").value
      };
    });
    return scene;
  }

  function applyScene(scene) {
    if (!scene || typeof scene !== "object") throw new Error("La escena guardada no tiene un formato válido.");
    if (typeof scene.moreMe === "boolean") {
      moreMe = scene.moreMe;
      $("moreMe").setAttribute("aria-pressed", String(moreMe));
    }
    ["myInstrument", "master", "limit", "bpm", "clickVolume"].forEach(id => {
      if (scene[id] !== undefined && $(id)) $(id).value = scene[id];
    });
    channelSpecs.forEach(channel => {
      const saved = scene.channels && scene.channels[channel.id];
      if (saved) {
        $(channel.id + "Volume").value = saved.volume;
        $(channel.id + "Pan").value = saved.pan;
      } else if (channel.id === "voice" && scene.meVolume !== undefined) {
        $(channel.id + "Volume").value = scene.meVolume;
        $(channel.id + "Pan").value = scene.mePan || "0";
      } else if (channel.id === "guitar" && scene.bandVolume !== undefined) {
        $(channel.id + "Volume").value = scene.bandVolume;
        $(channel.id + "Pan").value = scene.bandPan || "0";
      }
    });
    applyMix();
  }

  function renderScenes() {
    const list = $("sceneList");
    list.replaceChildren();
    Object.keys(scenes).sort((a, b) => a.localeCompare(b, "es")).forEach(name => {
      const button = document.createElement("button");
      button.textContent = name;
      button.title = "Cargar escena " + name;
      button.addEventListener("click", () => {
        try {
          applyScene(scenes[name]);
          $("sceneStatus").textContent = "Mezcla cargada: " + name + ".";
        } catch (error) {
          $("sceneStatus").textContent = "No se pudo cargar la escena: " + error.message;
        }
      });
      list.appendChild(button);
    });
  }

  function saveScenes() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(scenes));
      $("sceneStatus").textContent = "Escena guardada en este dispositivo.";
      renderScenes();
    } catch (error) {
      $("sceneStatus").textContent = "No se pudo guardar la escena: " + error.message;
    }
  }

  function speakGuide(text) {
    if (!("speechSynthesis" in window)) {
      $("guideStatus").textContent = "Este navegador no admite guías de voz.";
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "es";
    utterance.onend = () => { $("guideStatus").textContent = "Guía: " + text; };
    utterance.onerror = event => { $("guideStatus").textContent = "No se pudo reproducir la guía: " + event.error; };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    $("guideStatus").textContent = "Guía: " + text;
  }

  buildChannelControls();
  renderScenes();
  $("audioToggle").addEventListener("click", async () => {
    try {
      if (context && context.state === "running") pauseAudio();
      else await resumeAudio();
    } catch (error) {
      $("audioStatus").textContent = "No se pudo activar el audio: " + error.message;
    }
  });
  $("moreMe").addEventListener("click", event => {
    moreMe = !moreMe;
    event.currentTarget.setAttribute("aria-pressed", String(moreMe));
    applyMix();
  });
  $("myInstrument").addEventListener("change", applyMix);
  ["master", "limit", "clickVolume"].forEach(id => $(id).addEventListener("input", applyMix));
  $("clickToggle").addEventListener("click", async () => {
    if (clickTimer !== null) {
      stopClick();
      return;
    }
    try {
      await startClick();
    } catch (error) {
      $("audioStatus").textContent = "No se pudo iniciar el metrónomo: " + error.message;
    }
  });
  document.querySelectorAll("[data-guide]").forEach(button => {
    button.addEventListener("click", () => speakGuide(button.dataset.guide));
  });
  $("saveScene").addEventListener("click", () => {
    const name = $("sceneName").value.trim();
    if (!name) {
      $("sceneStatus").textContent = "Escribe el nombre de la canción para guardar la escena.";
      $("sceneName").focus();
      return;
    }
    scenes[name] = readScene();
    saveScenes();
    $("sceneName").value = "";
  });

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredPrompt = event;
    $("installBtn").classList.remove("hidden");
  });
  $("installBtn").addEventListener("click", async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      $("installBtn").classList.add("hidden");
    } catch (error) {
      $("audioStatus").textContent = "No se pudo instalar la aplicación: " + error.message;
    }
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      $("audioStatus").textContent = "No se pudo preparar el modo sin conexión: " + error.message;
    });
  }
  applyMix();
})();
