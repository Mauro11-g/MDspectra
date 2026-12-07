const express = require('express');
const http = require('http');
const https = require('https');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 60000,
  pingInterval: 25000
});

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
  const match3 = clean.match(/\/drive\/v3\/files\/([a-zA-Z0-9_-]+)/);
  if (match3 && match3[1]) return match3[1];
  return null;
}

function detectSourceType(url) {
  if (!url) return 'html5';
  const clean = url.trim();
  if (clean.includes('youtube.com') || clean.includes('youtu.be') || extractYouTubeId(clean)) return 'youtube';
  if (clean.includes('vimeo.com') && !clean.includes('vimeos.net')) return 'vimeo';
  if (clean.includes('drive.google.com') || clean.includes('googleapis.com/drive/') || extractDriveId(clean)) return 'drive';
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

function fetchUrlText(targetUrl, timeoutMs = 4500, maxBytes = 262144, redirectCount = 0, extraHeaders = {}) {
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
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/html;q=0.9, */*;q=0.8',
          'Accept-Encoding': 'identity',
          ...extraHeaders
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
          return fetchUrlText(nextUrl, timeoutMs, maxBytes, redirectCount + 1, extraHeaders).then(resolve).catch(reject);
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }

        const chunks = [];
        let total = 0;
        let resolved = false;
        const finish = () => {
          if (resolved) return;
          resolved = true;
          resolve(Buffer.concat(chunks).toString('utf8'));
        };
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
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', (err) => {
          if (!resolved) reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Timeout al consultar metadatos'));
    });
    req.on('error', reject);
  });
}

// Utilidades de extracción para búsqueda integrada de YouTube (sin API key ni login)
function extractJsonObjectFromMarker(html, markers) {
  if (!html) return null;
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;
    const startBrace = html.indexOf('{', idx + marker.length);
    if (startBrace === -1) continue;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startBrace; i < html.length; i++) {
      const ch = html[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const rawJson = html.slice(startBrace, i + 1);
          try {
            return JSON.parse(rawJson);
          } catch (err) {
            console.warn('[YouTube Search JSON Parse]', err.message);
            return null;
          }
        }
      }
    }
  }
  return null;
}

function getYouTubeText(field) {
  if (!field) return '';
  if (typeof field === 'string') return field.trim();
  if (typeof field.simpleText === 'string') return field.simpleText.trim();
  if (Array.isArray(field.runs)) {
    return field.runs.map(r => (r && typeof r.text === 'string' ? r.text : '')).join('').trim();
  }
  return '';
}

function collectYouTubeVideoRenderers(node, results, seenIds, limit = 8) {
  if (!node || typeof node !== 'object' || results.length >= limit) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      if (results.length >= limit) break;
      collectYouTubeVideoRenderers(item, results, seenIds, limit);
    }
    return;
  }

  if (node.videoRenderer && typeof node.videoRenderer === 'object') {
    const vr = node.videoRenderer;
    const videoId = typeof vr.videoId === 'string' ? vr.videoId.trim() : '';
    if (videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) && !seenIds.has(videoId)) {
      seenIds.add(videoId);
      const title = getYouTubeText(vr.title) || 'Video de YouTube';
      const channel = getYouTubeText(vr.ownerText)
        || getYouTubeText(vr.longBylineText)
        || getYouTubeText(vr.shortBylineText)
        || 'YouTube';

      let duration = getYouTubeText(vr.lengthText);
      if (!duration && Array.isArray(vr.thumbnailOverlays)) {
        for (const ov of vr.thumbnailOverlays) {
          const text = getYouTubeText(ov?.thumbnailOverlayTimeStatusRenderer?.text);
          if (text) {
            duration = text;
            break;
          }
        }
      }
      if (!duration && Array.isArray(vr.badges)) {
        const isLive = vr.badges.some(b => {
          const label = b?.metadataBadgeRenderer?.label || '';
          const style = b?.metadataBadgeRenderer?.style || '';
          return /live|vivo|directo/i.test(label) || style === 'BADGE_STYLE_TYPE_LIVE_NOW';
        });
        if (isLive) duration = 'EN VIVO';
      }

      let thumbnail = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
      const thumbs = vr.thumbnail?.thumbnails;
      if (Array.isArray(thumbs) && thumbs.length > 0) {
        const preferred = thumbs.find(t => t && typeof t.url === 'string' && t.url.startsWith('https://') && t.width >= 300)
          || thumbs.find(t => t && typeof t.url === 'string' && t.url.startsWith('https://'));
        if (preferred) {
          thumbnail = preferred.url;
        }
      }

      results.push({
        videoId,
        title,
        thumbnail,
        channel,
        duration: duration || ''
      });
    }
    return;
  }

  for (const key of Object.keys(node)) {
    if (results.length >= limit) break;
    const value = node[key];
    if (value && typeof value === 'object') {
      collectYouTubeVideoRenderers(value, results, seenIds, limit);
    }
  }
}

async function fetchYouTubeOembedInfo(videoId) {
  const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`;
  const body = await fetchUrlText(oembedUrl, 4500);
  const data = JSON.parse(body);
  return {
    title: (data && typeof data.title === 'string' && data.title.trim()) ? data.title.trim() : 'Video de YouTube',
    channel: (data && typeof data.author_name === 'string' && data.author_name.trim()) ? data.author_name.trim() : 'YouTube',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`
  };
}

// Configuración pública del cliente (Google Identity Services y Google Picker)
app.get('/api/config', (req, res) => {
  res.json({
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googlePickerApiKey: process.env.GOOGLE_PICKER_API_KEY || ''
  });
});

// Buscador integrado de YouTube sin necesidad de iniciar sesión ni API Key
app.get('/api/youtube-search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q) {
    return res.json([]);
  }

  const isExplicitYouTubeUrl = /(?:youtube(?:-nocookie)?\.com|youtu\.be)/i.test(q);
  const isPotentialBareId = /^[a-zA-Z0-9_-]{11}$/.test(q);
  const candidateId = (isExplicitYouTubeUrl || isPotentialBareId) ? extractYouTubeId(q) : null;

  // Si es una URL o ID de YouTube, resolver metadatos del único video (usando la misma lógica de /api/metadata)
  if (candidateId) {
    try {
      const info = await fetchYouTubeOembedInfo(candidateId);
      return res.json([{
        videoId: candidateId,
        title: info.title,
        thumbnail: info.thumbnail,
        channel: info.channel,
        duration: ''
      }]);
    } catch (err) {
      if (isExplicitYouTubeUrl) {
        return res.json([{
          videoId: candidateId,
          title: 'Video de YouTube',
          thumbnail: `https://i.ytimg.com/vi/${candidateId}/mqdefault.jpg`,
          channel: 'YouTube',
          duration: ''
        }]);
      }
      // Si era una palabra de 11 caracteres (ej. "documentary") y oEmbed falló, continuar con búsqueda normal
    }
  }

  try {
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
    const html = await fetchUrlText(searchUrl, 10000, 4 * 1024 * 1024, 0, {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
      'Cookie': 'CONSENT=YES+cb.20210328-17-p0.en+FX+667'
    });

    const ytInitialData = extractJsonObjectFromMarker(html, [
      'var ytInitialData =',
      'window["ytInitialData"] =',
      'ytInitialData ='
    ]);

    if (!ytInitialData) {
      return res.json([]);
    }

    const results = [];
    const seenIds = new Set();
    const primarySections = ytInitialData?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (primarySections) {
      collectYouTubeVideoRenderers(primarySections, results, seenIds, 8);
    }
    if (results.length === 0) {
      collectYouTubeVideoRenderers(ytInitialData, results, seenIds, 8);
    }

    return res.json(results.slice(0, 8));
  } catch (err) {
    console.error('[YouTube Search Error]', err.message);
    return res.status(502).json({ error: 'No se pudo buscar en YouTube en este momento.', results: [] });
  }
});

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

// Utilidades para conservar cookies y resolver confirmación HTML de Google Drive
function mergeCookies(cookieMap, setCookieHeader) {
  if (!setCookieHeader) return;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    const pair = String(raw).split(';')[0].trim();
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      cookieMap.set(name, value);
    }
  }
}

function serializeCookies(cookieMap) {
  return Array.from(cookieMap.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function parseDriveConfirmUrl(html, fileId, baseUrl, cookieMap) {
  if (!html) return null;

  // 1. Buscar formulario de confirmación de descarga y extraer todos los <input type="hidden" name="..." value="...">
  const formMatch = html.match(/<form\b[^>]*id=["']download-form["'][^>]*>([\s\S]*?)<\/form>/i)
    || html.match(/<form\b[^>]*action=["']([^"']*(?:download|\/uc)[^"']*)["'][^>]*>([\s\S]*?)<\/form>/i);

  if (formMatch) {
    const fullForm = formMatch[0];
    const actionAttr = fullForm.match(/\baction=["']([^"']+)["']/i);
    const rawAction = actionAttr ? decodeHtmlEntities(actionAttr[1]) : 'https://drive.usercontent.google.com/download';
    try {
      const confirmUrl = new URL(rawAction, baseUrl);
      const inputRegex = /<input\b[^>]*>/gi;
      let inputTag;
      let hiddenCount = 0;
      while ((inputTag = inputRegex.exec(fullForm)) !== null) {
        const typeMatch = inputTag[0].match(/\btype=["']?([^"'\s>]+)["']?/i);
        const inputType = typeMatch ? typeMatch[1].toLowerCase() : '';
        if (inputType && inputType !== 'hidden') continue;
        const nameMatch = inputTag[0].match(/\bname=["']([^"']+)["']/i);
        const valueMatch = inputTag[0].match(/\bvalue=["']([^"']*)["']/i);
        if (nameMatch && valueMatch) {
          confirmUrl.searchParams.set(decodeHtmlEntities(nameMatch[1]), decodeHtmlEntities(valueMatch[1]));
          hiddenCount += 1;
        }
      }
      if (!confirmUrl.searchParams.get('id')) {
        confirmUrl.searchParams.set('id', fileId);
      }
      if (!confirmUrl.searchParams.get('export')) {
        confirmUrl.searchParams.set('export', 'download');
      }
      if (hiddenCount > 0) {
        return confirmUrl.toString();
      }
    } catch (e) {}
  }

  // 2. Buscar todos los <input type="hidden"> en el documento si el formulario no tenía action explícito
  const hiddenInputs = [];
  const docInputRegex = /<input\b[^>]*type=["']?hidden["']?[^>]*>/gi;
  let docInputTag;
  while ((docInputTag = docInputRegex.exec(html)) !== null) {
    const nameMatch = docInputTag[0].match(/\bname=["']([^"']+)["']/i);
    const valueMatch = docInputTag[0].match(/\bvalue=["']([^"']*)["']/i);
    if (nameMatch && valueMatch) {
      hiddenInputs.push([decodeHtmlEntities(nameMatch[1]), decodeHtmlEntities(valueMatch[1])]);
    }
  }
  if (hiddenInputs.some(([k]) => k === 'confirm' || k === 'uuid')) {
    const confirmUrl = new URL('https://drive.usercontent.google.com/download');
    hiddenInputs.forEach(([k, v]) => confirmUrl.searchParams.set(k, v));
    if (!confirmUrl.searchParams.get('id')) confirmUrl.searchParams.set('id', fileId);
    if (!confirmUrl.searchParams.get('export')) confirmUrl.searchParams.set('export', 'download');
    return confirmUrl.toString();
  }

  // 3. Buscar enlace directo con confirm= y/o uuid= en el HTML
  const hrefMatch = html.match(/href=["']([^"']*(?:confirm=|uuid=)[^"']*)["']/i);
  if (hrefMatch && hrefMatch[1]) {
    try {
      const linkUrl = new URL(decodeHtmlEntities(hrefMatch[1]), baseUrl);
      if (linkUrl.searchParams.get('confirm') || linkUrl.searchParams.get('uuid')) {
        return linkUrl.toString();
      }
    } catch (e) {}
  }

  // 4. Extraer tokens confirm y uuid sueltos del HTML o cookies download_warning_*
  const confirmMatch = html.match(/name=["']confirm["'][^>]*value=["']([^"']+)["']/i)
    || html.match(/value=["']([^"']+)["'][^>]*name=["']confirm["']/i)
    || html.match(/[?&]confirm=([a-zA-Z0-9_-]+)/i);
  const uuidMatch = html.match(/name=["']uuid["'][^>]*value=["']([^"']+)["']/i)
    || html.match(/value=["']([^"']+)["'][^>]*name=["']uuid["']/i)
    || html.match(/[?&]uuid=([a-zA-Z0-9_-]+)/i);

  let confirmToken = confirmMatch ? decodeHtmlEntities(confirmMatch[1]) : null;
  const uuidToken = uuidMatch ? decodeHtmlEntities(uuidMatch[1]) : null;

  if (!confirmToken && cookieMap) {
    for (const [k, v] of cookieMap.entries()) {
      if (k.startsWith('download_warning')) {
        confirmToken = v;
        break;
      }
    }
  }

  if (uuidToken || (confirmToken && confirmToken !== 't')) {
    const confirmUrl = new URL('https://drive.usercontent.google.com/download');
    confirmUrl.searchParams.set('id', fileId);
    confirmUrl.searchParams.set('export', 'download');
    confirmUrl.searchParams.set('confirm', confirmToken || 't');
    if (uuidToken) {
      confirmUrl.searchParams.set('uuid', uuidToken);
    }
    return confirmUrl.toString();
  }

  return null;
}

function inferDriveVideoContentType(headers) {
  const ct = (headers['content-type'] || '').toLowerCase();
  if (ct.startsWith('video/') || ct.startsWith('audio/')) {
    return headers['content-type'];
  }
  const disp = headers['content-disposition'] || '';
  if (/\.webm(?=["';\s]|$)/i.test(disp)) return 'video/webm';
  if (/\.og[gv](?=["';\s]|$)/i.test(disp)) return 'video/ogg';
  if (/\.mov(?=["';\s]|$)/i.test(disp)) return 'video/quicktime';
  if (/\.mp3(?=["';\s]|$)/i.test(disp)) return 'audio/mpeg';
  return 'video/mp4';
}

// Almacenamiento de salas en memoria
const rooms = {};

// Ruta de streaming autenticado por sala (OAuth Bearer del anfitrión o GOOGLE_DRIVE_API_KEY) con soporte Range
app.get('/api/drive-stream/:roomId/:fileId', (req, res) => {
  const { roomId, fileId } = req.params;
  if (!fileId || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
    return res.status(400).send('ID de archivo no válido.');
  }

  const token = rooms[roomId]?.driveAccessToken;
  const apiKey = process.env.GOOGLE_DRIVE_API_KEY;

  if (!token && !apiKey) {
    return res.status(401).send('No hay token de Google Drive ni clave de API configurada.');
  }

  const initialUrl = token
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true&key=${encodeURIComponent(apiKey)}`;

  let activeUpstreamReq = null;
  let clientClosed = false;

  req.on('close', () => {
    clientClosed = true;
    if (activeUpstreamReq) {
      activeUpstreamReq.destroy();
    }
  });

  function pipeDriveApiStream(targetUrl, redirectCount = 0) {
    if (clientClosed || res.headersSent) return;
    if (redirectCount > 5) {
      return res.status(502).send('Demasiadas redirecciones en Google Drive API.');
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (err) {
      return res.status(400).send('URL de Google Drive API no válida.');
    }

    const headers = {
      'Accept': '*/*'
    };

    if (token && (parsedUrl.hostname === 'www.googleapis.com' || parsedUrl.hostname.endsWith('.googleapis.com'))) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const client = parsedUrl.protocol === 'http:' ? http : https;
    const request = client.get(targetUrl, { headers }, (upstreamRes) => {
      if (clientClosed) {
        upstreamRes.resume();
        return;
      }

      if ([301, 302, 303, 307, 308].includes(upstreamRes.statusCode) && upstreamRes.headers.location) {
        upstreamRes.resume();
        let nextUrl;
        try {
          nextUrl = new URL(upstreamRes.headers.location, targetUrl).toString();
        } catch (err) {
          return res.status(502).send('Redirección inválida desde Google Drive API.');
        }
        return pipeDriveApiStream(nextUrl, redirectCount + 1);
      }

      if (upstreamRes.statusCode >= 400) {
        const chunks = [];
        upstreamRes.on('data', (c) => chunks.push(c));
        upstreamRes.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let errorBody;
          try { errorBody = JSON.parse(raw); } catch (e) { errorBody = { error: { message: raw || 'Error de Google Drive' } }; }
          console.error('[Drive Stream Error]', upstreamRes.statusCode, errorBody);
          if (!res.headersSent) res.status(upstreamRes.statusCode).json(errorBody);
        });
        return;
      }

      const status = upstreamRes.statusCode === 206 ? 206 : 200;
      res.status(status);
      res.setHeader('Content-Type', inferDriveVideoContentType(upstreamRes.headers));
      res.setHeader('Accept-Ranges', 'bytes');

      if (upstreamRes.headers['content-length']) {
        res.setHeader('Content-Length', upstreamRes.headers['content-length']);
      }
      if (upstreamRes.headers['content-range']) {
        res.setHeader('Content-Range', upstreamRes.headers['content-range']);
      }

      upstreamRes.pipe(res);
    });

    activeUpstreamReq = request;

    request.on('error', (err) => {
      if (clientClosed) return;
      console.error('[Drive Room Stream Error]', err);
      if (!res.headersSent) {
        res.status(502).send('Error al transmitir video autenticado de Google Drive.');
      }
    });
  }

  pipeDriveApiStream(initialUrl, 0);
});

