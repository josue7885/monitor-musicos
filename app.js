(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const channelSpecs = [
    { id: "voice", name: "Voz" },
    { id: "guitar", name: "Guitarra" },
    { id: "bass", name: "Bajo" },
    { id: "drums", name: "Batería" }
  ];
  const storageKey = "livevoz-monitor-scenes";
  const roomPrefix = "livevoz-monitor-";
  let context = null;
  let master = null;
  let limiter = null;
  let clipper = null;
  let analyser = null;
  let channelNodes = {};
  let channelSources = [];
  let talkbackGain = null;
  let hostPeer = null;
  let receiverPeer = null;
  let hostInputStream = null;
  let hostInputContext = null;
  let hostSendStream = null;
  let hostDestinations = [];
  let talkbackStream = null;
  let talkbackCalls = [];
  let hostConnections = new Map();
  let receiverCalls = [];
  let moreMe = false;
  let outputMuted = false;
  let clickTimer = null;
  let nextBeat = 0;
  let beatCount = 0;
  let meterFrame = null;
  let scenes = loadScenes();

  function setStatus(id, text, kind) {
    const element = $(id);
    element.textContent = text;
    element.className = "status" + (kind ? " " + kind : "");
  }

  function loadScenes() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved;
      setStatus("sceneStatus", "No se pudieron cargar las escenas guardadas.", "bad");
    } catch (error) {
      setStatus("sceneStatus", "Error al leer escenas: " + error.message, "bad");
    }
    return {};
  }

  function buildChannelControls() {
    const container = $("channels");
    channelSpecs.forEach(channel => {
      const article = document.createElement("article");
      article.className = "channel";
      article.innerHTML =
        "<h3>" + channel.name + "</h3>" +
        '<label for="' + channel.id + 'Volume">Volumen <span class="range-value" id="' + channel.id + 'Value">55%</span></label>' +
        '<input id="' + channel.id + 'Volume" type="range" min="0" max="100" value="55">' +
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
      const gain = context.createGain();
      const pan = context.createStereoPanner();
      gain.connect(pan).connect(master);
      channelNodes[channel.id] = { gain: gain, pan: pan };
    });
    talkbackGain = context.createGain();
    talkbackGain.gain.value = 0.65;
    talkbackGain.connect(master);
    applyMix();
  }

  async function resumeAudio() {
    createAudioGraph();
    if (context.state !== "running") await context.resume();
    startMeter();
  }

  function applyMix() {
    channelSpecs.forEach(channel => {
      const volume = Number($(channel.id + "Volume").value);
      const pan = Number($(channel.id + "Pan").value);
      $(channel.id + "Value").textContent = volume + "%";
      $(channel.id + "PanValue").textContent = pan === 0 ? "Centro" : Math.abs(pan) + "% " + (pan < 0 ? "izq." : "der.");
      const node = channelNodes[channel.id];
      if (node) {
        const selected = $("myInstrument").value === channel.id;
        node.gain.gain.value = volume / 100 * (moreMe && selected ? 0.72 : 0.48);
        node.pan.pan.value = pan / 100;
      }
    });

    const masterValue = Number($("master").value);
    const limitValue = Number($("limit").value);
    $("masterValue").textContent = masterValue + "%";
    $("limitValue").textContent = limitValue + "%";
    $("clickVolumeValue").textContent = $("clickVolume").value + "%";
    if (master) master.gain.value = outputMuted ? 0 : masterValue / 100;
    if (limiter) limiter.threshold.value = 20 * Math.log10(limitValue / 100);
    if (clipper) {
      const ceiling = limitValue / 100;
      const curve = new Float32Array(2049);
      for (let index = 0; index < curve.length; index += 1) {
        curve[index] = Math.max(-ceiling, Math.min(ceiling, index / 1024 - 1));
      }
      clipper.curve = curve;
    }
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

  async function enumerateInputs() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("La entrada de audio requiere HTTPS y un navegador compatible.");
    }
    const permissionStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    permissionStream.getTracks().forEach(track => track.stop());
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter(device => device.kind === "audioinput");
    ["interfaceDevice", "talkbackDevice"].forEach(id => {
      const select = $(id);
      const previous = select.value;
      select.replaceChildren();
      inputs.forEach((device, index) => {
        const option = document.createElement("option");
        option.value = device.deviceId;
        option.textContent = device.label || "Entrada " + (index + 1);
        select.appendChild(option);
      });
      if (inputs.some(device => device.deviceId === previous)) select.value = previous;
    });
    if (!inputs.length) throw new Error("No se encontraron entradas de audio.");
    setStatus("hostStatus", inputs.length + " entrada(s) disponibles. Selecciona la interfaz USB multicanal.", "ok");
  }

  function makeRoomCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => alphabet[byte & 31]).join("");
  }

  function createTransmitStream(inputStream, channelCount) {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    hostInputContext = new AudioContextConstructor({ latencyHint: "interactive" });
    const source = hostInputContext.createMediaStreamSource(inputStream);
    const splitter = hostInputContext.createChannelSplitter(channelCount);
    source.connect(splitter);
    hostSendStream = new MediaStream();
    hostDestinations = channelSpecs.map((channel, index) => {
      const destination = hostInputContext.createMediaStreamDestination();
      destination.channelCount = 1;
      destination.channelCountMode = "explicit";
      splitter.connect(destination, index, 0);
      const track = destination.stream.getAudioTracks()[0];
      track.contentHint = "music";
      hostSendStream.addTrack(track);
      return destination;
    });
  }

  function sendMixTo(peerId) {
    const call = hostPeer.call(peerId, hostSendStream, { metadata: { type: "mix", channels: 4 } });
    if (!call) {
      setStatus("hostStatus", "No se pudo abrir el audio hacia un músico.", "bad");
      return;
    }
    call.on("error", error => setStatus("hostStatus", "Error al transmitir audio: " + error.message, "bad"));
    call.on("close", updateListenerCount);
  }

  function updateListenerCount() {
    const count = hostConnections.size;
    setStatus("listenerStatus", count + (count === 1 ? " músico conectado." : " músicos conectados."), count ? "ok" : "");
    $("talkbackToggle").disabled = count === 0 && !talkbackStream;
  }

  async function startHost() {
    if (!window.Peer) throw new Error("No se pudo cargar el servicio de conexión. Revisa Internet y recarga.");
    $("startHost").disabled = true;
    try {
      const deviceId = $("interfaceDevice").value;
      const audio = {
        channelCount: { ideal: 4 },
        sampleRate: { ideal: 48000 },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      };
      if (deviceId) audio.deviceId = { exact: deviceId };
      hostInputStream = await navigator.mediaDevices.getUserMedia({ audio: audio });
      const inputTrack = hostInputStream.getAudioTracks()[0];
      const settings = inputTrack.getSettings();
      const actualChannels = Number(settings.channelCount || 1);
      if (actualChannels < 4) {
        throw new Error("El navegador recibió " + actualChannels + " canal(es). Se necesitan 4 canales USB independientes; revisa el controlador y el modo multicanal de la interfaz.");
      }
      createTransmitStream(hostInputStream, actualChannels);
      inputTrack.addEventListener("ended", () => setStatus("hostStatus", "La interfaz dejó de enviar audio. Revisa el cable y el dispositivo.", "bad"), { once: true });
      const code = makeRoomCode();
      hostPeer = new Peer(roomPrefix + code);
      $("stopHost").disabled = false;
      hostPeer.on("open", () => {
        $("roomCode").textContent = code;
        $("roomInfo").classList.remove("hidden");
        $("stopHost").disabled = false;
        setStatus("hostStatus", "Interfaz activa: " + (inputTrack.label || "entrada USB") + " · " + actualChannels + " canales.", "ok");
      });
      hostPeer.on("connection", connection => {
        hostConnections.set(connection.peer, connection);
        connection.on("open", () => {
          sendMixTo(connection.peer);
          if (talkbackStream) sendTalkbackTo(connection.peer);
          updateListenerCount();
        });
        connection.on("close", () => {
          hostConnections.delete(connection.peer);
          updateListenerCount();
        });
        connection.on("error", error => setStatus("hostStatus", "Conexión de músico: " + error.message, "bad"));
      });
      hostPeer.on("error", error => {
        setStatus("hostStatus", "Error de sala: " + (error.type || error.message), "bad");
        if (!hostPeer.open) $("startHost").disabled = false;
      });
      hostPeer.on("disconnected", () => setStatus("hostStatus", "Se perdió la señalización. Comprueba Internet.", "bad"));
      setStatus("hostStatus", "Abriendo sala segura de conexión…");
    } catch (error) {
      stopHost();
      setStatus("hostStatus", "No se pudo iniciar: " + error.message, "bad");
      $("startHost").disabled = false;
    }
  }

  function sendTalkbackTo(peerId) {
    if (!talkbackStream || !hostPeer) return;
    const call = hostPeer.call(peerId, talkbackStream, { metadata: { type: "talkback" } });
    if (call) talkbackCalls.push(call);
  }

  async function startTalkback() {
    if (!hostConnections.size) throw new Error("Primero conecta al menos un músico.");
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if ($("talkbackDevice").value) audio.deviceId = { exact: $("talkbackDevice").value };
    talkbackStream = await navigator.mediaDevices.getUserMedia({ audio: audio });
    hostConnections.forEach((connection, peerId) => {
      if (connection.open) sendTalkbackTo(peerId);
    });
    $("talkbackToggle").setAttribute("aria-pressed", "true");
    $("talkbackToggle").textContent = "Detener talkback";
    setStatus("hostStatus", "Talkback activo: tu voz se envía solo a los músicos conectados.", "ok");
  }

  function stopTalkback() {
    talkbackCalls.forEach(call => call.close());
    talkbackCalls = [];
    if (talkbackStream) talkbackStream.getTracks().forEach(track => track.stop());
    talkbackStream = null;
    $("talkbackToggle").setAttribute("aria-pressed", "false");
    $("talkbackToggle").textContent = "Iniciar talkback";
  }

  function stopHost() {
    stopTalkback();
    if (hostPeer) hostPeer.destroy();
    hostPeer = null;
    hostConnections.clear();
    if (hostInputStream) hostInputStream.getTracks().forEach(track => track.stop());
    if (hostSendStream) hostSendStream.getTracks().forEach(track => track.stop());
    hostDestinations.forEach(destination => destination.disconnect());
    if (hostInputContext && hostInputContext.state !== "closed") hostInputContext.close();
    hostInputStream = null;
    hostInputContext = null;
    hostSendStream = null;
    hostDestinations = [];
    $("roomInfo").classList.add("hidden");
    $("stopHost").disabled = true;
    $("startHost").disabled = false;
    setStatus("hostStatus", "Sala detenida.");
    setStatus("listenerStatus", "");
    updateListenerCount();
  }

  function connectIncomingMix(stream, call) {
    const tracks = stream.getAudioTracks();
    if (tracks.length < 4) {
      setStatus("musicianStatus", "La sala envió " + tracks.length + " canal(es); se requieren 4. Revisa la interfaz USB del anfitrión.", "bad");
      call.close();
      return;
    }
    channelSources.forEach(source => source.disconnect());
    channelSources = tracks.slice(0, 4).map((track, index) => {
      const source = context.createMediaStreamSource(new MediaStream([track]));
      source.connect(channelNodes[channelSpecs[index].id].gain);
      return source;
    });
    setStatus("musicianStatus", "Audio en vivo conectado: cuatro canales.", "ok");
    setStatus("audioStatus", "Mezcla en vivo · ajusta cada instrumento a tu gusto.", "ok");
    startMeter();
  }

  function connectIncomingTalkback(stream) {
    const track = stream.getAudioTracks()[0];
    if (!track) {
      setStatus("talkbackStatus", "El talkback llegó sin audio.", "bad");
      return;
    }
    const source = context.createMediaStreamSource(new MediaStream([track]));
    source.connect(talkbackGain);
    receiverCalls.push(source);
    setStatus("talkbackStatus", "Talkback del director activo en tus audífonos.", "ok");
  }

  function disconnectMusician() {
    stopClick();
    receiverCalls.forEach(call => {
      if (typeof call.close === "function") call.close();
      else call.disconnect();
    });
    receiverCalls = [];
    channelSources.forEach(source => source.disconnect());
    channelSources = [];
    if (receiverPeer) receiverPeer.destroy();
    receiverPeer = null;
    $("connectMusician").disabled = false;
    $("disconnectMusician").disabled = true;
    setStatus("musicianStatus", "Desconectado.");
    setStatus("audioStatus", "Esperando conexión con la sala.");
    setStatus("talkbackStatus", "");
  }

  async function connectMusician() {
    if (!window.Peer) throw new Error("No se pudo cargar el servicio de conexión. Revisa Internet y recarga.");
    const code = $("joinCode").value.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) throw new Error("Escribe el código de sala de ocho caracteres.");
    $("connectMusician").disabled = true;
    await resumeAudio();
    receiverPeer = new Peer();
    receiverPeer.on("call", incoming => {
      const type = incoming.metadata && incoming.metadata.type;
      incoming.answer();
      incoming.on("stream", stream => {
        if (type === "talkback") connectIncomingTalkback(stream);
        else connectIncomingMix(stream, incoming);
      });
      incoming.on("close", () => {
        if (type === "talkback") setStatus("talkbackStatus", "Talkback detenido.");
        else {
          setStatus("musicianStatus", "Se cerró la transmisión de la sala.", "bad");
          setStatus("audioStatus", "Esperando conexión con la sala.");
        }
      });
      incoming.on("error", error => setStatus("musicianStatus", "Error de audio: " + error.message, "bad"));
      receiverCalls.push(incoming);
    });
    receiverPeer.on("open", () => {
      const connection = receiverPeer.connect(roomPrefix + code);
      connection.on("open", () => setStatus("musicianStatus", "Conectado a la sala " + code + ". Esperando audio…", "ok"));
      connection.on("error", error => setStatus("musicianStatus", "No se pudo conectar: " + error.message, "bad"));
      connection.on("close", () => setStatus("musicianStatus", "Se cerró la conexión de sala.", "bad"));
    });
    receiverPeer.on("error", error => {
      setStatus("musicianStatus", "Error de conexión: " + (error.type || error.message), "bad");
      $("connectMusician").disabled = false;
    });
    receiverPeer.on("disconnected", () => setStatus("musicianStatus", "Se perdió la señalización. Comprueba Internet.", "bad"));
    $("disconnectMusician").disabled = false;
    setStatus("musicianStatus", "Conectando a la sala…");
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
      oscillator.frequency.value = beatCount % 4 === 0 ? 1320 : 980;
      gain.gain.setValueAtTime(Number($("clickVolume").value) / 250, time);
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

  function testOutput() {
    resumeAudio().then(() => {
      channelSpecs.forEach((channel, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = [440, 330, 220, 165][index];
        gain.gain.value = 0.08;
        oscillator.connect(gain).connect(channelNodes[channel.id].gain);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.3 + index * 0.3);
        window.setTimeout(() => {
          oscillator.disconnect();
          gain.disconnect();
        }, 1600);
      });
      setStatus("audioStatus", "Prueba de salida: escucha cuatro tonos breves.", "ok");
    }).catch(error => setStatus("audioStatus", "No se pudo probar la salida: " + error.message, "bad"));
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
      if (scene[id] !== undefined) $(id).value = scene[id];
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
          setStatus("sceneStatus", "Mezcla cargada: " + name + ".", "ok");
        } catch (error) {
          setStatus("sceneStatus", "No se pudo cargar: " + error.message, "bad");
        }
      });
      list.appendChild(button);
    });
  }

  function saveScenes() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(scenes));
      setStatus("sceneStatus", "Escena guardada en este dispositivo.", "ok");
      renderScenes();
    } catch (error) {
      setStatus("sceneStatus", "No se pudo guardar: " + error.message, "bad");
    }
  }

  function speakGuide(text) {
    if (!("speechSynthesis" in window)) {
      setStatus("guideStatus", "Este navegador no admite guías de voz.", "bad");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "es";
    utterance.onerror = event => setStatus("guideStatus", "No se pudo reproducir la guía: " + event.error, "bad");
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    setStatus("guideStatus", "Guía vocal: " + text + ".", "ok");
  }

  function showMusicianMode() {
    $("rolePanel").classList.add("hidden");
    $("musicianPanel").classList.remove("hidden");
    $("monitorPanel").classList.remove("hidden");
    $("metronomePanel").classList.remove("hidden");
    $("scenesPanel").classList.remove("hidden");
    resumeAudio().catch(error => setStatus("audioStatus", "Audio listo al conectar: " + error.message));
  }

  function showHostMode() {
    $("rolePanel").classList.add("hidden");
    $("hostPanel").classList.remove("hidden");
    enumerateInputs().catch(error => setStatus("hostStatus", "No se pudieron buscar dispositivos: " + error.message, "bad"));
  }

  function backToRoles() {
    disconnectMusician();
    stopHost();
    $("hostPanel").classList.add("hidden");
    $("musicianPanel").classList.add("hidden");
    $("monitorPanel").classList.add("hidden");
    $("metronomePanel").classList.add("hidden");
    $("scenesPanel").classList.add("hidden");
    $("rolePanel").classList.remove("hidden");
  }

  buildChannelControls();
  renderScenes();
  $("chooseHost").addEventListener("click", showHostMode);
  $("chooseMusician").addEventListener("click", showMusicianMode);
  $("backFromHost").addEventListener("click", backToRoles);
  $("backFromMusician").addEventListener("click", backToRoles);
  $("refreshDevices").addEventListener("click", () => {
    enumerateInputs().catch(error => setStatus("hostStatus", "No se pudieron buscar dispositivos: " + error.message, "bad"));
  });
  $("startHost").addEventListener("click", () => {
    startHost().catch(error => {
      setStatus("hostStatus", "No se pudo iniciar: " + error.message, "bad");
      $("startHost").disabled = false;
    });
  });
  $("stopHost").addEventListener("click", stopHost);
  $("copyCode").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("roomCode").textContent);
      setStatus("listenerStatus", "Código copiado. " + hostConnections.size + " músico(s) conectado(s).", "ok");
    } catch (error) {
      setStatus("listenerStatus", "No se pudo copiar; comparte el código manualmente: " + $("roomCode").textContent, "bad");
    }
  });
  $("talkbackToggle").addEventListener("click", () => {
    if (talkbackStream) {
      stopTalkback();
      setStatus("hostStatus", "Talkback detenido.");
      return;
    }
    startTalkback().catch(error => setStatus("hostStatus", "No se pudo iniciar talkback: " + error.message, "bad"));
  });
  $("connectMusician").addEventListener("click", () => {
    connectMusician().catch(error => {
      setStatus("musicianStatus", "No se pudo conectar: " + error.message, "bad");
      $("connectMusician").disabled = false;
    });
  });
  $("disconnectMusician").addEventListener("click", disconnectMusician);
  $("moreMe").addEventListener("click", event => {
    moreMe = !moreMe;
    event.currentTarget.setAttribute("aria-pressed", String(moreMe));
    applyMix();
  });
  $("myInstrument").addEventListener("change", applyMix);
  ["master", "limit", "clickVolume"].forEach(id => $(id).addEventListener("input", applyMix));
  $("muteOutput").addEventListener("click", event => {
    outputMuted = !outputMuted;
    event.currentTarget.setAttribute("aria-pressed", String(outputMuted));
    event.currentTarget.textContent = outputMuted ? "Activar mezcla" : "Silenciar mezcla";
    applyMix();
  });
  $("testOutput").addEventListener("click", testOutput);
  $("clickToggle").addEventListener("click", () => {
    if (clickTimer !== null) {
      stopClick();
      return;
    }
    startClick().catch(error => setStatus("audioStatus", "No se pudo iniciar el metrónomo: " + error.message, "bad"));
  });
  document.querySelectorAll("[data-guide]").forEach(button => button.addEventListener("click", () => speakGuide(button.dataset.guide)));
  $("saveScene").addEventListener("click", () => {
    const name = $("sceneName").value.trim();
    if (!name) {
      setStatus("sceneStatus", "Escribe el nombre de la canción.", "bad");
      $("sceneName").focus();
      return;
    }
    scenes[name] = readScene();
    saveScenes();
    $("sceneName").value = "";
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      if (!$("hostPanel").classList.contains("hidden")) setStatus("hostStatus", "Modo sin conexión no disponible: " + error.message, "bad");
    });
  }
})();
