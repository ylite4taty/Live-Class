/**
 * rooms/roomManager.js
 * Gere as salas de aula activas.
 * Cada sala tem: 1 Router, 1 Professor, N Estudantes, 1 Gravação (opcional).
 */

const { createRouter } = require("../mediasoup/worker");
const { createWebRtcTransport } = require("../mediasoup/transport");

// Map de salas activas: roomId => Room
const rooms = new Map();

/**
 * Estrutura de uma Sala:
 * {
 *   id: string,
 *   router: MediaSoupRouter,
 *   peers: Map<socketId, Peer>,
 *   recording: RecordingProcess | null,
 *   createdAt: Date
 * }
 *
 * Estrutura de um Peer:
 * {
 *   socketId: string,
 *   role: 'teacher' | 'student',
 *   sendTransport: Transport | null,
 *   recvTransport: Transport | null,
 *   producers: Map<producerId, Producer>,  // streams que este peer envia
 *   consumers: Map<consumerId, Consumer>,  // streams que este peer recebe
 * }
 */

/**
 * Cria ou retorna uma sala existente.
 */
async function getOrCreateRoom(roomId) {
  if (rooms.has(roomId)) {
    return rooms.get(roomId);
  }

  const router = await createRouter();

  const room = {
    id: roomId,
    router,
    peers: new Map(),
    recording: null,
    createdAt: new Date(),
  };

  rooms.set(roomId, room);
  console.log(`🏫 Sala criada: ${roomId}`);
  return room;
}

/**
 * Adiciona um peer (participante) à sala.
 */
function addPeer(roomId, socketId, role) {
  const room = rooms.get(roomId);
  if (!room) throw new Error(`Sala não encontrada: ${roomId}`);

  const peer = {
    socketId,
    role,
    sendTransport: null,
    recvTransport: null,
    producers: new Map(),
    consumers: new Map(),
  };

  room.peers.set(socketId, peer);
  console.log(`👤 Peer adicionado — Sala: ${roomId} | Role: ${role} | Socket: ${socketId}`);
  return peer;
}

/**
 * Remove um peer da sala.
 * Fecha todos os seus transports, producers e consumers.
 */
function removePeer(roomId, socketId) {
  const room = rooms.get(roomId);
  if (!room) return;

  const peer = room.peers.get(socketId);
  if (!peer) return;

  // Fechar producers
  peer.producers.forEach((producer) => {
    producer.close();
  });

  // Fechar consumers
  peer.consumers.forEach((consumer) => {
    consumer.close();
  });

  // Fechar transports
  if (peer.sendTransport) peer.sendTransport.close();
  if (peer.recvTransport) peer.recvTransport.close();

  room.peers.delete(socketId);
  console.log(`👤 Peer removido — Sala: ${roomId} | Socket: ${socketId}`);

  // Se a sala ficou vazia, remove-a
  if (room.peers.size === 0) {
    room.router.close();
    rooms.delete(roomId);
    console.log(`🏫 Sala removida (vazia): ${roomId}`);
  }
}

/**
 * Retorna todos os producers activos na sala,
 * excluindo os do próprio peer (não recebe o próprio stream).
 */
function getOtherProducers(roomId, socketId) {
  const room = rooms.get(roomId);
  if (!room) return [];

  const producers = [];
  room.peers.forEach((peer, peerId) => {
    if (peerId !== socketId) {
      peer.producers.forEach((producer) => {
        producers.push({
          producerId: producer.id,
          peerId,
          kind: producer.kind,
        });
      });
    }
  });

  return producers;
}

/**
 * Retorna uma sala pelo ID.
 */
function getRoom(roomId) {
  return rooms.get(roomId) || null;
}

/**
 * Retorna um peer pelo socketId dentro de uma sala.
 */
function getPeer(roomId, socketId) {
  const room = rooms.get(roomId);
  if (!room) return null;
  return room.peers.get(socketId) || null;
}

/**
 * Lista todas as salas activas (para debug/admin).
 */
function listRooms() {
  const list = [];
  rooms.forEach((room) => {
    list.push({
      id: room.id,
      peers: room.peers.size,
      recording: room.recording !== null,
      createdAt: room.createdAt,
    });
  });
  return list;
}

module.exports = {
  getOrCreateRoom,
  addPeer,
  removePeer,
  getOtherProducers,
  getRoom,
  getPeer,
  listRooms,
  createWebRtcTransport,
};
