/**
 * server.js
 * Entry point do tw_live-module.
 * Express serve os ficheiros estáticos do cliente.
 * Socket.io trata a sinalização WebRTC.
 * MediaSoup processa e distribui os streams de media.
 */

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const cors = require("cors");

const { createWorker } = require("./mediasoup/worker");
const { createWebRtcTransport } = require("./mediasoup/transport");
const {
  getOrCreateRoom,
  addPeer,
  removePeer,
  getOtherProducers,
  getRoom,
  getPeer,
  listRooms,
} = require("./rooms/roomManager");
const { startRecording, stopRecording, listRecordings } = require("./recording/recorder");

// ── Setup Express ──────────────────────────────────────────────────────────
const app = express();
const server = http.createServer(app);

app.use(cors());
app.use(express.json());

// Servir ficheiros estáticos do cliente
app.use(express.static(path.join(__dirname, "../client")));

// ── Rotas REST ─────────────────────────────────────────────────────────────

// Listar salas activas (debug/admin)
app.get("/api/rooms", (req, res) => {
  res.json(listRooms());
});

// Listar gravações no disco
app.get("/api/recordings", (req, res) => {
  res.json(listRecordings());
});

// Servir ficheiros de gravação
app.use("/recordings", express.static(path.join(__dirname, "../recordings")));

// ── Setup Socket.io ────────────────────────────────────────────────────────
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

