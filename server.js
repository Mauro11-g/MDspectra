const express = require('express');
const http = require('http');
const https = require('https');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static('public'));

// Utilidades de detección y metadatos de video
function extractYouTubeId(url) {
  if (!url) return null;
  const clean = url.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(clean)) return clean;
  const match = clean.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+?&v=|shorts\/|live\/))([\w-]{11})/);
  if (match && match[1]) return match[1];
  try {
    const parsed = new URL(clean.startsWith('http') ? clean : 'https://' + clean);
    const v = parsed.searchParams.get('v');
    if (v && v.length === 11) return v;
    const parts = parsed.pathname.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      if (['embed', 'shorts', 'v', 'live'].includes(parts[i]) && parts[i + 1]) {
        const id = parts[i + 1].substring(0, 11);
        if (id.length === 11) return id;
      }
    }
    if (parsed.hostname === 'youtu.be' && parts[0]) {
      const id = parts[0].substring(0, 11);
      if (id.length === 11) return id;
    }
  } catch (e) {}
  return null;
}

function extractDriveId(url) {
  if (!url) return null;
  const clean = url.trim();
  const match1 = clean.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (match1 && match1[1]) return match1[1];
  const match2 = clean.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (match2 && match2[1]) return match2[1];
  return null;
}

function detectSourceType(url) {
  if (!url) return 'html5';
  const clean = url.trim();
  if (clean.includes('youtube.com') || clean.includes('youtu.be') || extractYouTubeId(clean)) return 'youtube';
  if (clean.includes('vimeo.com') && !clean.includes('vimeos.net')) return 'vimeo';
  if (clean.includes('drive.google.com') || extractDriveId(clean)) return 'drive';
  if (clean.includes('embed') || clean.includes('vimeos.net')) return 'embed';
  if (clean.match(/\.(mp3|wav|ogg)$/i)) return 'audio';
  return 'html5';
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function getCleanFilenameTitle(rawUrl, sourceType) {
  try {
    const clean = rawUrl.trim();
    if (/^https?:\/\//i.test(clean)) {
      const parsed = new URL(clean);
      const lastSeg = parsed.pathname.split('/').filter(Boolean).pop();
      if (lastSeg) {
        return decodeURIComponent(lastSeg);
      }
    } else {
      const lastSeg = clean.split(/[\\/]/).pop().split('?')[0];
      if (lastSeg) {
        return decodeURIComponent(lastSeg);
      }
    }
  } catch (e) {}
  return sourceType === 'embed' ? 'Reproductor Web Embebido' : rawUrl;
}

function fetchUrlText(targetUrl, timeoutMs = 4500, maxBytes = 262144, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      return reject(new Error('Demasiadas redirecciones'));
    }

    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return reject(err);
    }

    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(
      targetUrl,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/html;q=0.9, */*;q=0.8'
        },
        timeout: timeoutMs
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          let nextUrl = res.headers.location;
          if (nextUrl.startsWith('/')) {
            nextUrl = `${parsed.protocol}//${parsed.host}${nextUrl}`;
          }
          return fetchUrlText(nextUrl, timeoutMs, maxBytes, redirectCount + 1).then(resolve).catch(reject);
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }

        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= maxBytes) {
            chunks.push(chunk);
          } else {
            const remaining = maxBytes - (total - chunk.length);
            if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
            res.destroy();
          }
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Timeout al consultar metadatos'));
    });
    req.on('error', reject);
  });
}

// Endpoint de metadatos (título y portada) para YouTube, Vimeo, Google Drive y enlaces directos
app.get('/api/metadata', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!rawUrl) {
    return res.status(400).json({ error: 'Parámetro url requerido.' });
  }

  const sourceType = detectSourceType(rawUrl);

  try {
    if (sourceType === 'youtube') {
      const videoId = extractYouTubeId(rawUrl);
      const thumbnail = videoId ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : null;
      let title = 'Video de YouTube';

      if (videoId) {
        try {
          const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`;
          const body = await fetchUrlText(oembedUrl, 4500);
          const data = JSON.parse(body);
          if (data && typeof data.title === 'string' && data.title.trim()) {
            title = data.title.trim();
          }
        } catch (err) {
          console.warn('[Metadata YouTube fallback]', err.message);
        }
      }

      return res.json({ title, thumbnail, sourceType });
    }

    if (sourceType === 'vimeo') {
      let title = 'Video de Vimeo';
      let thumbnail = null;

      try {
        const oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(rawUrl)}`;
        const body = await fetchUrlText(oembedUrl, 4500);
        const data = JSON.parse(body);
        if (data) {
          if (typeof data.title === 'string' && data.title.trim()) {
            title = data.title.trim();
          }
          if (typeof data.thumbnail_url === 'string' && data.thumbnail_url.trim()) {
            thumbnail = data.thumbnail_url.trim();
          }
        }
      } catch (err) {
        console.warn('[Metadata Vimeo fallback]', err.message);
      }

      return res.json({ title, thumbnail, sourceType });
    }

    if (sourceType === 'drive') {
      const driveId = extractDriveId(rawUrl);
      const thumbnail = driveId ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w480` : null;
      let title = 'Video de Google Drive';

      if (driveId) {
        try {
          const viewUrl = `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view`;
          const html = await fetchUrlText(viewUrl, 4500, 131072);
          const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          if (match && match[1]) {
            const cleaned = decodeHtmlEntities(match[1])
              .replace(/\s*-\s*Google Drive\s*$/i, '')
              .trim();
            if (cleaned && !/^(Google Drive|Sign in|Iniciar sesi[oó]n|Meet Google Drive|Error)/i.test(cleaned)) {
              title = cleaned;
            }
          }
        } catch (err) {
          console.warn('[Metadata Drive fallback]', err.message);
        }
      }

      return res.json({ title, thumbnail, sourceType });
    }

    // Enlaces directos, audio, embed o archivos locales
    const title = getCleanFilenameTitle(rawUrl, sourceType);
    return res.json({ title, thumbnail: null, sourceType });
  } catch (err) {
    console.error('[Metadata Error]', err);
    return res.json({
      title: getCleanFilenameTitle(rawUrl, sourceType),
      thumbnail: null,
      sourceType
    });
  }
});

// Ruta de streaming con soporte Range y seguimiento de redirecciones para Google Drive
app.get('/api/drive-stream/:fileId', (req, res) => {
  const { fileId } = req.params;
  if (!fileId || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
    return res.status(400).send('ID de archivo no válido.');
  }

  const initialUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;

  function fetchStream(targetUrl, redirectCount = 0) {
    if (redirectCount > 5) {
      return res.status(502).send('Demasiadas redirecciones en Google Drive.');
    }

    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': '*/*'
    };

    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const request = https.get(targetUrl, { headers }, (response) => {
      // Manejar redirecciones (301, 302, 303, 307, 308)
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        let redirectUrl = response.headers.location;
        if (redirectUrl.startsWith('/')) {
          const parsed = new URL(targetUrl);
          redirectUrl = `${parsed.protocol}//${parsed.host}${redirectUrl}`;
        }
        return fetchStream(redirectUrl, redirectCount + 1);
      }

      const contentType = response.headers['content-type'] || '';
      // Si Drive devuelve error HTTP o página HTML de advertencia/antivirus en vez de video
      if (response.statusCode >= 400 || (contentType.includes('text/html') && !req.headers.range)) {
        return res.status(response.statusCode >= 400 ? response.statusCode : 502).send('Stream no disponible.');
      }

      res.status(response.statusCode);

      const forwardHeaders = ['content-range', 'content-length', 'content-type', 'accept-ranges'];
      forwardHeaders.forEach(h => {
        if (response.headers[h]) {
          res.setHeader(h, response.headers[h]);
        }
      });
      if (!response.headers['content-type']) {
        res.setHeader('Content-Type', 'video/mp4');
      }

      response.pipe(res);
    });

    request.on('error', (err) => {
      console.error('[Drive Stream Error]', err);
      if (!res.headersSent) {
        res.status(500).send('Error al transmitir video de Google Drive.');
      }
    });

    req.on('close', () => {
      request.destroy();
    });
  }

  fetchStream(initialUrl);
});

