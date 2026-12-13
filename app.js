(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const defaultChannelNames = ["Voz", "Guitarra", "Bajo", "Batería"];
  const maxChannels = 20;
  const channelIds = ["voice", "guitar", "bass", "drums"];
  const makeChannelSpecs = (count, names, ids) => {
    const safeIds = Array.isArray(ids) && ids.length === count &&
      ids.every(isValidChannelId) && new Set(ids).size === count ? ids : null;
    return Array.from({ length: count }, (_, index) => ({
      id: safeIds ? safeIds[index] : channelIds[index] || "channel-" + (index + 1),
      name: names && typeof names[index] === "string" && names[index].trim()
        ? names[index].trim().slice(0, 40)
        : defaultChannelNames[index] || "Canal " + (index + 1),
      inputIndex: index
    }));
  };
  const channelLayoutKey = "livevoz-monitor-channel-layout";
  const storageKey = "livevoz-monitor-scenes";
  const profileStorageKey = "livevoz-monitor-profiles";
  const interfaceDeviceStorageKey = "livevoz-monitor-interface-device";
  const savedRoomCodeKey = "livevoz-monitor-last-room";
  const roomPrefix = "livevoz-monitor-";
  const roomCodePattern = /^[A-HJ-NP-Z2-9]{8}$/;
  const musicianGroups = {
    voices: "Voces",
    rhythm: "Ritmo",
    strings: "Cuerdas",
    other: "Otros"
  };
  const isValidChannelId = id => channelIds.includes(id) || /^channel-(?:[5-9]|1[0-9]|20)$/.test(id);
  function loadChannelLayout() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(channelLayoutKey) || "{}");
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) saved = {};
    } catch (error) {
      setStatus("channelCountStatus", "No se pudo leer el orden guardado: " + error.message, "bad");
    }
    const count = Number.isInteger(saved.count) && saved.count >= 1 && saved.count <= maxChannels ? saved.count : 4;
    const specs = makeChannelSpecs(count);
    specs.forEach(channel => {
      const name = saved.names && saved.names[channel.id];
      if (typeof name === "string" && name.trim()) channel.name = name.trim().slice(0, 40);
    });
    if (!Array.isArray(saved.order)) return specs;
    const byId = new Map(specs.map(channel => [channel.id, channel]));
    const ordered = [];
    saved.order.forEach(id => {
      if (byId.has(id)) {
        ordered.push(byId.get(id));
        byId.delete(id);
      }
    });
    return ordered.concat(Array.from(byId.values()));
  }
  function loadProfiles() {
    try {
      const saved = JSON.parse(localStorage.getItem(profileStorageKey) || "[]");
      if (Array.isArray(saved)) {
        const valid = saved.slice(0, 20).filter(profile =>
          profile && typeof profile.id === "string" && typeof profile.name === "string" &&
          Object.prototype.hasOwnProperty.call(musicianGroups, profile.group)
        ).map(profile => ({
          id: profile.id.slice(0, 80),
          name: profile.name.trim().slice(0, 40) || "Músico",
          group: profile.group,
          mix: profile.mix && typeof profile.mix === "object" ? profile.mix : null
        }));
        if (valid.length) return valid;
      }
    } catch (error) {
      setStatus("profileStatus", "No se pudieron leer los perfiles: " + error.message, "bad");
    }
    return [{ id: "default", name: "Mi perfil", group: "other", mix: null }];
  }
  let channelSpecs = loadChannelLayout();
  let profiles = loadProfiles();
  let activeProfileId = profiles[0].id;
  let profileSaved = true;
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
  let roomConnection = null;
  let roomReconnectTimer = null;
  let roomReconnectAttempt = 0;
  let manualDisconnect = false;
  let hostInputStream = null;
  let hostInputContext = null;
  let hostSplitter = null;
  let hostSendStream = null;
  let hostDestinations = [];
  let talkbackStream = null;
  let talkbackCalls = [];
  let talkbackPressed = false;
  let talkbackActiveGroup = "all";
  let hostConnections = new Map();
  let musicianProfiles = new Map();
  let hostMixCalls = new Map();
  let activeMixCall = null;
  let receiverCalls = [];
  let moreMe = false;
  let outputMuted = false;
  let clickTimer = null;
  let countInTimer = null;
  let nextBeat = 0;
  let beatCount = 0;
  let meterFrame = null;
  let connectionMonitorTimer = null;
  let activeSceneName = "";
  const connectionCounters = new WeakMap();
  let scenes = loadScenes(activeProfileId);

  function setStatus(id, text, kind) {
    const element = $(id);
    element.textContent = text;
    element.className = "status" + (kind ? " " + kind : "");
  }

  function sceneStorageKey(profileId) {
    return storageKey + ":" + encodeURIComponent(profileId || "default");
  }

  function loadScenes(profileId) {
    try {
      const key = sceneStorageKey(profileId);
      let raw = localStorage.getItem(key);
      if (!raw && profileId === "default") {
        raw = localStorage.getItem(storageKey);
        if (raw) localStorage.setItem(key, raw);
      }
      const saved = JSON.parse(raw || "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        const scenesForProfile = Object.create(null);
        Object.keys(saved).forEach(name => { scenesForProfile[name] = saved[name]; });
        return scenesForProfile;
      }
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
      heading.dataset.channelId = channel.id;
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
    renderHostChannelNames();
  }

  function configureChannelCount(count, names, ids, remoteOrder) {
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
    if (remoteOrder) {
      channelSpecs = makeChannelSpecs(count, names, ids);
    } else {
      const kept = channelSpecs.filter(channel => channel.inputIndex < count);
      const byInput = new Map(kept.map(channel => [channel.inputIndex, channel]));
      const added = [];
      for (let inputIndex = 0; inputIndex < count; inputIndex += 1) {
        if (byInput.has(inputIndex)) continue;
        const channel = makeChannelSpecs(inputIndex + 1)[inputIndex];
        added.push(channel);
        byInput.set(inputIndex, channel);
      }
      channelSpecs = kept.concat(added);
      if (names) channelSpecs.forEach((channel, index) => {
        if (names[index]) channel.name = String(names[index]).trim().slice(0, 40);
      });
    }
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
    renderHostChannelNames();
    if (!remoteOrder) persistChannelLayout();
  }

  function persistChannelLayout() {
    try {
      const names = {};
      channelSpecs.forEach(channel => { names[channel.id] = channel.name; });
      localStorage.setItem(channelLayoutKey, JSON.stringify({
        count: channelSpecs.length,
        order: channelSpecs.map(channel => channel.id),
        names: names
      }));
    } catch (error) {
      setStatus("channelCountStatus", "No se pudo guardar el orden de canales: " + error.message, "bad");
    }
  }

  function renderHostChannelNames() {
    const container = $("channelNameFields");
    if (!container) return;
    container.replaceChildren();
    channelSpecs.forEach((channel, index) => {
      const row = document.createElement("div");
      row.className = "channel-name-row";
      const label = document.createElement("label");
      label.className = "field";
      label.htmlFor = "channelName-" + channel.id;
      label.textContent = "Entrada " + (channel.inputIndex + 1);
      const input = document.createElement("input");
      input.id = "channelName-" + channel.id;
      input.maxLength = 40;
      input.value = channel.name;
      input.disabled = Boolean(hostInputStream);
      input.addEventListener("change", () => renameChannel(channel.id, input.value));
      label.appendChild(input);
      const actions = document.createElement("div");
      actions.className = "channel-order";
      const up = document.createElement("button");
      up.type = "button";
      up.textContent = "↑";
      up.setAttribute("aria-label", "Mover " + channel.name + " hacia arriba");
      up.disabled = index === 0 || Boolean(hostInputStream);
      up.addEventListener("click", () => moveChannel(channel.id, -1));
      const down = document.createElement("button");
      down.type = "button";
      down.textContent = "↓";
      down.setAttribute("aria-label", "Mover " + channel.name + " hacia abajo");
      down.disabled = index === channelSpecs.length - 1 || Boolean(hostInputStream);
      down.addEventListener("click", () => moveChannel(channel.id, 1));
      actions.append(up, down);
      row.append(label, actions);
      container.appendChild(row);
    });
  }

  function renameChannel(id, value) {
    const channel = channelSpecs.find(item => item.id === id);
    if (!channel) return;
    const name = value.trim().slice(0, 40) || defaultChannelNames[channel.inputIndex] || "Canal " + (channel.inputIndex + 1);
    channel.name = name;
    const input = $("channelName-" + id);
    if (input) input.value = name;
    const heading = document.querySelector('[data-channel-id="' + id + '"]');
    if (heading) heading.textContent = name;
    const option = $("myInstrument").querySelector('option[value="' + id + '"]');
    if (option) option.textContent = name;
    persistChannelLayout();
  }

  function moveChannel(id, direction) {
    const index = channelSpecs.findIndex(channel => channel.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= channelSpecs.length || hostInputStream) return;
    const values = new Map(channelSpecs.map(channel => [channel.id, {
      volume: $(channel.id + "Volume").value,
      pan: $(channel.id + "Pan").value
    }]));
    [channelSpecs[index], channelSpecs[target]] = [channelSpecs[target], channelSpecs[index]];
    buildChannelControls();
    channelSpecs.forEach(channel => {
      const saved = values.get(channel.id);
      $(channel.id + "Volume").value = saved.volume;
      $(channel.id + "Pan").value = saved.pan;
    });
    Object.values(channelNodes).forEach(node => {
      node.gain.disconnect();
      node.pan.disconnect();
    });
    channelSources.forEach(source => source.disconnect());
    channelNodes = {};
    channelSources = [];
    if (context && master) buildReceiverChannelNodes();
    if (incomingMixTracks.length >= channelSpecs.length) routeIncomingMix(incomingMixTracks);
    applyMix();
    persistChannelLayout();
    renderHostChannelNames();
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
      hostSplitter.connect(gain, channel.inputIndex, 0);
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
    let savedInterfaceDeviceId = "";
    try {
      savedInterfaceDeviceId = localStorage.getItem(interfaceDeviceStorageKey) || "";
    } catch (error) {
      setStatus("hostStatus", "No se pudo leer la interfaz guardada: " + error.message, "bad");
    }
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
      const preferred = id === "interfaceDevice" ? previous || savedInterfaceDeviceId : previous;
      if (inputs.some(device => device.deviceId === preferred)) select.value = preferred;
    });
    if (!inputs.length) throw new Error("No se encontraron entradas de audio.");
    setStatus("hostStatus", inputs.length + " entrada(s) disponibles. Selecciona la interfaz USB multicanal.", "ok");
    if ($("interfaceDevice").value) {
      try {
        localStorage.setItem(interfaceDeviceStorageKey, $("interfaceDevice").value);
      } catch (error) {
        setStatus("hostStatus", "No se pudo guardar la interfaz seleccionada: " + error.message, "bad");
      }
    }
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
      splitter.connect(destination, channel.inputIndex, 0);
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
        channelNames: channelSpecs.map(channel => channel.name),
        channelIds: channelSpecs.map(channel => channel.id)
      }
    });
    if (!call) {
      setStatus("hostStatus", "No se pudo abrir el audio hacia un músico.", "bad");
      return;
    }
    hostMixCalls.set(peerId, call);
    startConnectionMonitor();
    call.on("error", error => setStatus("hostStatus", "Error al transmitir audio: " + error.message, "bad"));
    call.on("close", () => {
      if (hostMixCalls.get(peerId) === call) hostMixCalls.delete(peerId);
      updateListenerCount();
      updateConnectionHealth();
    });
  }

  function renderMusicianRoster() {
    const roster = $("musicianRoster");
    roster.replaceChildren();
    hostConnections.forEach((connection, peerId) => {
      const profile = musicianProfiles.get(peerId);
      const item = document.createElement("li");
      item.textContent = profile
        ? profile.name + " · " + musicianGroups[profile.group]
        : "Músico conectado · esperando perfil";
      roster.appendChild(item);
    });
  }

  function receiveMusicianProfile(peerId, message) {
    if (!message || message.type !== "profile") return;
    const name = typeof message.name === "string" ? message.name.trim().slice(0, 40) : "";
    const group = Object.prototype.hasOwnProperty.call(musicianGroups, message.group) ? message.group : "other";
    musicianProfiles.set(peerId, {
      name: name || "Músico",
      group: group,
      instrument: isValidChannelId(message.instrument) ? message.instrument : ""
    });
    renderMusicianRoster();
  }

  function updateListenerCount() {
    const count = hostConnections.size;
    setStatus("listenerStatus", count + (count === 1 ? " músico conectado." : " músicos conectados."), count ? "ok" : "");
    $("talkbackPtt").disabled = count === 0 && !talkbackPressed;
    renderMusicianRoster();
    if (!hostMixCalls.size) {
      setStatus("hostConnectionHealth", count ? "Conexión: músicos conectados; midiendo audio…" : "Conexión: esperando músicos.", "");
      if (!count) stopConnectionMonitor();
    }
  }

  function sendMusicianProfile() {
    if (!roomConnection || !roomConnection.open) return;
    try {
      roomConnection.send({
        type: "profile",
        name: $("profileName").value.trim().slice(0, 40) || "Músico",
        group: $("profileGroup").value,
        instrument: $("myInstrument").value
      });
    } catch (error) {
      setStatus("profileStatus", "No se pudo enviar el perfil al director: " + error.message, "bad");
    }
  }

  function connectionCalls() {
    if (activeRole === "host") return Array.from(hostMixCalls.values());
    return activeMixCall ? [activeMixCall] : [];
  }

  async function updateConnectionHealth() {
    const elementId = activeRole === "host" ? "hostConnectionHealth" : "musicianConnectionHealth";
    const calls = connectionCalls();
    if (!calls.length) {
      const text = activeRole === "host" ? "Conexión: esperando músicos." : "Conexión: sala conectada; esperando audio.";
      setStatus(elementId, text, "");
      return;
    }
    const reports = await Promise.all(calls.map(async call => {
      const peerConnection = call.peerConnection;
      if (!peerConnection || typeof peerConnection.getStats !== "function") return { unavailable: true };
      try {
        const stats = await peerConnection.getStats();
        const rows = Array.from(stats.values());
        const pairs = rows.filter(item => item.type === "candidate-pair" && item.state === "succeeded");
        const selectedPair = pairs.find(item => item.selected || item.nominated) || pairs[0];
        const rtt = selectedPair && Number.isFinite(selectedPair.currentRoundTripTime)
          ? selectedPair.currentRoundTripTime * 1000
          : null;
        const audioRows = rows.filter(item =>
          (item.type === "inbound-rtp" || item.type === "remote-inbound-rtp") &&
          (item.kind === "audio" || item.mediaType === "audio")
        );
        const packetsReceived = audioRows.reduce((total, item) => total + (item.packetsReceived || 0), 0);
        const packetsLost = audioRows.reduce((total, item) => total + (item.packetsLost || 0), 0);
        const previous = connectionCounters.get(peerConnection);
        connectionCounters.set(peerConnection, { packetsReceived: packetsReceived, packetsLost: packetsLost });
        const packetTotal = previous
          ? Math.max(0, packetsReceived - previous.packetsReceived) + Math.max(0, packetsLost - previous.packetsLost)
          : 0;
        const lost = previous ? Math.max(0, packetsLost - previous.packetsLost) : 0;
        return { rtt: rtt, loss: packetTotal ? lost / packetTotal * 100 : null };
      } catch (error) {
        return { error: error.message };
      }
    }));
    const available = reports.filter(item => !item.unavailable && !item.error);
    if (!available.length) {
      const failure = reports.find(item => item.error);
      setStatus(elementId, failure
        ? "Conexión activa; no se pudieron leer métricas WebRTC: " + failure.error
        : "Conexión activa; este navegador no expone métricas WebRTC.", failure ? "bad" : "");
      return;
    }
    const rtts = available.map(item => item.rtt).filter(value => value !== null);
    const losses = available.map(item => item.loss).filter(value => value !== null);
    const worstRtt = rtts.length ? Math.max.apply(null, rtts) : null;
    const worstLoss = losses.length ? Math.max.apply(null, losses) : null;
    if (worstRtt === null && worstLoss === null) {
      setStatus(elementId, "Conexión activa; reuniendo métricas de latencia y pérdida.", "");
      return;
    }
    const poor = (worstRtt !== null && worstRtt >= 250) || (worstLoss !== null && worstLoss >= 5);
    const fair = (worstRtt !== null && worstRtt >= 120) || (worstLoss !== null && worstLoss >= 2);
    const quality = poor ? "Inestable" : fair ? "Regular" : "Buena";
    const details = [];
    if (worstRtt !== null) details.push("latencia " + Math.round(worstRtt) + " ms");
    if (worstLoss !== null) details.push("pérdida " + worstLoss.toFixed(1) + "%");
    setStatus(elementId, "Conexión: " + quality + (details.length ? " · " + details.join(" · ") : " · midiendo paquetes"), poor ? "bad" : fair ? "" : "ok");
  }

  function startConnectionMonitor() {
    if (connectionMonitorTimer !== null) return;
    updateConnectionHealth();
    connectionMonitorTimer = window.setInterval(updateConnectionHealth, 3000);
  }

  function stopConnectionMonitor() {
    if (connectionMonitorTimer !== null) window.clearInterval(connectionMonitorTimer);
    connectionMonitorTimer = null;
  }

  async function startHost(options) {
    const automatic = Boolean(options && options.automatic);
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
      renderHostChannelNames();
      if (selectedOutputDeviceId && typeof hostInputContext.setSinkId === "function") {
        await hostInputContext.setSinkId(selectedOutputDeviceId);
      }
      if (hostInputContext.state !== "running") {
        if (automatic) {
          $("activateHostAudio").classList.remove("hidden");
          const audioContext = hostInputContext;
          audioContext.resume().then(() => {
            if (hostInputContext !== audioContext) return;
            $("activateHostAudio").classList.add("hidden");
            startMeter();
          }).catch(error => {
            if (hostInputContext !== audioContext) return;
            setStatus("hostStatus", "La sala puede abrir, pero el navegador necesita que pulses «Activar audio»: " + error.message, "bad");
          });
        } else {
          await hostInputContext.resume();
          startMeter();
        }
      } else {
        startMeter();
      }
      inputTrack.addEventListener("ended", () => setStatus("hostStatus", "La interfaz dejó de enviar audio. Revisa el cable y el dispositivo.", "bad"), { once: true });
      const code = makeRoomCode();
      hostPeer = new Peer(roomPrefix + code);
      $("stopHost").disabled = false;
      hostPeer.on("open", () => {
        $("roomCode").textContent = code;
        $("roomInfo").classList.remove("hidden");
        $("stopHost").disabled = false;
        const audioReady = hostInputContext.state === "running";
        $("activateHostAudio").classList.toggle("hidden", audioReady);
        setStatus("hostStatus", audioReady
          ? "Interfaz activa: " + (inputTrack.label || "entrada USB") + " · " + requestedChannels + " canales transmitidos."
          : "Sala creada. Pulsa «Activar audio» para habilitar la transmisión en este navegador.", audioReady ? "ok" : "");
      });
      hostPeer.on("connection", connection => {
        hostConnections.set(connection.peer, connection);
        connection.on("data", data => {
          if (data && data.type === "profile") receiveMusicianProfile(connection.peer, data);
          else if (data && data.type === "request-mix" && connection.open &&
            hostConnections.get(connection.peer) === connection) sendMixTo(connection.peer);
        });
        connection.on("open", () => {
          sendMixTo(connection.peer);
          if (talkbackStream) sendTalkbackTo(connection.peer);
          updateListenerCount();
        });
        connection.on("close", () => {
          if (hostConnections.get(connection.peer) === connection) {
            hostConnections.delete(connection.peer);
            musicianProfiles.delete(connection.peer);
          }
          updateListenerCount();
        });
        connection.on("error", error => setStatus("hostStatus", "Conexión de músico: " + error.message, "bad"));
      });
      hostPeer.on("error", error => {
        setStatus("hostStatus", "Error de sala: " + (error.type || error.message), "bad");
        if (!hostPeer.open) $("startHost").disabled = false;
      });
      hostPeer.on("disconnected", () => {
        setStatus("hostStatus", "Se perdió la señalización; intentando restablecerla…", "bad");
        if (typeof hostPeer.reconnect === "function") {
          try {
            hostPeer.reconnect();
          } catch (error) {
            setStatus("hostStatus", "No se pudo restablecer la señalización: " + error.message, "bad");
          }
        }
      });
      setStatus("hostStatus", "Abriendo sala segura de conexión…");
    } catch (error) {
      stopHost();
      setStatus("hostStatus", "No se pudo iniciar: " + error.message, "bad");
      $("startHost").disabled = false;
    }
  }

  function sendTalkbackTo(peerId) {
    if (!talkbackStream || !hostPeer) return;
    const profile = musicianProfiles.get(peerId);
    if (talkbackActiveGroup !== "all" && (!profile || profile.group !== talkbackActiveGroup)) return;
    const call = hostPeer.call(peerId, talkbackStream, { metadata: { type: "talkback" } });
    if (call) talkbackCalls.push(call);
  }

  async function startTalkback() {
    if (!talkbackPressed) return;
    const target = $("talkbackTarget").value;
    const recipients = Array.from(hostConnections.entries()).filter(([peerId, connection]) => {
      const profile = musicianProfiles.get(peerId);
      return connection.open && (target === "all" || profile && profile.group === target);
    });
    if (!recipients.length) throw new Error(target === "all"
      ? "Primero conecta un músico."
      : "No hay músicos conectados en el grupo " + musicianGroups[target] + ".");
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if ($("talkbackDevice").value) audio.deviceId = { exact: $("talkbackDevice").value };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audio });
    if (!talkbackPressed) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    talkbackActiveGroup = target;
    talkbackStream = stream;
    recipients.forEach(([peerId]) => {
      sendTalkbackTo(peerId);
    });
    $("talkbackPtt").setAttribute("aria-pressed", "true");
    $("talkbackPtt").textContent = "Hablando a " + (target === "all" ? "todos" : musicianGroups[target]) + " · suelta para terminar";
    setStatus("hostStatus", "Talkback en vivo para " + (target === "all" ? "todos los músicos" : musicianGroups[target]) + ".", "ok");
  }

  function stopTalkback() {
    talkbackPressed = false;
    talkbackCalls.forEach(call => call.close());
    talkbackCalls = [];
    if (talkbackStream) talkbackStream.getTracks().forEach(track => track.stop());
    talkbackStream = null;
    $("talkbackPtt").setAttribute("aria-pressed", "false");
    $("talkbackPtt").textContent = "Presiona y mantén para hablar";
  }

  function stopHost() {
    if (activeRole === "host") stopClick();
    stopTalkback();
    if (hostPeer) hostPeer.destroy();
    hostPeer = null;
    hostConnections.clear();
    musicianProfiles.clear();
    hostMixCalls.clear();
    stopConnectionMonitor();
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
    $("activateHostAudio").classList.add("hidden");
    $("channelCount").disabled = false;
    renderHostChannelNames();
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
    const ids = Array.isArray(metadata.channelIds) ? metadata.channelIds : null;
    configureChannelCount(channelCount, names, ids, true);
    routeIncomingMix(tracks.slice(0, channelCount));
    activeMixCall = call;
    startConnectionMonitor();
    const profile = profiles.find(item => item.id === activeProfileId);
    if (profile && profile.mix) applyScene(profile.mix);
    if (activeSceneName && scenes[activeSceneName]) applyScene(scenes[activeSceneName]);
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
    manualDisconnect = true;
    if (roomReconnectTimer !== null) window.clearTimeout(roomReconnectTimer);
    roomReconnectTimer = null;
    if (roomConnection) roomConnection.close();
    roomConnection = null;
    roomReconnectAttempt = 0;
    stopConnectionMonitor();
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
    activeMixCall = null;
    if (receiverPeer) receiverPeer.destroy();
    receiverPeer = null;
    $("connectMusician").disabled = false;
    $("disconnectMusician").disabled = true;
    setStatus("musicianStatus", "Desconectado.");
    setStatus("audioStatus", "Esperando conexión con la sala.");
    setStatus("talkbackStatus", "");
    setStatus("musicianConnectionHealth", "Conexión: desconectada.", "");
  }

  function scheduleRoomReconnect() {
    if (manualDisconnect || roomReconnectTimer !== null || !receiverPeer) return;
    if (navigator.onLine === false) {
      setStatus("musicianConnectionHealth", "Conexión: sin Internet; esperando reconexión de red.", "bad");
      return;
    }
    roomReconnectAttempt += 1;
    const delay = Math.min(15000, 1000 * Math.pow(2, Math.min(roomReconnectAttempt - 1, 4)));
    setStatus("musicianConnectionHealth", "Conexión interrumpida; reintentando en " + Math.ceil(delay / 1000) + " s (intento " + roomReconnectAttempt + ").", "bad");
    roomReconnectTimer = window.setTimeout(() => {
      roomReconnectTimer = null;
      if (roomConnection && roomConnection.open) {
        roomReconnectAttempt = 0;
        return;
      }
      const previousConnection = roomConnection;
      roomConnection = null;
      if (previousConnection) previousConnection.close();
      openRoomConnection();
    }, delay);
  }

  function openRoomConnection() {
    if (!receiverPeer || manualDisconnect || roomConnection) return;
    const code = $("joinCode").value.trim().toUpperCase();
    try {
      const connection = receiverPeer.connect(roomPrefix + code);
      roomConnection = connection;
      connection.on("open", () => {
        roomReconnectAttempt = 0;
        setStatus("musicianStatus", "Conectado a la sala " + code + ". Esperando audio…", "ok");
        setStatus("musicianConnectionHealth", "Conexión: sala conectada; midiendo audio…", "");
        sendMusicianProfile();
      });
      connection.on("error", error => {
        setStatus("musicianStatus", "No se pudo conectar: " + error.message, "bad");
        scheduleRoomReconnect();
      });
      connection.on("close", () => {
        if (roomConnection !== connection) return;
        roomConnection = null;
        if (!manualDisconnect) scheduleRoomReconnect();
      });
    } catch (error) {
      setStatus("musicianStatus", "No se pudo abrir la conexión: " + error.message, "bad");
      roomConnection = null;
      scheduleRoomReconnect();
    }
  }

  async function connectMusician(options) {
    const automatic = Boolean(options && options.automatic);
    if (!window.Peer) throw new Error("No se pudo cargar el servicio de conexión. Revisa Internet y recarga.");
    const code = $("joinCode").value.trim().toUpperCase();
    if (!roomCodePattern.test(code)) throw new Error("Escribe el código de sala de ocho caracteres.");
    try {
      localStorage.setItem(savedRoomCodeKey, code);
    } catch (error) {
      setStatus("musicianStatus", "No se pudo guardar el código para la próxima vez: " + error.message, "bad");
    }
    if (receiverPeer) disconnectMusician();
    manualDisconnect = false;
    roomReconnectAttempt = 0;
    $("connectMusician").disabled = true;
    if (automatic) {
      createAudioGraph();
      $("activateMusicianAudio").classList.remove("hidden");
    } else {
      await resumeAudio();
      $("activateMusicianAudio").classList.toggle("hidden", context.state === "running");
    }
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
          if (activeMixCall && activeMixCall !== incoming) return;
          if (activeMixCall === incoming) {
            activeMixCall = null;
            stopConnectionMonitor();
          }
          channelSources.forEach(source => source.disconnect());
          channelSources = [];
          incomingMixTracks = [];
          setStatus("musicianStatus", "Se cerró la transmisión de la sala.", "bad");
          setStatus("audioStatus", "Esperando conexión con la sala.");
          updateConnectionHealth();
          if (!manualDisconnect && roomConnection && roomConnection.open) {
            roomConnection.send({ type: "request-mix" });
          }
        }
      });
      incoming.on("error", error => {
        setStatus("musicianStatus", "Error de audio: " + error.message, "bad");
        if (type !== "talkback" && roomConnection && roomConnection.open) {
          roomConnection.send({ type: "request-mix" });
        }
      });
      receiverCalls.push(incoming);
    });
    receiverPeer.on("open", openRoomConnection);
    receiverPeer.on("error", error => {
      setStatus("musicianStatus", "Error de conexión: " + (error.type || error.message), "bad");
      if (!roomConnection) scheduleRoomReconnect();
    });
    receiverPeer.on("disconnected", () => {
      setStatus("musicianStatus", "Se perdió la señalización; intentando restablecerla…", "bad");
      if (typeof receiverPeer.reconnect === "function") {
        try {
          receiverPeer.reconnect();
        } catch (error) {
          setStatus("musicianStatus", "No se pudo restablecer la señalización: " + error.message, "bad");
        }
      }
      scheduleRoomReconnect();
    });
    $("disconnectMusician").disabled = false;
    setStatus("musicianStatus", "Conectando a la sala…");
    setStatus("musicianConnectionHealth", "Conexión: conectando…", "");
  }

  function stopClick() {
    if (clickTimer !== null) window.clearInterval(clickTimer);
    clickTimer = null;
    if (countInTimer !== null) window.clearTimeout(countInTimer);
    countInTimer = null;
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
    const bpm = Math.min(240, Math.max(40, Number($("bpm").value) || 90));
    const countInBars = Number($("countInBars").value) || 0;
    nextBeat = getActiveAudioContext().currentTime;
    beatCount = 0;
    scheduleClick();
    clickTimer = window.setInterval(scheduleClick, 25);
    $("clickToggle").setAttribute("aria-pressed", "true");
    $("clickToggle").textContent = "Detener click";
    if (countInBars > 0) {
      setStatus("guideStatus", "Cuenta de entrada: " + countInBars + (countInBars === 1 ? " compás" : " compases") + " a " + bpm + " BPM.", "ok");
      countInTimer = window.setTimeout(() => {
        countInTimer = null;
        if (clickTimer !== null) setStatus("guideStatus", "Click activo · " + bpm + " BPM.", "ok");
      }, countInBars * 4 * 60 / bpm * 1000);
    } else {
      setStatus("guideStatus", "Click activo · " + bpm + " BPM.", "ok");
    }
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
      countInBars: $("countInBars").value,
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
    ["master", "limit", "bpm", "countInBars", "clickVolume"].forEach(id => {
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
          activeSceneName = name;
          setStatus("sceneStatus", "Mezcla cargada: " + name + ".", "ok");
        } catch (error) {
          setStatus("sceneStatus", "No se pudo cargar: " + error.message, "bad");
        }
      });
      list.appendChild(button);
    });
  }

  function saveScenes(successMessage) {
    try {
      localStorage.setItem(sceneStorageKey(activeProfileId), JSON.stringify(scenes));
      setStatus("sceneStatus", successMessage || "Escena guardada en este dispositivo.", "ok");
      renderScenes();
    } catch (error) {
      setStatus("sceneStatus", "No se pudo guardar: " + error.message, "bad");
    }
  }

  function renderProfiles() {
    const select = $("profileSelect");
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Selecciona un perfil";
    select.appendChild(placeholder);
    profiles.forEach(profile => {
      const option = document.createElement("option");
      option.value = profile.id;
      option.textContent = profile.name;
      select.appendChild(option);
    });
    select.value = profiles.some(profile => profile.id === activeProfileId) ? activeProfileId : "";
  }

  function loadProfile(id) {
    const profile = profiles.find(item => item.id === id);
    if (!profile) return;
    activeProfileId = profile.id;
    profileSaved = true;
    activeSceneName = "";
    $("profileName").value = profile.name;
    $("profileGroup").value = profile.group;
    scenes = loadScenes(activeProfileId);
    renderScenes();
    if (profile.mix) applyScene(profile.mix);
    $("saveScene").disabled = false;
    renderProfiles();
    sendMusicianProfile();
  }

  function startNewProfile() {
    activeProfileId = makeProfileId();
    profileSaved = false;
    activeSceneName = "";
    scenes = Object.create(null);
    $("profileSelect").value = "";
    $("profileName").value = "";
    $("profileGroup").value = "other";
    $("myInstrument").value = channelSpecs[0].id;
    moreMe = false;
    $("moreMe").setAttribute("aria-pressed", "false");
    applyMix();
    renderScenes();
    $("saveScene").disabled = true;
    setStatus("profileStatus", "Perfil nuevo: elige nombre, grupo e instrumento y guárdalo.", "");
  }

  function saveProfile() {
    const name = $("profileName").value.trim().slice(0, 40);
    const group = $("profileGroup").value;
    if (!name) throw new Error("Escribe el nombre del músico.");
    if (!Object.prototype.hasOwnProperty.call(musicianGroups, group)) throw new Error("Selecciona un grupo válido.");
    const existing = profiles.find(profile => profile.id === activeProfileId);
    if (!existing && profiles.length >= 20) throw new Error("Ya hay 20 perfiles guardados en este dispositivo.");
    const profile = {
      id: existing ? existing.id : activeProfileId,
      name: name,
      group: group,
      mix: readScene()
    };
    const nextProfiles = existing
      ? profiles.map(item => item.id === existing.id ? profile : item)
      : profiles.concat(profile);
    localStorage.setItem(profileStorageKey, JSON.stringify(nextProfiles));
    profiles = nextProfiles;
    activeProfileId = profile.id;
    profileSaved = true;
    $("saveScene").disabled = false;
    $("profileName").value = name;
    renderProfiles();
    setStatus("profileStatus", "Perfil y mezcla personal guardados en este dispositivo.", "ok");
    sendMusicianProfile();
  }

  function makeProfileId() {
    return "profile-" + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  }

  function exportScenes() {
    const payload = JSON.stringify({ format: "livevoz-scenes", version: 1, scenes: scenes }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: "application/json" }));
    const link = document.createElement("a");
    const name = $("profileName").value.trim().replace(/[^a-z0-9_-]+/gi, "-").slice(0, 30) || "musico";
    link.href = url;
    link.download = "livevoz-escenas-" + name + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("sceneStatus", "Escenas exportadas a un archivo JSON.", "ok");
  }

  function normalizeImportedScenes(payload) {
    const source = payload && payload.scenes && typeof payload.scenes === "object" ? payload.scenes : payload;
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      throw new Error("El archivo no contiene una colección de escenas válida.");
    }
    const entries = Object.entries(source);
    if (!entries.length || entries.length > 100) throw new Error("El archivo debe contener entre 1 y 100 escenas.");
    const normalized = Object.create(null);
    const normalizeNumber = (value, min, max) => {
      const number = Number(value);
      if (!Number.isInteger(number) || number < min || number > max) throw new Error("Una escena contiene un valor fuera de rango.");
      return String(number);
    };
    entries.forEach(([name, scene]) => {
      const safeName = name.trim().slice(0, 40);
      if (!safeName || !scene || typeof scene !== "object" || Array.isArray(scene)) {
        throw new Error("El archivo contiene un nombre o una escena no válida.");
      }
      const safeScene = {};
      if (typeof scene.moreMe === "boolean") safeScene.moreMe = scene.moreMe;
      if (typeof scene.myInstrument === "string" && isValidChannelId(scene.myInstrument)) safeScene.myInstrument = scene.myInstrument;
      [["master", 0, 100], ["limit", 10, 80], ["bpm", 40, 240], ["clickVolume", 0, 100]]
        .forEach(([key, min, max]) => {
          if (scene[key] !== undefined) safeScene[key] = normalizeNumber(scene[key], min, max);
        });
      if (scene.countInBars !== undefined) {
        const bars = Number(scene.countInBars);
        if (![0, 1, 2, 4].includes(bars)) throw new Error("Una escena contiene una cuenta de entrada no válida.");
        safeScene.countInBars = String(bars);
      }
      if (scene.channels && typeof scene.channels === "object" && !Array.isArray(scene.channels)) {
        safeScene.channels = {};
        Object.entries(scene.channels).forEach(([id, values]) => {
          if (!isValidChannelId(id) || !values || typeof values !== "object") return;
          safeScene.channels[id] = {
            volume: normalizeNumber(values.volume, 0, 100),
            pan: normalizeNumber(values.pan, -100, 100)
          };
        });
      }
      if (!Object.keys(safeScene).length) throw new Error("Una escena no tiene ajustes compatibles.");
      normalized[safeName] = safeScene;
    });
    return normalized;
  }

  async function importScenes(file) {
    if (!file) return;
    if (file.size > 1024 * 1024) throw new Error("El archivo supera el límite de 1 MB.");
    const imported = normalizeImportedScenes(JSON.parse(await file.text()));
    const merged = Object.assign(Object.create(null), scenes);
    Object.keys(imported).forEach(name => { merged[name] = imported[name]; });
    if (Object.keys(merged).length > 100) throw new Error("La importación superaría el límite de 100 escenas.");
    scenes = merged;
    saveScenes(Object.keys(imported).length + " escena(s) importada(s).");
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

  function showMusicianMode(options) {
    activeRole = "musician";
    $("rolePanel").classList.add("hidden");
    $("musicianPanel").classList.remove("hidden");
    $("monitorPanel").classList.remove("hidden");
    $("metronomePanel").classList.remove("hidden");
    $("scenesPanel").classList.remove("hidden");
    if (!(options && options.automatic)) {
      resumeAudio().then(() => $("activateMusicianAudio").classList.add("hidden"))
        .catch(error => setStatus("audioStatus", "Audio listo al conectar: " + error.message));
    }
    enumerateOutputs().catch(error => setStatus("outputStatus", "No se pudieron buscar salidas: " + error.message, "bad"));
  }

  function restoreHostChannelLayout() {
    const saved = loadChannelLayout();
    configureChannelCount(saved.length, saved.map(channel => channel.name), saved.map(channel => channel.id), true);
    channelSpecs.forEach((channel, index) => { channel.inputIndex = saved[index].inputIndex; });
    $("channelCount").value = channelSpecs.length;
    setStatus("channelCountStatus", channelSpecs.length + " canal(es) listos. La interfaz debe exponer al menos esa cantidad.", "");
    renderHostChannelNames();
  }

  function showHostMode(options) {
    const settings = options || {};
    activeRole = "host";
    if (settings.mobileHost) {
      configureChannelCount(1);
      $("channelCount").value = "1";
      setStatus("channelCountStatus", "Sala móvil: se transmitirá el micrófono como un canal.", "");
    } else {
      restoreHostChannelLayout();
    }
    $("rolePanel").classList.add("hidden");
    $("musicianPanel").classList.add("hidden");
    $("hostPanel").classList.remove("hidden");
    $("monitorPanel").classList.remove("hidden");
    $("metronomePanel").classList.remove("hidden");
    $("scenesPanel").classList.remove("hidden");
    if (settings.skipDeviceScan) return;
    enumerateInputs().then(enumerateOutputs).then(() => {
      if (settings.automatic) return startHost({ automatic: true });
    }).catch(error => setStatus("hostStatus", settings.automatic
      ? "No se pudo iniciar automáticamente: " + error.message + ". Revisa el permiso y pulsa Iniciar transmisión."
      : "No se pudieron buscar dispositivos: " + error.message, "bad"));
  }

  function isMobileDevice() {
    if (navigator.userAgentData && typeof navigator.userAgentData.mobile === "boolean") {
      return navigator.userAgentData.mobile;
    }
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
      navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  }

  function createMobileRoom() {
    disconnectMusician();
    showHostMode({ mobileHost: true, skipDeviceScan: true });
    startHost().catch(error => {
      setStatus("hostStatus", "No se pudo crear la sala móvil: " + error.message, "bad");
      $("startHost").disabled = false;
    });
  }

  function startAutomaticMode() {
    if (!isMobileDevice()) {
      showHostMode({ automatic: true });
      return;
    }
    $("createOwnRoom").classList.remove("hidden");
    showMusicianMode({ automatic: true });
    const params = new URLSearchParams(window.location.search);
    const linkedCode = (params.get("room") || "").trim().toUpperCase();
    const savedCode = (localStorage.getItem(savedRoomCodeKey) || "").trim().toUpperCase();
    const code = roomCodePattern.test(linkedCode) ? linkedCode : savedCode;
    if (!roomCodePattern.test(code)) {
      setStatus("musicianStatus", "No hay una sala guardada. Escribe el código para unirte o crea tu propia sala.", "");
      return;
    }
    $("joinCode").value = code;
    setStatus("musicianStatus", "Intentando reconectar automáticamente a la sala " + code + "…", "");
    window.setTimeout(() => {
      connectMusician({ automatic: true }).catch(error => {
        $("connectMusician").disabled = false;
        setStatus("musicianStatus", "No se pudo conectar automáticamente: " + error.message + ". Puedes reintentar o crear tu propia sala.", "bad");
      });
    }, 0);
  }

  async function activateAudio() {
    try {
      if (activeRole === "host") await resumeActiveAudio();
      else await resumeAudio();
      $("activateHostAudio").classList.add("hidden");
      $("activateMusicianAudio").classList.add("hidden");
      if (activeRole === "host" && hostPeer) {
        setStatus("hostStatus", "Audio activo. Comparte el código de sala " + $("roomCode").textContent + ".", "ok");
      } else if (activeRole === "musician" && activeMixCall) {
        setStatus("audioStatus", "Audio activo · mezcla en vivo.", "ok");
      }
    } catch (error) {
      const statusId = activeRole === "host" ? "hostStatus" : "musicianStatus";
      setStatus(statusId, "No se pudo activar el audio: " + error.message, "bad");
    }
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

  $("channelCount").value = channelSpecs.length;
  buildChannelControls();
  renderProfiles();
  loadProfile(activeProfileId);
  renderScenes();
  $("chooseHost").addEventListener("click", showHostMode);
  $("chooseMusician").addEventListener("click", showMusicianMode);
  $("backFromHost").addEventListener("click", backToRoles);
  $("backFromMusician").addEventListener("click", backToRoles);
  $("refreshDevices").addEventListener("click", () => {
    enumerateInputs().catch(error => setStatus("hostStatus", "No se pudieron buscar dispositivos: " + error.message, "bad"));
  });
  $("interfaceDevice").addEventListener("change", event => {
    try {
      localStorage.setItem(interfaceDeviceStorageKey, event.currentTarget.value);
    } catch (error) {
      setStatus("hostStatus", "No se pudo guardar la interfaz seleccionada: " + error.message, "bad");
    }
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
  $("activateHostAudio").addEventListener("click", activateAudio);
  $("activateMusicianAudio").addEventListener("click", activateAudio);
  $("stopHost").addEventListener("click", stopHost);
  $("shareRoomLink").addEventListener("click", async () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("room", $("roomCode").textContent);
      await navigator.clipboard.writeText(url.toString());
      setStatus("listenerStatus", "Enlace copiado. Al abrirlo, el músico intentará conectarse automáticamente.", "ok");
    } catch (error) {
      setStatus("listenerStatus", "No se pudo copiar el enlace: " + error.message + ". Comparte el código " + $("roomCode").textContent + ".", "bad");
    }
  });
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
  const talkbackButton = $("talkbackPtt");
  function pressTalkback(event) {
    if (talkbackPressed) return;
    talkbackPressed = true;
    talkbackButton.setAttribute("aria-pressed", "true");
    talkbackButton.textContent = "Preparando talkback…";
    if (event.type === "pointerdown" && talkbackButton.setPointerCapture) {
      talkbackButton.setPointerCapture(event.pointerId);
    }
    startTalkback().catch(error => {
      stopTalkback();
      setStatus("hostStatus", "No se pudo iniciar talkback: " + error.message, "bad");
    });
  }
  function releaseTalkback() {
    if (!talkbackPressed && !talkbackStream) return;
    const wasLive = Boolean(talkbackStream);
    stopTalkback();
    if (wasLive) setStatus("hostStatus", "Talkback detenido.");
  }
  talkbackButton.addEventListener("pointerdown", pressTalkback);
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(type => talkbackButton.addEventListener(type, releaseTalkback));
  window.addEventListener("pointerup", releaseTalkback);
  window.addEventListener("pointercancel", releaseTalkback);
  talkbackButton.addEventListener("keydown", event => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) {
      event.preventDefault();
      pressTalkback(event);
    }
  });
  talkbackButton.addEventListener("keyup", event => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      releaseTalkback();
    }
  });
  window.addEventListener("blur", releaseTalkback);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) releaseTalkback();
  });
  $("connectMusician").addEventListener("click", () => {
    connectMusician().catch(error => {
      setStatus("musicianStatus", "No se pudo conectar: " + error.message, "bad");
      $("connectMusician").disabled = false;
    });
  });
  $("createOwnRoom").addEventListener("click", createMobileRoom);
  $("disconnectMusician").addEventListener("click", disconnectMusician);
  $("moreMe").addEventListener("click", event => {
    moreMe = !moreMe;
    event.currentTarget.setAttribute("aria-pressed", String(moreMe));
    applyMix();
  });
  $("myInstrument").addEventListener("change", () => {
    applyMix();
    sendMusicianProfile();
  });
  $("profileSelect").addEventListener("change", event => {
    if (event.currentTarget.value) loadProfile(event.currentTarget.value);
  });
  $("profileName").addEventListener("change", sendMusicianProfile);
  $("profileGroup").addEventListener("change", sendMusicianProfile);
  $("newProfile").addEventListener("click", startNewProfile);
  $("saveProfile").addEventListener("click", () => {
    try {
      saveProfile();
    } catch (error) {
      setStatus("profileStatus", "No se pudo guardar el perfil: " + error.message, "bad");
    }
  });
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
    if (!profileSaved) {
      setStatus("sceneStatus", "Guarda primero el perfil nuevo para asociar escenas.", "bad");
      return;
    }
    const name = $("sceneName").value.trim();
    if (!name) {
      setStatus("sceneStatus", "Escribe el nombre de la canción.", "bad");
      $("sceneName").focus();
      return;
    }
    scenes[name] = readScene();
    activeSceneName = name;
    saveScenes();
    $("sceneName").value = "";
  });
  $("exportScenes").addEventListener("click", () => {
    try {
      exportScenes();
    } catch (error) {
      setStatus("sceneStatus", "No se pudieron exportar las escenas: " + error.message, "bad");
    }
  });
  $("importScenes").addEventListener("click", () => $("importScenesFile").click());
  $("importScenesFile").addEventListener("change", event => {
    const input = event.currentTarget;
    const file = input.files[0];
    importScenes(file).catch(error => setStatus("sceneStatus", "No se pudieron importar las escenas: " + error.message, "bad"))
      .finally(() => { input.value = ""; });
  });
  window.addEventListener("online", () => {
    if (receiverPeer && !manualDisconnect && (!roomConnection || !roomConnection.open)) scheduleRoomReconnect();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      if (!$("hostPanel").classList.contains("hidden")) setStatus("hostStatus", "Modo sin conexión no disponible: " + error.message, "bad");
    });
  }
  startAutomaticMode();
})();
