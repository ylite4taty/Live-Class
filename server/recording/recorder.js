/**
 * recording/recorder.js
 * Grava a live em MP4 usando FFmpeg via Plain RTP Transport do MediaSoup.
 *
 * Fluxo:
 *   MediaSoup Router → Plain RTP Transport → FFmpeg → ficheiro .mp4 no disco
 *
 * REQUISITO: FFmpeg instalado no servidor.
 *   Ubuntu/Debian: sudo apt install ffmpeg
 *   Arch:          sudo pacman -S ffmpeg
 */

const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

// Pasta onde as gravações ficam guardadas
const RECORDINGS_DIR = path.join(__dirname, "../../recordings");

// Garantir que a pasta existe
if (!fs.existsSync(RECORDINGS_DIR)) {
  fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
}

// Portas RTP locais para FFmpeg (uma por tipo de media)
const RTP_AUDIO_PORT = 5004;
const RTP_VIDEO_PORT = 5006;

/**
 * Inicia a gravação de uma sala.
 * Cria um Plain RTP Transport no Router e liga o FFmpeg.
 *
 * @param {Object} router - MediaSoup Router da sala
 * @param {Object} audioProducer - Producer de áudio do professor
 * @param {Object} videoProducer - Producer de vídeo do professor
 * @param {string} roomId - ID da sala (usado no nome do ficheiro)
 * @returns {Object} - { process, audioTransport, videoTransport, outputPath }
 */
async function startRecording(router, audioProducer, videoProducer, roomId) {
  console.log(`🎬 Iniciando gravação — Sala: ${roomId}`);

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputPath = path.join(RECORDINGS_DIR, `live_${roomId}_${timestamp}.mp4`);

  // ── Criar Plain RTP Transports (MediaSoup → FFmpeg) ──────────────────
  const audioTransport = await router.createPlainTransport({
    listenIp: { ip: "127.0.0.1" },
    rtcpMux: false,
    comedia: false,
  });

  const videoTransport = await router.createPlainTransport({
    listenIp: { ip: "127.0.0.1" },
    rtcpMux: false,
    comedia: false,
  });

  // Conectar transports às portas locais do FFmpeg
  await audioTransport.connect({
    ip: "127.0.0.1",
    port: RTP_AUDIO_PORT,
    rtcpPort: RTP_AUDIO_PORT + 1,
  });

  await videoTransport.connect({
    ip: "127.0.0.1",
    port: RTP_VIDEO_PORT,
    rtcpPort: RTP_VIDEO_PORT + 1,
  });

  // ── Criar Consumers para alimentar o FFmpeg ───────────────────────────
  const audioConsumer = await audioTransport.consume({
    producerId: audioProducer.id,
    rtpCapabilities: router.rtpCapabilities,
    paused: false,
  });

  const videoConsumer = await videoTransport.consume({
    producerId: videoProducer.id,
    rtpCapabilities: router.rtpCapabilities,
    paused: false,
  });

  // ── Gerar SDP para o FFmpeg ───────────────────────────────────────────
  const audioSdp = buildSdp(
    audioConsumer.rtpParameters,
    RTP_AUDIO_PORT,
    "audio"
  );
  const videoSdp = buildSdp(
    videoConsumer.rtpParameters,
    RTP_VIDEO_PORT,
    "video"
  );

  // ── Iniciar FFmpeg ────────────────────────────────────────────────────
  const ffmpegProcess = spawnFFmpeg(audioSdp, videoSdp, outputPath);

  console.log(`✅ Gravação iniciada — Ficheiro: ${outputPath}`);

  return {
    process: ffmpegProcess,
    audioTransport,
    videoTransport,
    audioConsumer,
    videoConsumer,
    outputPath,
  };
}

/**
 * Para a gravação e fecha os transports RTP.
 */
async function stopRecording(recording) {
  if (!recording) return;

  console.log("⏹️  A parar gravação...");

  // Fechar processo FFmpeg graciosamente
  if (recording.process && !recording.process.killed) {
    recording.process.stdin.write("q"); // FFmpeg para ao receber 'q'
    recording.process.kill("SIGTERM");
  }

  // Fechar consumers e transports
  if (recording.audioConsumer) recording.audioConsumer.close();
  if (recording.videoConsumer) recording.videoConsumer.close();
  if (recording.audioTransport) recording.audioTransport.close();
  if (recording.videoTransport) recording.videoTransport.close();

  console.log(`✅ Gravação guardada: ${recording.outputPath}`);
  return recording.outputPath;
}

