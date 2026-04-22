/**
 * client/js/teacher.js
 * Lógica WebRTC do professor.
 *
 * Fluxo:
 * 1. Conectar ao servidor via Socket.io
 * 2. Entrar na sala → obter rtpCapabilities do router
 * 3. Carregar mediasoup-client Device com as rtpCapabilities
 * 4. Criar SendTransport → produzir vídeo e áudio
 * 5. Controlar gravação (start/stop)
 * 6. Chat em tempo real
 */

// mediasoup-client é carregado via CDN no teacher.html
// const { Device } = mediasoupClient;  — disponível globalmente

const params = new URLSearchParams(window.location.search);
const ROOM_ID   = params.get('room') || 'sala-001';
const USER_NAME = params.get('name') || 'Professor';

let socket;
let device;
let sendTransport;
let videoProducer;
let audioProducer;
let localStream;
let isRecording = false;

// ── Elementos UI ─────────────────────────────────────────────────────────
const videoEl       = document.getElementById('localVideo');
const statusEl      = document.getElementById('status');
const startBtn      = document.getElementById('startLiveBtn');
const stopBtn       = document.getElementById('stopLiveBtn');
const recordBtn     = document.getElementById('recordBtn');
const stopRecordBtn = document.getElementById('stopRecordBtn');
const chatInput     = document.getElementById('chatInput');
const chatSend      = document.getElementById('chatSend');
const chatBox       = document.getElementById('chatBox');
const roomLabel     = document.getElementById('roomLabel');
const participantCount = document.getElementById('participantCount');

roomLabel.textContent = `Sala: ${ROOM_ID}`;

// ── Utilitários UI ────────────────────────────────────────────────────────
function setStatus(msg, type = 'info') {
  statusEl.textContent = msg;
  statusEl.className = `status ${type}`;
}

function addChatMessage(sender, message, isOwn = false) {
  const div = document.createElement('div');
  div.className = `chat-msg ${isOwn ? 'own' : ''}`;
  div.innerHTML = `<span class="sender">${sender}</span><span class="text">${message}</span>`;
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
}

function log(msg) {
  console.log(`[Teacher] ${msg}`);
}

// ── 1. Inicializar câmara e microfone ─────────────────────────────────────
async function initMedia() {
  try {
    setStatus('A aceder à câmara e microfone...', 'info');
    localStream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        sampleRate: 48000,
      },
    });

    videoEl.srcObject = localStream;
    setStatus('Câmara activa. Clica em "Iniciar Aula" para transmitir.', 'success');
    startBtn.disabled = false;
    log('Media local pronto');
    return true;
  } catch (err) {
    setStatus(`Erro ao aceder à câmara: ${err.message}`, 'error');
    log(`Erro media: ${err}`);
    return false;
  }
}

// ── 2. Conectar ao servidor ───────────────────────────────────────────────
function connectSocket() {
  socket = io();

  socket.on('connect', () => {
    log(`Socket conectado: ${socket.id}`);
  });

  socket.on('disconnect', () => {
    setStatus('Desconectado do servidor', 'error');
    log('Socket desconectado');
  });

  // Novo participante entrou
  socket.on('newPeer', ({ socketId, role }) => {
    log(`Novo peer: ${role} — ${socketId}`);
    addChatMessage('Sistema', `${role === 'student' ? 'Estudante' : 'Professor'} entrou na sala`);
  });

  // Participante saiu
  socket.on('peerLeft', ({ socketId }) => {
    addChatMessage('Sistema', 'Um participante saiu da sala');
  });

  // Mensagem de chat
  socket.on('chatMessage', ({ senderName, message, socketId }) => {
    const isOwn = socketId === socket.id;
    addChatMessage(isOwn ? 'Tu' : senderName, message, isOwn);
  });

  // Gravação iniciada (confirmação)
  socket.on('recordingStarted', ({ outputPath }) => {
    setStatus(`🔴 A gravar — Ficheiro: ${outputPath}`, 'recording');
    isRecording = true;
    recordBtn.disabled = true;
    stopRecordBtn.disabled = false;
  });

  // Gravação parada
  socket.on('recordingStopped', ({ outputPath, reason }) => {
    if (reason === 'professor_disconnected') {
      setStatus('Gravação parada (professor desconectou)', 'info');
    } else {
      setStatus(`✅ Gravação guardada: ${outputPath}`, 'success');
    }
    isRecording = false;
    recordBtn.disabled = false;
    stopRecordBtn.disabled = true;
  });
}

