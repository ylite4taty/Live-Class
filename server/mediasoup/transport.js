/**
 * mediasoup/transport.js
 * Cria WebRTC Transports — as "pontes" entre o browser e o MediaSoup.
 * Cada participante precisa de:
 *   - 1 SendTransport  (para enviar vídeo/áudio ao servidor)
 *   - 1 RecvTransport  (para receber vídeo/áudio do servidor)
 */

// IPs onde o servidor vai escutar conexões WebRTC
// Em desenvolvimento: 127.0.0.1
// Em produção: substituir pelo IP público do servidor
const ANNOUNCED_IP = process.env.ANNOUNCED_IP || "127.0.0.1";

const webRtcTransportOptions = {
  listenIps: [
    {
      ip: "0.0.0.0",
      announcedIp: ANNOUNCED_IP,
    },
  ],
  enableUdp: true,
  enableTcp: true,
  preferUdp: true,
  initialAvailableOutgoingBitrate: 1000000, // 1 Mbps inicial
  minimumAvailableOutgoingBitrate: 600000,
  maxSctpMessageSize: 262144,
};

/**
 * Cria um WebRTC Transport no Router da sala.
 * Retorna o transport e os seus parâmetros para enviar ao browser.
 */
async function createWebRtcTransport(router) {
  const transport = await router.createWebRtcTransport(webRtcTransportOptions);

  // Monitorizar estado da ligação
  transport.on("dtlsstatechange", (dtlsState) => {
    if (dtlsState === "closed") {
      console.log("🔌 Transport fechado:", transport.id);
      transport.close();
    }
  });

  transport.on("close", () => {
    console.log("🔌 Transport destruído:", transport.id);
  });

  // Parâmetros que o browser precisa para se conectar
  return {
    transport,
    params: {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters,
    },
  };
}

module.exports = { createWebRtcTransport };