/**
 * Inicia o processo FFmpeg que recebe RTP e grava em MP4.
 */
function spawnFFmpeg(audioSdp, videoSdp, outputPath) {
  // Escrever ficheiros SDP temporários
  const audioSdpPath = path.join(RECORDINGS_DIR, "audio_temp.sdp");
  const videoSdpPath = path.join(RECORDINGS_DIR, "video_temp.sdp");
  fs.writeFileSync(audioSdpPath, audioSdp);
  fs.writeFileSync(videoSdpPath, videoSdp);

  const args = [
    "-loglevel", "warning",
    // Input de áudio via RTP
    "-protocol_whitelist", "file,crypto,data,rtp,udp",
    "-i", audioSdpPath,
    // Input de vídeo via RTP
    "-protocol_whitelist", "file,crypto,data,rtp,udp",
    "-i", videoSdpPath,
    // Codecs de saída
    "-c:a", "aac",          // áudio: converter Opus → AAC
    "-c:v", "libx264",      // vídeo: converter VP8 → H264
    "-preset", "ultrafast", // velocidade de encoding (sacrifica qualidade por performance)
    "-crf", "23",           // qualidade (0=melhor, 51=pior, 23=padrão)
    // Mapeamento de streams
    "-map", "0:a:0",
    "-map", "1:v:0",
    // Output
    "-f", "mp4",
    "-movflags", "+faststart", // permite streaming do MP4 antes de terminar
    outputPath,
  ];

  const ffmpeg = spawn("ffmpeg", args, { stdio: ["pipe", "pipe", "pipe"] });

  ffmpeg.stdout.on("data", (data) => {
    process.stdout.write(`[FFmpeg] ${data}`);
  });

  ffmpeg.stderr.on("data", (data) => {
    process.stderr.write(`[FFmpeg] ${data}`);
  });

  ffmpeg.on("close", (code) => {
    console.log(`🎬 FFmpeg terminou — código: ${code}`);
    // Limpar ficheiros SDP temporários
    try {
      fs.unlinkSync(audioSdpPath);
      fs.unlinkSync(videoSdpPath);
    } catch (_) {}
  });

  ffmpeg.on("error", (err) => {
    if (err.code === "ENOENT") {
      console.error("❌ FFmpeg não encontrado. Instala com: sudo apt install ffmpeg");
    } else {
      console.error("❌ Erro FFmpeg:", err);
    }
  });

  return ffmpeg;
}

/**
 * Constrói um SDP mínimo para o FFmpeg conseguir receber o RTP.
 */
function buildSdp(rtpParameters, port, kind) {
  const { codecs, encodings } = rtpParameters;
  const codec = codecs[0];
  const payloadType = codec.payloadType;
  const encoding = encodings[0];
  const ssrc = encoding?.ssrc || Math.floor(Math.random() * 0xffffffff);

  const mediaType = kind === "audio" ? "audio" : "video";
  const codecName = codec.mimeType.split("/")[1].toUpperCase();

  return [
    "v=0",
    "o=- 0 0 IN IP4 127.0.0.1",
    "s=MediaSoup Recording",
    "c=IN IP4 127.0.0.1",
    "t=0 0",
    `m=${mediaType} ${port} RTP/AVP ${payloadType}`,
    `a=rtpmap:${payloadType} ${codecName}/${codec.clockRate}${kind === "audio" ? `/${codec.channels || 2}` : ""}`,
    `a=ssrc:${ssrc} cname:mediasoup`,
    "a=recvonly",
    "",
  ].join("\r\n");
}

/**
 * Lista todas as gravações guardadas no disco.
 */
function listRecordings() {
  if (!fs.existsSync(RECORDINGS_DIR)) return [];
  return fs
    .readdirSync(RECORDINGS_DIR)
    .filter((f) => f.endsWith(".mp4"))
    .map((f) => ({
      filename: f,
      path: path.join(RECORDINGS_DIR, f),
      size: fs.statSync(path.join(RECORDINGS_DIR, f)).size,
      createdAt: fs.statSync(path.join(RECORDINGS_DIR, f)).birthtime,
    }));
}

module.exports = { startRecording, stopRecording, listRecordings };