// Ruta de streaming con soporte Range, cookies, hasta 6 redirecciones HTTP/HTTPS, fallback /uc y confirmación HTML para Google Drive
app.get('/api/drive-stream/:fileId', (req, res) => {
  const { fileId } = req.params;
  if (!fileId || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
    return res.status(400).send('ID de archivo no válido.');
  }

  const primaryUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
  const fallbackUcUrl = `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(fileId)}`;
  const DRIVE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36';
  const cookieMap = new Map();
  let activeUpstreamReq = null;
  let clientClosed = false;
  let triedUcFallback = false;

  req.on('close', () => {
    clientClosed = true;
    if (activeUpstreamReq) {
      activeUpstreamReq.destroy();
    }
  });

  function tryUcFallbackOrFail(statusCode, message) {
    if (!triedUcFallback && !clientClosed && !res.headersSent) {
      triedUcFallback = true;
      return fetchStream(fallbackUcUrl, 0, false);
    }
    if (!res.headersSent) {
      return res.status(statusCode).send(message);
    }
  }

  function fetchStream(targetUrl, redirectCount = 0, hasParsedConfirmHtml = false) {
    if (clientClosed || res.headersSent) return;
    if (redirectCount > 6) {
      return tryUcFallbackOrFail(502, 'Demasiadas redirecciones en Google Drive.');
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (err) {
      return res.status(400).send('URL de Google Drive no válida.');
    }

    const headers = {
      'User-Agent': DRIVE_UA,
      'Accept': '*/*'
    };

    const cookieHeader = serializeCookies(cookieMap);
    if (cookieHeader) {
      headers['Cookie'] = cookieHeader;
    }

    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const client = parsedUrl.protocol === 'http:' ? http : https;
    const request = client.get(targetUrl, { headers }, (response) => {
      if (clientClosed) {
        response.resume();
        return;
      }

      mergeCookies(cookieMap, response.headers['set-cookie']);

      // Manejar redirecciones HTTP/HTTPS (hasta 6 saltos) conservando cookies
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        let redirectUrl;
        try {
          redirectUrl = new URL(response.headers.location, targetUrl).toString();
        } catch (err) {
          return tryUcFallbackOrFail(502, 'Redirección inválida en Google Drive.');
        }
        return fetchStream(redirectUrl, redirectCount + 1, hasParsedConfirmHtml);
      }

      const contentType = (response.headers['content-type'] || '').toLowerCase();

      if (response.statusCode >= 400) {
        response.resume();
        return tryUcFallbackOrFail(response.statusCode, 'Stream no disponible.');
      }

      // Si Drive devuelve HTML (advertencia de archivo grande/antivirus) en vez de flujo multimedia
      if (contentType.includes('text/html')) {
        if (hasParsedConfirmHtml) {
          response.resume();
          return tryUcFallbackOrFail(502, 'Stream no disponible tras confirmación.');
        }

        const chunks = [];
        let totalBytes = 0;
        const maxHtmlBytes = 262144;

        response.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= maxHtmlBytes) {
            chunks.push(chunk);
          } else {
            const remaining = maxHtmlBytes - (totalBytes - chunk.length);
            if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
            response.destroy();
          }
        });

        const handleHtmlDone = () => {
          if (clientClosed || res.headersSent) return;
          const html = Buffer.concat(chunks).toString('utf8');
          const confirmUrl = parseDriveConfirmUrl(html, fileId, targetUrl, cookieMap);
          if (confirmUrl) {
            return fetchStream(confirmUrl, redirectCount + 1, true);
          }
          return tryUcFallbackOrFail(502, 'Stream de Google Drive no disponible.');
        };

        response.on('end', handleHtmlDone);
        response.on('close', () => {
          if (!res.headersSent && totalBytes >= maxHtmlBytes) {
            handleHtmlDone();
          }
        });
        response.on('error', () => {
          tryUcFallbackOrFail(502, 'Error leyendo confirmación de Google Drive.');
        });
        return;
      }

      res.status(response.statusCode);

      const forwardHeaders = ['content-range', 'content-length', 'accept-ranges', 'etag', 'last-modified'];
      forwardHeaders.forEach(h => {
        if (response.headers[h]) {
          res.setHeader(h, response.headers[h]);
        }
      });
      res.setHeader('Accept-Ranges', response.headers['accept-ranges'] || 'bytes');
      res.setHeader('Content-Type', inferDriveVideoContentType(response.headers));

      response.pipe(res);
    });

    activeUpstreamReq = request;

    request.on('error', (err) => {
      if (clientClosed) return;
      console.error('[Drive Stream Error]', err);
      tryUcFallbackOrFail(500, 'Error al transmitir video de Google Drive.');
    });
  }

  fetchStream(primaryUrl, 0, false);
});

