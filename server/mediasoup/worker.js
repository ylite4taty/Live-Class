/**
 * mediasoup/worker.js
 * Inicializa o MediaSoup Worker — o processo que trata o media em baixo nível.
 * Um Worker por CPU core é o recomendado. Para testes, um chega.
 */

const mediasoup = require("mediasoup");

// Configuração de codecs suportados pelo Router
const mediaCodecs = [
  {
    kind: "audio",
    mimeType: "audio/opus",
    clockRate: 48000,
    channels: 2,
  },
  {
    kind: "video",
    mimeType: "video/VP8",
    clockRate: 90000,
    parameters: {
      "x-google-start-bitrate": 1000,
    },
  },
  {
    kind: "video",
    mimeType: "video/VP9",
    clockRate: 90000,
    parameters: {
      "profile-id": 2,
      "x-google-start-bitrate": 1000,
    },
  },
  {
    kind: "video",
    mimeType: "video/h264",
    clockRate: 90000,
    parameters: {
      "packetization-mode": 1,
      "profile-level-id": "4d0032",
      "level-asymmetry-allowed": 1,
      "x-google-start-bitrate": 1000,
    },
  },
];

let worker = null;

/**
 * Cria e retorna o Worker do MediaSoup.
 * Singleton — só cria uma vez.
 */
async function createWorker() {
  if (worker) return worker;

  worker = await mediasoup.createWorker({
    logLevel: "warn",
    logTags: ["info", "ice", "dtls", "rtp", "srtp", "rtcp"],
    rtcMinPort: 40000, // range de portas UDP para WebRTC
    rtcMaxPort: 49999,
  });

  worker.on("died", (error) => {
    console.error("❌ MediaSoup Worker morreu:", error);
    // Em produção: reiniciar o worker automaticamente
    setTimeout(() => process.exit(1), 2000);
  });

  console.log("✅ MediaSoup Worker iniciado — PID:", worker.pid);
  return worker;
}

/**
 * Cria um Router para uma sala.
 * O Router define os codecs suportados na sala.
 */
async function createRouter() {
  const w = await createWorker();
  const router = await w.createRouter({ mediaCodecs });
  console.log("✅ Router criado — ID:", router.id);
  return router;
}

module.exports = { createWorker, createRouter, mediaCodecs };
