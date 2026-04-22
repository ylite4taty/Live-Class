/**
 * client/js/student.js
 * Lógica WebRTC do estudante.
 *
 * Fluxo:
 * 1. Conectar ao servidor via Socket.io
 * 2. Entrar na sala → obter rtpCapabilities
 * 3. Carregar mediasoup-client Device
 * 4. Criar RecvTransport → consumir streams do professor
 * 5. Chat em tempo real
 */

const params = new URLSearchParams(window.location.search);
const ROOM_ID   = params.get('room') || 'sala-001';
const USER_NAME = params.get('name') || 'Estudante';

let socket;
let device;
let recvTransport;
let rtpCapabilities;

// ── Elementos UI ──────────────────────────────────────────────────────────
const videoEl      = document.getElementById('remoteVideo');
const statusEl     = document.getElementById('status');
const joinBtn      = document.getElementById('joinBtn');
const leaveBtn     = document.getElementById('leaveBtn');
const chatInput    = document.getElementById('chatInput');
const chatSend     = document.getElementById('chatSend');
const chatBox      = document.getElementById('chatBox');
const roomLabel    = document.getElementById('roomLabel');
const recordingBadge = document.getElementById('recordingBadge');

roomLabel.textContent = `Sala: ${ROOM_ID}`;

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
  console.log(`[Student] ${msg}`);
}

// ── Conectar ao servidor ──────────────────────────────────────────────────
function connectSocket() {
  socket = io();

  socket.on('connect', () => log(`Socket: ${socket.id}`));

  socket.on('disconnect', () => {
    setStatus('Desconectado do servidor', 'error');
  });

  // Novo producer disponível → consumir
  socket.on('newProducer', async ({ producerId, socketId, kind }) => {
    log(`Novo producer: ${kind} de ${socketId}`);
    await consumeProducer(producerId);
  });

  // Professor saiu
  socket.on('peerLeft', ({ socketId }) => {
    addChatMessage('Sistema', 'O professor saiu da sala');
    videoEl.srcObject = null;
    setStatus('O professor encerrou a aula', 'info');
  });

  // Consumer fechado (producer parou)
  socket.on('consumerClosed', ({ consumerId }) => {
    log(`Consumer fechado: ${consumerId}`);
  });

  // Chat
  socket.on('chatMessage', ({ senderName, message, socketId }) => {
    const isOwn = socketId === socket.id;
    addChatMessage(isOwn ? 'Tu' : senderName, message, isOwn);
  });

  // Gravação iniciada
  socket.on('recordingStarted', () => {
    recordingBadge.style.display = 'inline-block';
    addChatMessage('Sistema', '🔴 Esta aula está a ser gravada');
  });

  // Gravação parada
  socket.on('recordingStopped', () => {
    recordingBadge.style.display = 'none';
    addChatMessage('Sistema', 'Gravação terminada');
  });

  socket.on('newPeer', ({ role }) => {
    if (role !== 'student') return;
    addChatMessage('Sistema', 'Novo estudante entrou na sala');
  });
}

// ── Entrar na sala ────────────────────────────────────────────────────────
async function joinRoom() {
  try {
    joinBtn.disabled = true;
    setStatus('A entrar na sala...', 'info');

    // 1. Entrar na sala
    const { success, rtpCapabilities: caps, error } = await emitAsync('joinRoom', {
      roomId: ROOM_ID,
      role: 'student',
    });

    if (!success) throw new Error(error);
    rtpCapabilities = caps;
    log(`Entrou na sala: ${ROOM_ID}`);

    // 2. Criar Device
    device = new mediasoupClient.Device();
    await device.load({ routerRtpCapabilities: rtpCapabilities });
    log('Device carregado');

    // 3. Criar Recv Transport
    await createRecvTransport();

    // 4. Consumir producers já existentes
    const { producers } = await emitAsync('getProducers', {});
    log(`Producers existentes: ${producers.length}`);

    for (const { producerId } of producers) {
      await consumeProducer(producerId);
    }

    setStatus('🟢 Conectado à aula', 'success');
    leaveBtn.disabled = false;
    addChatMessage('Sistema', `Entraste na sala como ${USER_NAME}`);

  } catch (err) {
    setStatus(`Erro ao entrar: ${err.message}`, 'error');
    log(`Erro joinRoom: ${err}`);
    joinBtn.disabled = false;
  }
}

// ── Criar Recv Transport ──────────────────────────────────────────────────
async function createRecvTransport() {
  const { params: transportParams } = await emitAsync('createRecvTransport', {});

  recvTransport = device.createRecvTransport(transportParams);
  log(`RecvTransport criado: ${recvTransport.id}`);

  recvTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
    try {
      await emitAsync('connectTransport', {
        transportId: recvTransport.id,
        dtlsParameters,
      });
      callback();
    } catch (err) {
      errback(err);
    }
  });
}

// ── Consumir um producer (receber stream) ─────────────────────────────────
async function consumeProducer(producerId) {
  try {
    const { params } = await emitAsync('consume', {
      producerId,
      rtpCapabilities: device.rtpCapabilities,
    });

    const consumer = await recvTransport.consume({
      id: params.id,
      producerId: params.producerId,
      kind: params.kind,
      rtpParameters: params.rtpParameters,
    });

    // Retomar consumer (estava pausado no servidor)
    await emitAsync('resumeConsumer', { consumerId: consumer.id });

    // Adicionar a track ao elemento de vídeo
    if (!videoEl.srcObject) {
      videoEl.srcObject = new MediaStream();
    }
    videoEl.srcObject.addTrack(consumer.track);

    log(`Consumer criado: ${params.kind} — ID: ${consumer.id}`);
  } catch (err) {
    log(`Erro consumeProducer: ${err}`);
  }
}

// ── Sair da sala ──────────────────────────────────────────────────────────
function leaveRoom() {
  socket.disconnect();
  videoEl.srcObject = null;
  setStatus('Saíste da aula', 'info');
  leaveBtn.disabled = true;
  joinBtn.disabled = false;
}

// ── Chat ──────────────────────────────────────────────────────────────────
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

joinBtn.addEventListener('click', joinRoom);
leaveBtn.addEventListener('click', leaveRoom);

// ── Utilitário ────────────────────────────────────────────────────────────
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

// ── Init ──────────────────────────────────────────────────────────────────
connectSocket();