// Almacenamiento de salas en memoria
const rooms = {};

// Función auxiliar para emitir la lista de salas públicas
function broadcastRoomsList() {
  const roomList = Object.keys(rooms).map(id => {
    const r = rooms[id];
    return {
      id: r.id,
      name: r.name,
      usersCount: r.usersCount || 0,
      videoSource: r.videoSource,
      videoTitle: r.videoTitle || 'Sin contenido activo',
      videoThumbnail: r.videoThumbnail || null,
      sourceType: r.sourceType,
      isPlaying: r.isPlaying
    };
  });
  io.emit('rooms-list-updated', roomList);
}

io.on('connection', (socket) => {
  // 1. Solicitud inicial de la lista de salas para el Lobby
  socket.on('get-rooms', () => {
    broadcastRoomsList();
  });

  // 2. Unirse a una sala específica
  socket.on('join-room', ({ roomId, username, roomName }) => {
    socket.join(roomId);
    socket.data = { roomId, username };

    if (!rooms[roomId]) {
      rooms[roomId] = {
        id: roomId,
        name: roomName || `Sala ${roomId}`,
        videoSource: null,
        videoTitle: null,
        videoThumbnail: null,
        sourceType: 'none',
        currentTime: 0,
        isPlaying: false,
        lastUpdated: Date.now(),
        queue: [],
        usersCount: 0,
        users: {},
        hostId: socket.id
      };
    } else if (!rooms[roomId].hostId || (rooms[roomId].users && !rooms[roomId].users[rooms[roomId].hostId])) {
      rooms[roomId].hostId = socket.id;
    }

    // Registrar usuario en la lista de miembros sin duplicar conteo ni aviso si ya está en la sala con el mismo socket
    if (!rooms[roomId].users) rooms[roomId].users = {};
    const alreadyInRoom = Boolean(rooms[roomId].users[socket.id]);
    rooms[roomId].users[socket.id] = { socketId: socket.id, username, isHost: socket.id === rooms[roomId].hostId };
    rooms[roomId].usersCount = Object.keys(rooms[roomId].users).length;
    const room = rooms[roomId];

    // Calcular desfase de tiempo si hay video en reproducción
    let currentCalculatedTime = room.currentTime;
    if (room.isPlaying) {
      const elapsed = (Date.now() - room.lastUpdated) / 1000;
      currentCalculatedTime += elapsed;
    }

    // Enviar estado de la sala al usuario que entra o solicita resincronización
    socket.emit('sync-state', {
      roomId: room.id,
      roomName: room.name,
      videoSource: room.videoSource,
      videoTitle: room.videoTitle || null,
      videoThumbnail: room.videoThumbnail || null,
      sourceType: room.sourceType,
      currentTime: currentCalculatedTime,
      isPlaying: room.isPlaying,
      queue: room.queue,
      hostId: room.hostId,
      isHost: socket.id === room.hostId
    });

    if (!alreadyInRoom) {
      io.to(roomId).emit('chat-message', {
        user: 'Sistema',
        text: `${username} ingresó a la sala.`
      });
    }

    // Emitir lista de usuarios actualizada a toda la sala
    const userList = Object.values(rooms[roomId].users || {}).map(u => ({
      ...u,
      isHost: u.socketId === rooms[roomId].hostId
    }));
    io.to(roomId).emit('room-users-update', userList);
    io.to(roomId).emit('users-updated', userList);

    broadcastRoomsList();
  });

  // 3. Cambiar fuente de video activa (Solo Host)
  socket.on('change-source', ({ source, sourceType, title, thumbnail }) => {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId]) return;

    // Solo el anfitrión puede cambiar el video activo
    if (socket.id !== rooms[roomId].hostId) {
      socket.emit('action-denied', { message: 'Solo el anfitrión puede cambiar el video activo.' });
      return;
    }

    rooms[roomId].videoSource = source;
    rooms[roomId].videoTitle = title || source;
    rooms[roomId].videoThumbnail = thumbnail || null;
    rooms[roomId].sourceType = sourceType;
    rooms[roomId].currentTime = 0;
    rooms[roomId].isPlaying = true;
    rooms[roomId].lastUpdated = Date.now();

    io.to(roomId).emit('source-changed', {
      source,
      sourceType,
      title: rooms[roomId].videoTitle,
      thumbnail: rooms[roomId].videoThumbnail
    });
    broadcastRoomsList();
  });

  // 4. Cola de reproducción (Cualquier usuario puede agregar videos)
  socket.on('add-to-queue', ({ source, sourceType, title, thumbnail }) => {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId]) return;
    if (!source) return;

    const item = {
      id: Math.random().toString(36).substring(2, 9),
      source,
      sourceType,
      title: title || source,
      thumbnail: thumbnail || null
    };
    rooms[roomId].queue.push(item);

    io.to(roomId).emit('queue-updated', rooms[roomId].queue);
    io.to(roomId).emit('chat-message', {
      user: 'Sistema',
      text: `${socket.data?.username || 'Un usuario'} agregó a la cola: "${item.title}"`
    });
  });

  socket.on('play-next-in-queue', () => {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId] || !rooms[roomId].queue || rooms[roomId].queue.length === 0) return;

    // Solo el anfitrión puede saltar al siguiente video
    if (socket.id !== rooms[roomId].hostId) {
      socket.emit('action-denied', { message: 'Solo el anfitrión puede cambiar al siguiente video.' });
      return;
    }

    const nextVideo = rooms[roomId].queue.shift();
    rooms[roomId].videoSource = nextVideo.source;
    rooms[roomId].videoTitle = nextVideo.title || nextVideo.source;
    rooms[roomId].videoThumbnail = nextVideo.thumbnail || null;
    rooms[roomId].sourceType = nextVideo.sourceType;
    rooms[roomId].currentTime = 0;
    rooms[roomId].isPlaying = true;
    rooms[roomId].lastUpdated = Date.now();

    io.to(roomId).emit('source-changed', {
      source: nextVideo.source,
      sourceType: nextVideo.sourceType,
      title: rooms[roomId].videoTitle,
      thumbnail: rooms[roomId].videoThumbnail
    });
    io.to(roomId).emit('queue-updated', rooms[roomId].queue);
    broadcastRoomsList();
  });

  // 5. Controles de Reproducción (Play / Pause / Seek) (Solo Host)
  socket.on('playback-action', (action) => {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId]) return;

    // Solo el anfitrión puede controlar la reproducción (play, pause, seek)
    if (socket.id !== rooms[roomId].hostId) {
      socket.emit('action-denied', { message: 'Solo el anfitrión puede controlar la reproducción.' });
      return;
    }

    if (!action || !['play', 'pause', 'seek'].includes(action.type)) return;

    if (action.type === 'play') {
      rooms[roomId].isPlaying = true;
    } else if (action.type === 'pause') {
      rooms[roomId].isPlaying = false;
    }

    if (typeof action.time === 'number' && !isNaN(action.time)) {
      rooms[roomId].currentTime = action.time;
    }
    rooms[roomId].lastUpdated = Date.now();

    socket.to(roomId).emit('apply-action', action);
    broadcastRoomsList();
  });

  // 6. Latido de sincronización periódica (Heartbeat del Anfitrión)
  function handleHeartbeat(socket, data) {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId]) return;
    if (socket.id !== rooms[roomId].hostId) return;

    const time = (typeof data?.currentTime === 'number' && !isNaN(data.currentTime))
      ? data.currentTime
      : (typeof data?.time === 'number' && !isNaN(data.time) ? data.time : null);

    if (time !== null) {
      rooms[roomId].currentTime = time;
      if (typeof data?.isPlaying === 'boolean') {
        rooms[roomId].isPlaying = data.isPlaying;
      }
      rooms[roomId].lastUpdated = Date.now();
      const payload = {
        time,
        currentTime: time,
        isPlaying: rooms[roomId].isPlaying
      };
      socket.to(roomId).emit('playback-sync', payload);
      socket.to(roomId).emit('sync-heartbeat', payload);
    }
  }

  socket.on('playback-heartbeat', (data) => handleHeartbeat(socket, data));
  socket.on('sync-heartbeat', (data) => handleHeartbeat(socket, data));

  // 7. Voz activa (speaking indicator)
  socket.on('user-speaking', (speaking) => {
    const { roomId, username } = socket.data || {};
    if (!roomId) return;
    socket.to(roomId).emit('user-speaking-update', { socketId: socket.id, username, speaking });
  });

  // 8. Chat
  socket.on('send-message', (text) => {
    const { roomId, username } = socket.data;
    if (!roomId) return;
    io.to(roomId).emit('chat-message', { user: username, text });
  });

  // 9. Desconexión de usuarios
  socket.on('disconnect', () => {
    const { roomId, username } = socket.data || {};
    if (roomId && rooms[roomId]) {
      // Eliminar usuario de la lista de miembros
      if (rooms[roomId].users) {
        delete rooms[roomId].users[socket.id];
      }
      rooms[roomId].usersCount = Object.keys(rooms[roomId].users || {}).length;

      // Si el anfitrión se desconecta, transferir liderazgo al siguiente usuario
      if (rooms[roomId].hostId === socket.id) {
        const remainingUsers = Object.keys(rooms[roomId].users || {});
        if (remainingUsers.length > 0) {
          rooms[roomId].hostId = remainingUsers[0];
          if (rooms[roomId].users[rooms[roomId].hostId]) {
            rooms[roomId].users[rooms[roomId].hostId].isHost = true;
          }
          io.to(roomId).emit('host-changed', { hostId: rooms[roomId].hostId });
          io.to(roomId).emit('chat-message', {
            user: 'Sistema',
            text: `${rooms[roomId].users[rooms[roomId].hostId]?.username || 'Un usuario'} es ahora el anfitrión de la sala.`
          });
        } else {
          rooms[roomId].hostId = null;
        }
      }

      const userList = Object.values(rooms[roomId].users || {}).map(u => ({
        ...u,
        isHost: u.socketId === rooms[roomId].hostId
      }));
      io.to(roomId).emit('room-users-update', userList);
      io.to(roomId).emit('users-updated', userList);

      io.to(roomId).emit('chat-message', {
        user: 'Sistema',
        text: `${username || 'Un usuario'} salió de la sala.`
      });

      // Si la sala queda vacía tras un tiempo, se puede limpiar o conservar
      if (rooms[roomId].usersCount === 0) {
        setTimeout(() => {
          if (rooms[roomId] && rooms[roomId].usersCount === 0) {
            delete rooms[roomId];
            broadcastRoomsList();
          }
        }, 60000); // 1 minuto de tolerancia
      }

      broadcastRoomsList();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Servidor MDSpectra activo en http://localhost:${PORT}`);
});