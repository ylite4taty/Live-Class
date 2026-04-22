# tw_live-module

Módulo de aulas ao vivo — self-hosted WebRTC + MediaSoup + FFmpeg  
Desenvolvido para integração futura na plataforma TENGAW Lab.

---

## Stack

| Componente       | Tecnologia              |
|------------------|-------------------------|
| Sinalização      | Node.js v20 + Socket.io |
| Media Server     | MediaSoup v3 (SFU)      |
| Gravação         | FFmpeg                  |
| Cliente          | HTML + JS puro          |

---

## Instalação (quando tiveres internet)

### 1. Instalar FFmpeg

```bash
# Ubuntu / Debian
sudo apt update && sudo apt install ffmpeg -y

# Arch Linux
sudo pacman -S ffmpeg

# Verificar
ffmpeg -version
```

### 2. Instalar dependências Node.js

```bash
cd tw_live-module/server
npm install
```

> MediaSoup compila código nativo em C++ durante o `npm install`.  
> Precisas de `build-essential` no Linux:  
> `sudo apt install build-essential python3 -y`

---

## Executar

```bash
cd tw_live-module/server
node server.js
```

Ou em modo desenvolvimento (com auto-restart):

```bash
npm run dev
```

---

## Aceder

| Página       | URL                              |
|--------------|----------------------------------|
| Index        | http://localhost:3000            |
| Professor    | http://localhost:3000/teacher.html |
| Estudante    | http://localhost:3000/student.html |
| API Salas    | http://localhost:3000/api/rooms  |
| API Gravações| http://localhost:3000/api/recordings |

---

## Como testar

1. Abre dois browsers (ou duas abas)
2. Num vai a `teacher.html?room=sala-001&name=Prof`
3. No outro vai a `student.html?room=sala-001&name=Aluno`
4. No professor: clica **Iniciar Aula**
5. O estudante clica **Entrar na Aula** — o vídeo do professor aparece
6. Para gravar: clica **Iniciar Gravação** (requer FFmpeg instalado)
7. A gravação fica em `tw_live-module/recordings/`

---

## Estrutura

```
tw_live-module/
├── server/
│   ├── package.json
│   ├── server.js              # Entry point — Express + Socket.io
│   ├── mediasoup/
│   │   ├── worker.js          # MediaSoup Worker e Router
│   │   └── transport.js       # WebRTC Transports
│   ├── recording/
│   │   └── recorder.js        # Gravação via FFmpeg + Plain RTP
│   └── rooms/
│       └── roomManager.js     # Gestão de salas e peers
├── client/
│   ├── index.html             # Página de entrada
│   ├── teacher.html           # Interface do professor
│   ├── student.html           # Interface do estudante
│   └── js/
│       ├── teacher.js         # Lógica WebRTC do professor
│       └── student.js         # Lógica WebRTC do estudante
└── recordings/                # Gravações MP4 (criado automaticamente)
```

---

## Variáveis de ambiente

Cria um `.env` em `server/` para produção:

```env
PORT=3000
ANNOUNCED_IP=SEU_IP_PUBLICO   # IP do servidor para WebRTC
```

Em desenvolvimento com localhost, não precisas de `.env`.

---

## Notas de arquitectura

**SFU (Selective Forwarding Unit):**  
O MediaSoup não mistura streams — reencaminha o stream do professor  
para cada estudante individualmente. Escalável e de baixa latência.

**Gravação:**  
A gravação usa um Plain RTP Transport separado. O MediaSoup alimenta  
o FFmpeg via RTP local (127.0.0.1), o FFmpeg escreve o MP4 no disco.  
Requer FFmpeg com suporte a `libx264` (padrão na maioria das distros).

**Produção:**  
Para deploy, define `ANNOUNCED_IP` com o IP público do servidor  
e abre as portas UDP 40000–49999 no firewall.

```bash
# Abrir portas WebRTC no UFW
sudo ufw allow 40000:49999/udp
sudo ufw allow 3000/tcp
```

---

## Integração futura na Web App

Quando for integrar no TENGAW Lab:

1. O `server.js` será um microserviço separado ou integrado no backend Express principal
2. A autenticação será via JWT (verificar token antes de `joinRoom`)
3. O `roomId` será o ID da aula na base de dados
4. As gravações serão movidas para Cloudflare R2 após `stopRecording`
5. O cliente React substituirá os ficheiros HTML/JS puros

---

*tw_live-module v1.0.0 — TENGAW Lab / Mamboma Business Ltd.*