// ── Sinalização WebRTC via Socket.io ───────────────────────────────────────
io.on("connection", (socket) => {
  console.log(`🔌 Socket conectado: ${socket.id}`);

  // ── 1. ENTRAR NA SALA ────────────────────────────────────────────────────
  socket.on("joinRoom", async ({ roomId, role }, callback) => {
    try {
      const room = await getOrCreateRoom(roomId);
      addPeer(roomId, socket.id, role);

      socket.join(roomId);
      socket.data.roomId = roomId;
      socket.data.role = role;

      // Enviar RTP capabilities do router ao cliente
      // O cliente precisa disso para saber que codecs pode usar
      callback({
        success: true,
        rtpCapabilities: room.router.rtpCapabilities,
      });

      // Notificar outros na sala que um novo peer entrou
      socket.to(roomId).emit("newPeer", {
        socketId: socket.id,
        role,
      });

      console.log(`🏫 ${role} entrou na sala ${roomId} — Socket: ${socket.id}`);
    } catch (err) {
      console.error("Erro joinRoom:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 2. CRIAR SEND TRANSPORT (cliente → servidor) ─────────────────────────
  socket.on("createSendTransport", async (_, callback) => {
    try {
      const { roomId } = socket.data;
      const room = getRoom(roomId);
      const peer = getPeer(roomId, socket.id);

      const { transport, params } = await createWebRtcTransport(room.router);
      peer.sendTransport = transport;

      callback({ success: true, params });
    } catch (err) {
      console.error("Erro createSendTransport:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 3. CRIAR RECV TRANSPORT (servidor → cliente) ─────────────────────────
  socket.on("createRecvTransport", async (_, callback) => {
    try {
      const { roomId } = socket.data;
      const room = getRoom(roomId);
      const peer = getPeer(roomId, socket.id);

      const { transport, params } = await createWebRtcTransport(room.router);
      peer.recvTransport = transport;

      callback({ success: true, params });
    } catch (err) {
      console.error("Erro createRecvTransport:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 4. CONECTAR TRANSPORT (completar handshake DTLS) ─────────────────────
  socket.on("connectTransport", async ({ transportId, dtlsParameters }, callback) => {
    try {
      const { roomId } = socket.data;
      const peer = getPeer(roomId, socket.id);

      // Encontrar o transport pelo ID
      let transport = null;
      if (peer.sendTransport?.id === transportId) transport = peer.sendTransport;
      if (peer.recvTransport?.id === transportId) transport = peer.recvTransport;

      if (!transport) throw new Error(`Transport não encontrado: ${transportId}`);

      await transport.connect({ dtlsParameters });
      callback({ success: true });
    } catch (err) {
      console.error("Erro connectTransport:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 5. PRODUZIR (cliente envia stream ao servidor) ────────────────────────
  socket.on("produce", async ({ kind, rtpParameters, appData }, callback) => {
    try {
      const { roomId } = socket.data;
      const peer = getPeer(roomId, socket.id);

      const producer = await peer.sendTransport.produce({
        kind,
        rtpParameters,
        appData: { ...appData, socketId: socket.id },
      });

      peer.producers.set(producer.id, producer);

      producer.on("transportclose", () => {
        producer.close();
        peer.producers.delete(producer.id);
      });

      // Notificar outros na sala sobre o novo producer
      socket.to(roomId).emit("newProducer", {
        producerId: producer.id,
        socketId: socket.id,
        kind,
      });

      console.log(`📡 Producer criado — Kind: ${kind} | Sala: ${roomId} | Socket: ${socket.id}`);
      callback({ success: true, id: producer.id });
    } catch (err) {
      console.error("Erro produce:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 6. CONSUMIR (servidor envia stream ao cliente) ────────────────────────
  socket.on("consume", async ({ producerId, rtpCapabilities }, callback) => {
    try {
      const { roomId } = socket.data;
      const room = getRoom(roomId);
      const peer = getPeer(roomId, socket.id);

      // Verificar se o router consegue enviar para este cliente
      if (!room.router.canConsume({ producerId, rtpCapabilities })) {
        throw new Error("Router não consegue consumir este producer");
      }

      const consumer = await peer.recvTransport.consume({
        producerId,
        rtpCapabilities,
        paused: true, // começa pausado — cliente confirma quando pronto
      });

      peer.consumers.set(consumer.id, consumer);

      consumer.on("transportclose", () => {
        consumer.close();
        peer.consumers.delete(consumer.id);
      });

      consumer.on("producerclose", () => {
        consumer.close();
        peer.consumers.delete(consumer.id);
        socket.emit("consumerClosed", { consumerId: consumer.id });
      });

      callback({
        success: true,
        params: {
          id: consumer.id,
          producerId,
          kind: consumer.kind,
          rtpParameters: consumer.rtpParameters,
        },
      });
    } catch (err) {
      console.error("Erro consume:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 7. RETOMAR CONSUMER (cliente pronto para receber) ─────────────────────
  socket.on("resumeConsumer", async ({ consumerId }, callback) => {
    try {
      const { roomId } = socket.data;
      const peer = getPeer(roomId, socket.id);
      const consumer = peer.consumers.get(consumerId);

      if (!consumer) throw new Error(`Consumer não encontrado: ${consumerId}`);

      await consumer.resume();
      callback({ success: true });
    } catch (err) {
      console.error("Erro resumeConsumer:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 8. LISTAR PRODUCERS EXISTENTES ───────────────────────────────────────
  socket.on("getProducers", (_, callback) => {
    try {
      const { roomId } = socket.data;
      const producers = getOtherProducers(roomId, socket.id);
      callback({ success: true, producers });
    } catch (err) {
      callback({ success: false, error: err.message });
    }
  });

  // ── 9. INICIAR GRAVAÇÃO (só professor) ────────────────────────────────────
  socket.on("startRecording", async (_, callback) => {
    try {
      const { roomId, role } = socket.data;
      if (role !== "teacher") throw new Error("Só o professor pode iniciar a gravação");

      const room = getRoom(roomId);
      if (room.recording) throw new Error("Gravação já em curso");

      const peer = getPeer(roomId, socket.id);

      // Encontrar producers de áudio e vídeo do professor
      let audioProducer = null;
      let videoProducer = null;

      peer.producers.forEach((producer) => {
        if (producer.kind === "audio") audioProducer = producer;
        if (producer.kind === "video") videoProducer = producer;
      });

      if (!audioProducer || !videoProducer) {
        throw new Error("Professor precisa de ter áudio e vídeo activos para gravar");
      }

      const recording = await startRecording(
        room.router,
        audioProducer,
        videoProducer,
        roomId
      );

      room.recording = recording;

      // Notificar todos na sala
      io.to(roomId).emit("recordingStarted", {
        outputPath: recording.outputPath,
      });

      callback({ success: true, outputPath: recording.outputPath });
    } catch (err) {
      console.error("Erro startRecording:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 10. PARAR GRAVAÇÃO ────────────────────────────────────────────────────
  socket.on("stopRecording", async (_, callback) => {
    try {
      const { roomId, role } = socket.data;
      if (role !== "teacher") throw new Error("Só o professor pode parar a gravação");

      const room = getRoom(roomId);
      if (!room.recording) throw new Error("Nenhuma gravação em curso");

      const outputPath = await stopRecording(room.recording);
      room.recording = null;

      io.to(roomId).emit("recordingStopped", { outputPath });
      callback({ success: true, outputPath });
    } catch (err) {
      console.error("Erro stopRecording:", err);
      callback({ success: false, error: err.message });
    }
  });

  // ── 11. CHAT EM TEMPO REAL ────────────────────────────────────────────────
  socket.on("chatMessage", ({ message, senderName }) => {
    const { roomId } = socket.data;
    const payload = {
      senderName,
      message,
      timestamp: new Date().toISOString(),
      socketId: socket.id,
    };
    // Enviar para todos na sala (incluindo o remetente)
    io.to(roomId).emit("chatMessage", payload);
  });

  // ── 12. DESCONEXÃO ────────────────────────────────────────────────────────
  socket.on("disconnect", async () => {
    const { roomId } = socket.data;
    if (!roomId) return;

    const room = getRoom(roomId);

    // Se o professor sair e houver gravação activa, para a gravação
    if (socket.data.role === "teacher" && room?.recording) {
      await stopRecording(room.recording);
      room.recording = null;
      io.to(roomId).emit("recordingStopped", { reason: "professor_disconnected" });
    }

    removePeer(roomId, socket.id);

    // Notificar sala que peer saiu
    socket.to(roomId).emit("peerLeft", { socketId: socket.id });

    console.log(`🔌 Socket desconectado: ${socket.id}`);
  });
});

// ── Inicializar ────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;

async function init() {
  // Pré-inicializar o MediaSoup Worker
  await createWorker();

  server.listen(PORT, () => {
    console.log("\n╔════════════════════════════════════════╗");
    console.log("║     tw_live-module — Servidor activo   ║");
    console.log(`║     http://localhost:${PORT}              ║`);
    console.log("╚════════════════════════════════════════╝\n");
    console.log("📺 Interface:    http://localhost:" + PORT);
    console.log("🏫 Professor:    http://localhost:" + PORT + "/teacher.html");
    console.log("👤 Estudante:    http://localhost:" + PORT + "/student.html");
    console.log("📋 Salas API:    http://localhost:" + PORT + "/api/rooms");
    console.log("🎬 Gravações:    http://localhost:" + PORT + "/api/recordings\n");
  });
}

init().catch((err) => {
  console.error("❌ Erro ao inicializar:", err);
  process.exit(1);
});
