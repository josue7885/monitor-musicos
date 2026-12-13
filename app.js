(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const defaultChannelNames = ["Voz", "Guitarra", "Bajo", "Batería"];
  const maxChannels = 20;
  const channelIds = ["voice", "guitar", "bass", "drums"];
  const makeChannelSpecs = (count, names) => Array.from({ length: count }, (_, index) => ({
    id: channelIds[index] || "channel-" + (index + 1),
    name: names && names[index] ? String(names[index]).slice(0, 40) : defaultChannelNames[index] || "Canal " + (index + 1)
  }));
  let channelSpecs = makeChannelSpecs(4);
  const storageKey = "livevoz-monitor-scenes";
  const roomPrefix = "livevoz-monitor-";
  let activeRole = null;
  let selectedOutputDeviceId = "";
  let context = null;
  let master = null;
  let limiter = null;
  let clipper = null;
  let analyser = null;
  let channelNodes = {};
  let hostChannelNodes = {};
  let channelSources = [];
  let incomingMixTracks = [];
  let hostOutputMaster = null;
  let hostOutputLimiter = null;
  let hostOutputClipper = null;
  let hostAnalyser = null;
  let talkbackGain = null;
  let hostPeer = null;
  let receiverPeer = null;
  let hostInputStream = null;
  let hostInputContext = null;
  let hostSplitter = null;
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
    container.replaceChildren();
    const instrumentSelect = $("myInstrument");
    const previousInstrument = instrumentSelect.value;
    instrumentSelect.replaceChildren();
    channelSpecs.forEach(channel => {
      const article = document.createElement("article");
      article.className = "channel";
      const heading = document.createElement("h3");
      heading.textContent = channel.name;
      const volumeLabel = document.createElement("label");
      volumeLabel.htmlFor = channel.id + "Volume";
      volumeLabel.append("Volumen ");
      const volumeValue = document.createElement("span");
      volumeValue.className = "range-value";
      volumeValue.id = channel.id + "Value";
      volumeValue.textContent = "55%";
      volumeLabel.appendChild(volumeValue);
      const volumeInput = document.createElement("input");
      volumeInput.id = channel.id + "Volume";
      volumeInput.type = "range";
      volumeInput.min = "0";
      volumeInput.max = "100";
      volumeInput.value = "55";
      const panLabel = document.createElement("label");
      panLabel.htmlFor = channel.id + "Pan";
      panLabel.append("Paneo L / R ");
      const panValue = document.createElement("span");
      panValue.className = "range-value";
      panValue.id = channel.id + "PanValue";
      panValue.textContent = "Centro";
      panLabel.appendChild(panValue);
      const panInput = document.createElement("input");
      panInput.id = channel.id + "Pan";
      panInput.type = "range";
      panInput.min = "-100";
      panInput.max = "100";
      panInput.value = "0";
      article.append(heading, volumeLabel, volumeInput, panLabel, panInput);
      container.appendChild(article);
      $(channel.id + "Volume").addEventListener("input", applyMix);
      $(channel.id + "Pan").addEventListener("input", applyMix);
      const option = document.createElement("option");
      option.value = channel.id;
      option.textContent = channel.name;
      instrumentSelect.appendChild(option);
    });
    instrumentSelect.value = channelSpecs.some(channel => channel.id === previousInstrument)
      ? previousInstrument
      : channelSpecs[0].id;
  }

  function configureChannelCount(count, names) {
    if (!Number.isInteger(count) || count < 1 || count > maxChannels) {
      throw new Error("La cantidad de canales debe estar entre 1 y 20.");
    }
    const savedControls = new Map(channelSpecs.map(channel => {
      const volume = $(channel.id + "Volume");
      const pan = $(channel.id + "Pan");
      return [channel.id, volume && pan ? { volume: volume.value, pan: pan.value } : null];
    }));
    channelSources.forEach(source => source.disconnect());
    channelSources = [];
    Object.values(channelNodes).forEach(node => {
      node.gain.disconnect();
      node.pan.disconnect();
    });
    Object.values(hostChannelNodes).forEach(node => {
      node.gain.disconnect();
      node.pan.disconnect();
    });
    channelSpecs = makeChannelSpecs(count, names);
    buildChannelControls();
    channelSpecs.forEach(channel => {
      const saved = savedControls.get(channel.id);
      if (saved) {
        $(channel.id + "Volume").value = saved.volume;
        $(channel.id + "Pan").value = saved.pan;
      }
    });
    channelNodes = {};
    if (context && master) buildReceiverChannelNodes();
    if (hostOutputMaster && hostSplitter) buildHostChannelNodes();
    applyMix();
    if (incomingMixTracks.length >= count) routeIncomingMix(incomingMixTracks);
  }

  function buildReceiverChannelNodes() {
    channelSpecs.forEach(channel => {
      const gain = context.createGain();
      const pan = context.createStereoPanner();
      gain.connect(pan).connect(master);
      channelNodes[channel.id] = { gain: gain, pan: pan };
    });
  }

  function buildHostChannelNodes() {
    hostChannelNodes = {};
    channelSpecs.forEach((channel, index) => {
      const gain = hostInputContext.createGain();
      const pan = hostInputContext.createStereoPanner();
      hostSplitter.connect(gain, index, 0);
      gain.connect(pan).connect(hostOutputMaster);
      hostChannelNodes[channel.id] = { gain: gain, pan: pan };
    });
  }

  function routeIncomingMix(tracks) {
    channelSources.forEach(source => source.disconnect());
    channelSources = tracks.slice(0, channelSpecs.length).map((track, index) => {
      const source = context.createMediaStreamSource(new MediaStream([track]));
      source.connect(channelNodes[channelSpecs[index].id].gain);
      return source;
    });
    incomingMixTracks = tracks.slice(0, channelSpecs.length);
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
    buildReceiverChannelNodes();
    talkbackGain = context.createGain();
    talkbackGain.gain.value = 0.65;
    talkbackGain.connect(master);
    applyMix();
  }

  async function resumeAudio() {
    createAudioGraph();
    if (selectedOutputDeviceId && typeof context.setSinkId === "function") await context.setSinkId(selectedOutputDeviceId);
    if (context.state !== "running") await context.resume();
    startMeter();
  }

  function getActiveAudioContext() {
    return activeRole === "host" ? hostInputContext : context;
  }

  function getActiveMaster() {
    return activeRole === "host" ? hostOutputMaster : master;
  }

  function getActiveChannelNodes() {
    return activeRole === "host" ? hostChannelNodes : channelNodes;
  }

  async function resumeActiveAudio() {
    if (activeRole !== "host") {
      await resumeAudio();
      return;
    }
    if (!hostInputContext) throw new Error("Inicia la sala para activar la salida AUX de la laptop.");
    if (hostInputContext.state !== "running") await hostInputContext.resume();
    startMeter();
  }

  function createHostOutputGraph(splitter) {
    hostSplitter = splitter;
    hostOutputMaster = hostInputContext.createGain();
    hostOutputLimiter = hostInputContext.createDynamicsCompressor();
    hostOutputClipper = hostInputContext.createWaveShaper();
    hostAnalyser = hostInputContext.createAnalyser();
    hostAnalyser.fftSize = 256;
    hostOutputLimiter.knee.value = 0;
    hostOutputLimiter.ratio.value = 20;
    hostOutputLimiter.attack.value = 0.003;
    hostOutputLimiter.release.value = 0.12;
    hostOutputMaster.connect(hostOutputLimiter).connect(hostOutputClipper).connect(hostAnalyser).connect(hostInputContext.destination);
    buildHostChannelNodes();
    applyMix();
  }

  function applyMix() {
    channelSpecs.forEach(channel => {
      const volume = Number($(channel.id + "Volume").value);
      const pan = Number($(channel.id + "Pan").value);
      $(channel.id + "Value").textContent = volume + "%";
      $(channel.id + "PanValue").textContent = pan === 0 ? "Centro" : Math.abs(pan) + "% " + (pan < 0 ? "L" : "R");
      const node = channelNodes[channel.id];
      if (node) {
        const selected = $("myInstrument").value === channel.id;
        node.gain.gain.value = volume / 100 * (moreMe && selected ? 0.72 : 0.48);
        node.pan.pan.value = pan / 100;
      }
      const hostNode = hostChannelNodes[channel.id];
      if (hostNode) {
        hostNode.gain.gain.value = volume / 100 * (moreMe && $("myInstrument").value === channel.id ? 0.72 : 0.48);
        hostNode.pan.pan.value = pan / 100;
      }
    });

    const masterValue = Number($("master").value);
    const limitValue = Number($("limit").value);
    $("masterValue").textContent = masterValue + "%";
    $("limitValue").textContent = limitValue + "%";
    $("clickVolumeValue").textContent = $("clickVolume").value + "%";
    if (master) master.gain.value = outputMuted ? 0 : masterValue / 100;
    if (hostOutputMaster) hostOutputMaster.gain.value = outputMuted ? 0 : masterValue / 100;
    if (limiter) limiter.threshold.value = 20 * Math.log10(limitValue / 100);
    if (hostOutputLimiter) hostOutputLimiter.threshold.value = 20 * Math.log10(limitValue / 100);
    const ceiling = limitValue / 100;
    const curve = new Float32Array(2049);
    for (let index = 0; index < curve.length; index += 1) {
      curve[index] = Math.max(-ceiling, Math.min(ceiling, index / 1024 - 1));
    }
    if (clipper) {
      clipper.curve = curve;
    }
    if (hostOutputClipper) hostOutputClipper.curve = new Float32Array(curve);
  }

  function startMeter() {
    const activeAnalyser = activeRole === "host" ? hostAnalyser : analyser;
    if (!activeAnalyser || meterFrame !== null) return;
    const values = new Uint8Array(activeAnalyser.fftSize);
    const tick = () => {
      activeAnalyser.getByteTimeDomainData(values);
      let peak = 0;
      for (const value of values) peak = Math.max(peak, Math.abs(value - 128) / 128);
      const level = Math.round(Math.min(1, peak) * 100);
      $("outputMeter").style.width = level + "%";
      $("outputMeter").parentElement.setAttribute("aria-valuenow", String(level));
      const activeContext = activeRole === "host" ? hostInputContext : context;
      if (activeContext && activeContext.state === "running") meterFrame = requestAnimationFrame(tick);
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

  async function enumerateOutputs() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      throw new Error("Este navegador no permite consultar las salidas de audio.");
    }
    const outputs = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === "audiooutput");
    const select = $("outputDevice");
    select.replaceChildren();
    const defaultOption = document.createElement("option");
    defaultOption.value = "";
    defaultOption.textContent = "Predeterminada del sistema (AUX L/R)";
    select.appendChild(defaultOption);
    outputs.forEach((device, index) => {
      if (!device.deviceId || device.deviceId === "default") return;
      const option = document.createElement("option");
      option.value = device.deviceId;
      option.textContent = device.label || "Salida " + (index + 1);
      select.appendChild(option);
    });
    select.value = selectedOutputDeviceId;
    if (select.value !== selectedOutputDeviceId) {
      selectedOutputDeviceId = "";
      select.value = "";
    }
  }

  async function applyOutputDevice(deviceId, label) {
    const audioContext = getActiveAudioContext();
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    const supportsSinkSelection = audioContext
      ? typeof audioContext.setSinkId === "function"
      : AudioContextConstructor && typeof AudioContextConstructor.prototype.setSinkId === "function";
    if (!supportsSinkSelection && deviceId) {
      throw new Error("Este navegador no permite enrutar Web Audio a una salida específica. Selecciona AUX/interfaz como salida predeterminada del sistema.");
    }
    selectedOutputDeviceId = deviceId;
    if (audioContext && supportsSinkSelection) await audioContext.setSinkId(deviceId);
    const outputName = label || (deviceId ? "dispositivo seleccionado" : "salida predeterminada");
    setStatus("outputStatus", "Salida estéreo L/R: " + outputName + ".", "ok");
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
    createHostOutputGraph(splitter);
  }

  function sendMixTo(peerId) {
    const call = hostPeer.call(peerId, hostSendStream, {
      metadata: {
        type: "mix",
        channels: channelSpecs.length,
        channelNames: channelSpecs.map(channel => channel.name)
      }
    });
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
      const requestedChannels = Number($("channelCount").value);
      if (!Number.isInteger(requestedChannels) || requestedChannels < 1 || requestedChannels > maxChannels) {
        throw new Error("Selecciona entre 1 y 20 canales.");
      }
      configureChannelCount(requestedChannels);
      const deviceId = $("interfaceDevice").value;
      const audio = {
        channelCount: { ideal: requestedChannels },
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
      if (actualChannels < requestedChannels) {
        throw new Error("El navegador recibió " + actualChannels + " canal(es), pero seleccionaste " + requestedChannels + ". Ajusta el número o revisa el controlador y el modo multicanal de la interfaz.");
      }
      createTransmitStream(hostInputStream, requestedChannels);
      $("channelCount").disabled = true;
      if (selectedOutputDeviceId && typeof hostInputContext.setSinkId === "function") {
        await hostInputContext.setSinkId(selectedOutputDeviceId);
      }
      if (hostInputContext.state !== "running") await hostInputContext.resume();
      startMeter();
      inputTrack.addEventListener("ended", () => setStatus("hostStatus", "La interfaz dejó de enviar audio. Revisa el cable y el dispositivo.", "bad"), { once: true });
      const code = makeRoomCode();
      hostPeer = new Peer(roomPrefix + code);
      $("stopHost").disabled = false;
      hostPeer.on("open", () => {
        $("roomCode").textContent = code;
        $("roomInfo").classList.remove("hidden");
        $("stopHost").disabled = false;
        setStatus("hostStatus", "Interfaz activa: " + (inputTrack.label || "entrada USB") + " · " + requestedChannels + " canales transmitidos.", "ok");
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
    if (activeRole === "host") stopClick();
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
    hostSplitter = null;
    hostSendStream = null;
    hostDestinations = [];
    hostChannelNodes = {};
    hostOutputMaster = null;
    hostOutputLimiter = null;
    hostOutputClipper = null;
    hostAnalyser = null;
    if (meterFrame !== null) cancelAnimationFrame(meterFrame);
    meterFrame = null;
    $("roomInfo").classList.add("hidden");
    $("stopHost").disabled = true;
    $("startHost").disabled = false;
    $("channelCount").disabled = false;
    setStatus("hostStatus", "Sala detenida.");
    setStatus("listenerStatus", "");
    updateListenerCount();
  }

  function connectIncomingMix(stream, call) {
    const tracks = stream.getAudioTracks();
    const metadata = call.metadata || {};
    const channelCount = Number(metadata.channels || tracks.length);
    if (!Number.isInteger(channelCount) || channelCount < 1 || channelCount > maxChannels) {
      setStatus("musicianStatus", "La sala indicó una cantidad de canales no válida.", "bad");
      call.close();
      return;
    }
    if (tracks.length < channelCount) {
      setStatus("musicianStatus", "La sala anunció " + channelCount + " canales, pero llegaron " + tracks.length + ". Revisa la conexión y la interfaz del anfitrión.", "bad");
      call.close();
      return;
    }
    const names = Array.isArray(metadata.channelNames) ? metadata.channelNames : null;
    configureChannelCount(channelCount, names);
    routeIncomingMix(tracks.slice(0, channelCount));
    setStatus("musicianStatus", "Audio en vivo conectado: " + channelCount + " canal(es).", "ok");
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
    if (meterFrame !== null) cancelAnimationFrame(meterFrame);
    meterFrame = null;
    $("outputMeter").style.width = "0%";
    $("outputMeter").parentElement.setAttribute("aria-valuenow", "0");
    receiverCalls.forEach(call => {
      if (typeof call.close === "function") call.close();
      else call.disconnect();
    });
    receiverCalls = [];
    channelSources.forEach(source => source.disconnect());
    channelSources = [];
    incomingMixTracks = [];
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
          channelSources.forEach(source => source.disconnect());
          channelSources = [];
          incomingMixTracks = [];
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
    const audioContext = getActiveAudioContext();
    const outputMaster = getActiveMaster();
    if (!audioContext || !outputMaster || audioContext.state !== "running") return;
    const beatLength = 60 / Math.min(240, Math.max(40, Number($("bpm").value) || 90));
    while (nextBeat < audioContext.currentTime + 0.12) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const time = Math.max(nextBeat, audioContext.currentTime);
      oscillator.frequency.value = beatCount % 4 === 0 ? 1320 : 980;
      gain.gain.setValueAtTime(Number($("clickVolume").value) / 250, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.055);
      oscillator.connect(gain).connect(outputMaster);
      oscillator.start(time);
      oscillator.stop(time + 0.06);
      nextBeat = time + beatLength;
      beatCount += 1;
    }
  }

  async function startClick() {
    await resumeActiveAudio();
    nextBeat = getActiveAudioContext().currentTime;
    beatCount = 0;
    scheduleClick();
    clickTimer = window.setInterval(scheduleClick, 25);
    $("clickToggle").setAttribute("aria-pressed", "true");
    $("clickToggle").textContent = "Detener click";
  }

  function testOutput() {
    resumeActiveAudio().then(() => {
      const audioContext = getActiveAudioContext();
      const nodes = getActiveChannelNodes();
      const start = audioContext.currentTime + 0.05;
      channelSpecs.forEach((channel, index) => {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.frequency.value = 220 + index * 20;
        gain.gain.value = 0.08;
        oscillator.connect(gain).connect(nodes[channel.id].gain);
        oscillator.onended = () => {
          oscillator.disconnect();
          gain.disconnect();
        };
        oscillator.start(start + index * 0.24);
        oscillator.stop(start + index * 0.24 + 0.18);
      });
      setStatus("audioStatus", "Prueba de salida: escucha " + channelSpecs.length + " tonos breves, uno por canal.", "ok");
    }).catch(error => setStatus("audioStatus", "No se pudo probar la salida: " + error.message, "bad"));
  }

  async function chooseOutput() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.selectAudioOutput !== "function") {
      setStatus("outputStatus", "Elige una salida del menú. Si no aparece AUX/interfaz, configúrala como salida predeterminada del dispositivo; la mezcla ya sale en estéreo L/R.", "");
      return;
    }
    try {
      const device = await navigator.mediaDevices.selectAudioOutput();
      const select = $("outputDevice");
      if (![...select.options].some(option => option.value === device.deviceId)) {
        const option = document.createElement("option");
        option.value = device.deviceId;
        option.textContent = device.label || "Salida seleccionada";
        select.appendChild(option);
      }
      select.value = device.deviceId;
      await applyOutputDevice(device.deviceId, device.label);
    } catch (error) {
      setStatus("outputStatus", "No se pudo cambiar la salida: " + error.message + ". La salida predeterminada del sistema sigue disponible.", "bad");
    }
  }

  function testStereoOutput() {
    if (outputMuted) {
      setStatus("outputStatus", "Activa la mezcla para probar los canales L/R.", "bad");
      return;
    }
    resumeActiveAudio().then(() => {
      const audioContext = getActiveAudioContext();
      const outputMaster = getActiveMaster();
      const start = audioContext.currentTime + 0.05;
      [
        { label: "L (izquierdo)", frequency: 440, pan: -1, time: start },
        { label: "R (derecho)", frequency: 660, pan: 1, time: start + 0.65 }
      ].forEach(tone => {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        const pan = audioContext.createStereoPanner();
        oscillator.frequency.value = tone.frequency;
        pan.pan.value = tone.pan;
        gain.gain.setValueAtTime(0.055, tone.time);
        gain.gain.setValueAtTime(0.055, tone.time + 0.25);
        gain.gain.linearRampToValueAtTime(0, tone.time + 0.3);
        oscillator.connect(gain).connect(pan).connect(outputMaster);
        oscillator.start(tone.time);
        oscillator.stop(tone.time + 0.31);
      });
      setStatus("outputStatus", "Prueba en curso: primero L (izquierdo), después R (derecho).", "ok");
    }).catch(error => setStatus("outputStatus", "No se pudo probar L/R: " + error.message, "bad"));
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
    ["master", "limit", "bpm", "clickVolume"].forEach(id => {
      if (scene[id] !== undefined) $(id).value = scene[id];
    });
    if (channelSpecs.some(channel => channel.id === scene.myInstrument)) {
      $("myInstrument").value = scene.myInstrument;
    }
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
    activeRole = "musician";
    $("rolePanel").classList.add("hidden");
    $("musicianPanel").classList.remove("hidden");
    $("monitorPanel").classList.remove("hidden");
    $("metronomePanel").classList.remove("hidden");
    $("scenesPanel").classList.remove("hidden");
    resumeAudio().catch(error => setStatus("audioStatus", "Audio listo al conectar: " + error.message));
    enumerateOutputs().catch(error => setStatus("outputStatus", "No se pudieron buscar salidas: " + error.message, "bad"));
  }

  function showHostMode() {
    activeRole = "host";
    $("rolePanel").classList.add("hidden");
    $("hostPanel").classList.remove("hidden");
    $("monitorPanel").classList.remove("hidden");
    $("metronomePanel").classList.remove("hidden");
    $("scenesPanel").classList.remove("hidden");
    enumerateInputs().then(enumerateOutputs).catch(error => setStatus("hostStatus", "No se pudieron buscar dispositivos: " + error.message, "bad"));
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
    activeRole = null;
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
  $("channelCount").addEventListener("change", () => {
    const count = Number($("channelCount").value);
    if (!Number.isInteger(count) || count < 1 || count > maxChannels) {
      setStatus("channelCountStatus", "Selecciona un número entero entre 1 y 20.", "bad");
      return;
    }
    try {
      configureChannelCount(count);
      setStatus("channelCountStatus", count + " canal(es) seleccionados. La interfaz debe exponer al menos esa cantidad.", "ok");
    } catch (error) {
      setStatus("channelCountStatus", "No se pudo configurar: " + error.message, "bad");
    }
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
  $("refreshOutputs").addEventListener("click", () => {
    enumerateOutputs().catch(error => setStatus("outputStatus", "No se pudieron buscar salidas: " + error.message, "bad"));
  });
  $("outputDevice").addEventListener("change", event => {
    const option = event.currentTarget.selectedOptions[0];
    applyOutputDevice(event.currentTarget.value, option ? option.textContent : "").catch(error => {
      setStatus("outputStatus", "No se pudo cambiar la salida: " + error.message, "bad");
    });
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
  $("chooseOutput").addEventListener("click", chooseOutput);
  $("testStereoOutput").addEventListener("click", testStereoOutput);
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