// ── 3. Entrar na sala e iniciar transmissão ───────────────────────────────
async function startLive() {
  try {
    startBtn.disabled = true;
    setStatus('A conectar à sala...', 'info');

    // 3.1 Entrar na sala — obter rtpCapabilities
    const { success, rtpCapabilities, error } = await emitAsync('joinRoom', {
      roomId: ROOM_ID,
      role: 'teacher',
    });

    if (!success) throw new Error(error);
    log(`Entrou na sala ${ROOM_ID}`);

    // 3.2 Criar Device mediasoup-client
    device = new mediasoupClient.Device();
    await device.load({ routerRtpCapabilities: rtpCapabilities });
    log('Device carregado');

    // 3.3 Criar Send Transport
    const { params: transportParams } = await emitAsync('createSendTransport', {});
    sendTransport = device.createSendTransport(transportParams);
    log(`SendTransport criado: ${sendTransport.id}`);

    // Evento: conectar transport (handshake DTLS)
    sendTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
      try {
        await emitAsync('connectTransport', {
          transportId: sendTransport.id,
          dtlsParameters,
        });
        callback();
      } catch (err) {
        errback(err);
      }
    });

    // Evento: produzir (enviar stream ao servidor)
    sendTransport.on('produce', async ({ kind, rtpParameters, appData }, callback, errback) => {
      try {
        const { id } = await emitAsync('produce', { kind, rtpParameters, appData });
        callback({ id });
      } catch (err) {
        errback(err);
      }
    });

    // 3.4 Produzir vídeo
    const videoTrack = localStream.getVideoTracks()[0];
    videoProducer = await sendTransport.produce({
      track: videoTrack,
      encodings: [
        { maxBitrate: 100000 },  // low
        { maxBitrate: 300000 },  // medium
        { maxBitrate: 900000 },  // high
      ],
      codecOptions: { videoGoogleStartBitrate: 1000 },
    });

    // 3.5 Produzir áudio
    const audioTrack = localStream.getAudioTracks()[0];
    audioProducer = await sendTransport.produce({ track: audioTrack });

    log('Producers criados — vídeo e áudio activos');
    setStatus('🟢 Aula ao vivo activa', 'success');
    stopBtn.disabled = false;
    recordBtn.disabled = false;
    addChatMessage('Sistema', 'Aula iniciada. Estudantes podem entrar agora.');

  } catch (err) {
    setStatus(`Erro ao iniciar aula: ${err.message}`, 'error');
    log(`Erro startLive: ${err}`);
    startBtn.disabled = false;
  }
}

// ── 4. Parar transmissão ──────────────────────────────────────────────────
async function stopLive() {
  if (isRecording) await stopRecording();

  if (videoProducer) { videoProducer.close(); videoProducer = null; }
  if (audioProducer) { audioProducer.close(); audioProducer = null; }
  if (sendTransport) { sendTransport.close(); sendTransport = null; }

  localStream?.getTracks().forEach(t => t.stop());

  socket.disconnect();
  setStatus('Aula terminada', 'info');
  stopBtn.disabled = true;
  recordBtn.disabled = true;
  startBtn.disabled = false;
  addChatMessage('Sistema', 'Aula terminada pelo professor.');
}

// ── 5. Gravação ───────────────────────────────────────────────────────────
async function startRecording() {
  const { success, error, outputPath } = await emitAsync('startRecording', {});
  if (!success) {
    setStatus(`Erro ao gravar: ${error}`, 'error');
  }
}

async function stopRecording() {
  const { success, error } = await emitAsync('stopRecording', {});
  if (!success) {
    setStatus(`Erro ao parar gravação: ${error}`, 'error');
  }
}

// ── 6. Chat ───────────────────────────────────────────────────────────────
function sendChatMessage() {
  const msg = chatInput.value.trim();
  if (!msg || !socket?.connected) return;
  socket.emit('chatMessage', { message: msg, senderName: USER_NAME });
  chatInput.value = '';
}

chatSend.addEventListener('click', sendChatMessage);
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChatMessage();
});

// ── Botões ────────────────────────────────────────────────────────────────
startBtn.addEventListener('click', startLive);
stopBtn.addEventListener('click', stopLive);
recordBtn.addEventListener('click', startRecording);
stopRecordBtn.addEventListener('click', stopRecording);

// ── Utilitário: Socket emit como Promise ──────────────────────────────────
function emitAsync(event, data) {
  return new Promise((resolve, reject) => {
    socket.emit(event, data, (response) => {
      if (response?.success === false) {
        reject(new Error(response.error || `Erro em ${event}`));
      } else {
        resolve(response);
      }
    });
  });
}

// ── Inicializar ───────────────────────────────────────────────────────────
(async () => {
  connectSocket();
  await initMedia();
})();