// Función auxiliar para emitir la lista de salas activas (sin exponer contraseñas)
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
      isPlaying: r.isPlaying,
      isPrivate: Boolean(r.isPrivate)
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
  socket.on('join-room', ({ roomId, username, roomName, isCreator, password } = {}) => {
    if (!roomId) return;
    if (!rooms[roomId] && !isCreator) {
      socket.emit('room-not-found', { roomId });
      return;
    }

    const existingRoom = rooms[roomId];
    if (existingRoom && existingRoom.isPrivate === true) {
      const isAlreadyMember = Boolean(existingRoom.users && existingRoom.users[socket.id]);
      const isPendingReconnect = Boolean(username && existingRoom.pendingDisconnects && existingRoom.pendingDisconnects[username]);
      const isCurrentHost = socket.id === existingRoom.hostId;
      if (!isCurrentHost && !isAlreadyMember && !isPendingReconnect) {
        const providedPassword = typeof password === 'string' ? password.trim() : '';
        if (!providedPassword || providedPassword !== existingRoom.password) {
          socket.emit('room-password-required', {
            roomId,
            roomName: existingRoom.name,
            invalid: Boolean(providedPassword)
          });
          return;
        }
      }
    }

    socket.join(roomId);
    socket.data = { roomId, username };

    if (!rooms[roomId]) {
      rooms[roomId] = {
        id: roomId,
        name: roomName || `Sala ${roomId}`,
        videoSource: null,
        videoTitle: null,
        videoThumbnail: null,
        driveAccessToken: null,
        sourceType: 'none',
        currentTime: 0,
        isPlaying: false,
        lastUpdated: Date.now(),
        queue: [],
        usersCount: 0,
        users: {},
        pendingDisconnects: {},
        hostId: socket.id,
        isPrivate: false,
        password: ''
      };
    }

    const room = rooms[roomId];
    if (!room.users) room.users = {};
    if (!room.pendingDisconnects) room.pendingDisconnects = {};

    // Si el mismo usuario se reconecta dentro del margen de tolerancia de 8 segundos, cancelar salida y restaurar rol silenciosamente
    let isSilentReconnect = false;
    const pending = username ? room.pendingDisconnects[username] : null;
    if (pending) {
      clearTimeout(pending.timer);
      delete room.pendingDisconnects[username];
      isSilentReconnect = true;

      if (pending.oldSocketId && room.users[pending.oldSocketId] && pending.oldSocketId !== socket.id) {
        delete room.users[pending.oldSocketId];
      }
      if (pending.wasHost || room.hostId === pending.oldSocketId) {
        room.hostId = socket.id;
      }
    } else if (!room.hostId || !room.users[room.hostId]) {
      room.hostId = socket.id;
    }

    // Registrar usuario en la lista de miembros sin duplicar conteo ni aviso si ya está en la sala con el mismo socket
    const alreadyInRoom = Boolean(room.users[socket.id]);
    room.users[socket.id] = { socketId: socket.id, username, isHost: socket.id === room.hostId };
    room.usersCount = Object.keys(room.users).length;

    // Calcular desfase de tiempo si hay video en reproducción
    let currentCalculatedTime = room.currentTime;
    if (room.isPlaying) {
      const elapsed = (Date.now() - room.lastUpdated) / 1000;
      currentCalculatedTime += elapsed;
    }

    // Enviar estado de la sala al usuario que entra o solicita resincronización (sin exponer driveAccessToken ni password)
    const publicQueue = (room.queue || []).map(({ driveAccessToken, accessToken, ...rest }) => rest);
    socket.emit('sync-state', {
      roomId: room.id,
      roomName: room.name,
      videoSource: room.videoSource,
      videoTitle: room.videoTitle || null,
      videoThumbnail: room.videoThumbnail || null,
      sourceType: room.sourceType,
      currentTime: currentCalculatedTime,
      isPlaying: room.isPlaying,
      queue: publicQueue,
      hostId: room.hostId,
      isHost: socket.id === room.hostId,
      isPrivate: Boolean(room.isPrivate)
    });

    if (!alreadyInRoom && !isSilentReconnect) {
      io.to(roomId).emit('chat-message', {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        user: 'Sistema',
        text: `${username} ingresó a la sala.`
      });
    }

    // Emitir lista de usuarios actualizada a toda la sala
    const userList = Object.values(room.users || {}).map(u => ({
      ...u,
      isHost: u.socketId === room.hostId
    }));
    io.to(roomId).emit('room-users-update', userList);
    io.to(roomId).emit('users-updated', userList);

    broadcastRoomsList();
  });

  // 2b. Actualizar privacidad de la sala (Solo Host)
  socket.on('update-room-privacy', ({ isPrivate, password } = {}) => {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId]) return;
    const room = rooms[roomId];

    if (socket.id !== room.hostId) {
      socket.emit('action-denied', { message: 'Solo el anfitrión puede cambiar la privacidad de la sala.' });
      return;
    }

    const nextPrivate = Boolean(isPrivate);
    const cleanedPassword = typeof password === 'string' ? password.trim() : '';

    if (nextPrivate) {
      const finalPassword = cleanedPassword || room.password || '';
      if (!finalPassword) {
        socket.emit('action-denied', { message: 'Debes definir una contraseña para hacer privada la sala.' });
        return;
      }
      room.isPrivate = true;
      room.password = finalPassword;
    } else {
      room.isPrivate = false;
      room.password = '';
    }

    broadcastRoomsList();
    io.to(roomId).emit('room-privacy-updated', {
      roomId,
      isPrivate: room.isPrivate
    });
    io.to(roomId).emit('chat-message', {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      user: 'Sistema',
      text: room.isPrivate
        ? 'La sala ahora es privada (requiere contraseña para ingresar).'
        : 'La sala ahora es pública.'
    });
  });

  // 3. Cambiar fuente de video activa (Solo Host)
  socket.on('change-source', ({ source, sourceType, title, thumbnail, accessToken }) => {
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
    rooms[roomId].driveAccessToken = (sourceType === 'drive' && typeof accessToken === 'string' && accessToken.trim())
      ? accessToken.trim()
      : null;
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
  socket.on('add-to-queue', ({ source, sourceType, title, thumbnail, accessToken }) => {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId]) return;
    if (!source) return;

    const item = {
      id: Math.random().toString(36).substring(2, 9),
      source,
      sourceType,
      title: title || source,
      thumbnail: thumbnail || null,
      driveAccessToken: (sourceType === 'drive' && typeof accessToken === 'string' && accessToken.trim())
        ? accessToken.trim()
        : null
    };
    rooms[roomId].queue.push(item);

    const publicQueue = rooms[roomId].queue.map(({ driveAccessToken, accessToken: _tok, ...rest }) => rest);
    io.to(roomId).emit('queue-updated', publicQueue);
    io.to(roomId).emit('chat-message', {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      user: 'Sistema',
      text: `${socket.data?.username || 'Un usuario'} agregó a la cola: "${item.title}"`
    });
  });

  socket.on('play-next-in-queue', (payload = {}) => {
    const roomId = socket.data ? socket.data.roomId : null;
    if (!roomId || !rooms[roomId] || !rooms[roomId].queue || rooms[roomId].queue.length === 0) return;

    // Solo el anfitrión puede saltar al siguiente video
    if (socket.id !== rooms[roomId].hostId) {
      socket.emit('action-denied', { message: 'Solo el anfitrión puede cambiar al siguiente video.' });
      return;
    }

    const nextVideo = rooms[roomId].queue.shift();
    const resolvedDriveToken = nextVideo.driveAccessToken
      || nextVideo.accessToken
      || (payload && typeof payload.accessToken === 'string' ? payload.accessToken.trim() : null);

    rooms[roomId].videoSource = nextVideo.source;
    rooms[roomId].videoTitle = nextVideo.title || nextVideo.source;
    rooms[roomId].videoThumbnail = nextVideo.thumbnail || null;
    rooms[roomId].driveAccessToken = (nextVideo.sourceType === 'drive' && resolvedDriveToken)
      ? resolvedDriveToken
      : null;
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
    const publicQueue = rooms[roomId].queue.map(({ driveAccessToken, accessToken: _tok, ...rest }) => rest);
    io.to(roomId).emit('queue-updated', publicQueue);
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

    const actionType = action?.type || action?.action;
    if (!action || !['play', 'pause', 'seek'].includes(actionType)) return;

    if (actionType === 'play') {
      rooms[roomId].isPlaying = true;
    } else if (actionType === 'pause') {
      rooms[roomId].isPlaying = false;
    }

    if (typeof action.time === 'number' && !isNaN(action.time)) {
      rooms[roomId].currentTime = action.time;
    }
    rooms[roomId].lastUpdated = Date.now();

    socket.to(roomId).emit('apply-action', { ...action, type: actionType, action: actionType });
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

  // 7. Señalización WebRTC P2P (Transmisión de archivos locales del Anfitrión)
  socket.on('webrtc-offer', ({ targetId, offer }) => {
    if (!targetId || !offer) return;
    io.to(targetId).emit('webrtc-offer', { fromId: socket.id, offer });
  });

  socket.on('webrtc-answer', ({ targetId, answer }) => {
    if (!targetId || !answer) return;
    io.to(targetId).emit('webrtc-answer', { fromId: socket.id, answer });
  });

  socket.on('webrtc-ice-candidate', ({ targetId, candidate }) => {
    if (!targetId || !candidate) return;
    io.to(targetId).emit('webrtc-ice-candidate', { fromId: socket.id, candidate });
  });

  socket.on('request-local-stream', () => {
    const room = rooms[socket.data?.roomId];
    if (room && room.hostId && room.hostId !== socket.id) {
      io.to(room.hostId).emit('viewer-needs-local-stream', { viewerId: socket.id });
    }
  });

  socket.on('local-stream-unavailable', ({ targetId } = {}) => {
    const roomId = socket.data?.roomId;
    if (targetId) {
      io.to(targetId).emit('local-stream-unavailable');
    } else if (roomId) {
      socket.to(roomId).emit('local-stream-unavailable');
    }
  });

  // 8. Voz activa (speaking indicator)
  socket.on('user-speaking', (speaking) => {
    const { roomId, username } = socket.data || {};
    if (!roomId) return;
    socket.to(roomId).emit('user-speaking-update', { socketId: socket.id, username, speaking });
  });

  // 8. Chat
  socket.on('send-message', (payload) => {
    const { roomId, username } = socket.data || {};
    if (!roomId) return;
    const isObj = payload && typeof payload === 'object';
    const text = String(isObj ? payload.text : payload || '').slice(0, 2000);
    if (!text.trim()) return;
    const msg = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), user: username, text, ts: Date.now() };
    const r = isObj ? payload.replyTo : null;
    if (r && typeof r === 'object') {
      msg.replyTo = { id: String(r.id || '').slice(0, 40), username: String(r.username || '').slice(0, 60), text: String(r.text || '').slice(0, 200) };
    }
    io.to(roomId).emit('chat-message', msg);
  });

  // 9. Desconexión de usuarios (con margen de tolerancia de 8 segundos para reconexiones en segundo plano)
  socket.on('disconnect', () => {
    const { roomId, username } = socket.data || {};
    if (!roomId || !rooms[roomId]) return;

    const room = rooms[roomId];
    if (!room.pendingDisconnects) room.pendingDisconnects = {};

    const oldSocketId = socket.id;
    const pendingKey = username || oldSocketId;
    const wasHost = room.hostId === oldSocketId;

    if (room.pendingDisconnects[pendingKey]?.timer) {
      clearTimeout(room.pendingDisconnects[pendingKey].timer);
    }

    const timer = setTimeout(() => {
      const currentRoom = rooms[roomId];
      if (!currentRoom) return;

      const pendingEntry = currentRoom.pendingDisconnects?.[pendingKey];
      if (!pendingEntry || pendingEntry.oldSocketId !== oldSocketId) return;
      delete currentRoom.pendingDisconnects[pendingKey];

      // Eliminar usuario de la lista de miembros
      if (currentRoom.users && currentRoom.users[oldSocketId]) {
        delete currentRoom.users[oldSocketId];
      }
      currentRoom.usersCount = Object.keys(currentRoom.users || {}).length;

      // Si el anfitrión se desconecta definitivamente, transferir liderazgo al siguiente usuario
      if (currentRoom.hostId === oldSocketId) {
        const remainingUsers = Object.keys(currentRoom.users || {});
        if (remainingUsers.length > 0) {
          currentRoom.hostId = remainingUsers[0];
          if (currentRoom.users[currentRoom.hostId]) {
            currentRoom.users[currentRoom.hostId].isHost = true;
          }
          io.to(roomId).emit('host-changed', { hostId: currentRoom.hostId });
          io.to(roomId).emit('chat-message', {
            id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            user: 'Sistema',
            text: `${currentRoom.users[currentRoom.hostId]?.username || 'Un usuario'} es ahora el anfitrión de la sala.`
          });
        } else {
          currentRoom.hostId = null;
        }
      }

      const userList = Object.values(currentRoom.users || {}).map(u => ({
        ...u,
        isHost: u.socketId === currentRoom.hostId
      }));
      io.to(roomId).emit('room-users-update', userList);
      io.to(roomId).emit('users-updated', userList);

      io.to(roomId).emit('chat-message', {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        user: 'Sistema',
        text: `${username || 'Un usuario'} salió de la sala.`
      });

      // Si la sala queda vacía tras un tiempo, se puede limpiar o conservar
      if (currentRoom.usersCount === 0) {
        setTimeout(() => {
          if (rooms[roomId] && rooms[roomId].usersCount === 0) {
            delete rooms[roomId];
            broadcastRoomsList();
          }
        }, 60000); // 1 minuto de tolerancia
      }

      broadcastRoomsList();
    }, 8000);

    room.pendingDisconnects[pendingKey] = {
      timer,
      oldSocketId,
      wasHost,
      username
    };
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Servidor MDSpectra activo en http://localhost:${PORT}`);
});