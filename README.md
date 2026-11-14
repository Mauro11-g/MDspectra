# 🎬 MDSpectra — Watch & Listen Together

**MDSpectra** es una plataforma web de sincronización multimedia en tiempo real (alternativa moderna a Rave y Watch2Gether) diseñada con una interfaz *Dark Glassmorphism*. Permite a grupos de amigos ver videos, escuchar música, chatear y hablar por voz de forma sincronizada desde cualquier dispositivo.

---

## ✨ Características Principales

* **Sincronización en Tiempo Real:** Reproducción, pausa y saltos de tiempo (*seek*) sincronizados instantáneamente mediante WebSockets (`Socket.io`), con corrección automática anti-desfase para usuarios que ingresan tarde a la sala.
* **Soporte Multi-Plataforma:** Compatible con enlaces de **YouTube**, **Vimeo**, **Google Drive**, reproductores web embebidos, enlaces directos MP4/MP3 y archivos locales del dispositivo.
* **Lobby Dinámico de Salas:** Vista principal con listado en vivo de salas activas, conteo de espectadores y título del contenido en reproducción.
* **Cola de Reproducción Colaborativa:** Cualquier participante puede añadir videos a la lista de espera mientras el anfitrión (*Host*) gestiona el control principal de la sala.
* **Chat de Voz P2P (WebRTC):** Comunicación de audio directa entre participantes utilizando servidores STUN y detección de actividad vocal en tiempo real mediante la **Web Audio API** (con indicadores visuales animados al hablar).
* **Chat en Vivo y Reacciones Flotantes:** Mensajería instantánea con notificaciones flotantes (*toasts*) en modo pantalla completa y barra de reacciones animadas sobre el reproductor.
* **Interfaz Adaptativa y Controles Personalizados:** Barra de controles con iconografía SVG, selector de calidad, subtítulos (CC), ocultamiento automático por inactividad y soporte táctil universal para pantallas completas en Android e iOS.

---

## 🛠️ Stack Tecnológico

* **Backend:** Node.js, Express, Socket.io
* **Frontend:** HTML5, CSS3 (Variables CSS + Glassmorphism), Vanilla JavaScript
* **APIs Multimedia & Comunicación:** YouTube IFrame API, Vimeo Player API, WebRTC (Mesh P2P), Web Audio API, HTML5 Media APIs
* **Infraestructura:** Control de versiones en GitHub con despliegue continuo en Render

---

## 📁 Estructura del Proyecto

```text
mdspectra-app/
├── server.js             # Servidor Express, gestión de salas, WebSockets y señalización WebRTC
├── package.json          # Dependencias y scripts de ejecución
├── AGENT.md              # Guía de arquitectura y eventos para agentes de desarrollo IA
├── README.md             # Documentación principal del proyecto
└── public/
    ├── index.html        # Aplicación frontend (SPA) con estilos y lógica de cliente
    ├── favicon.svg       # Logotipo vectorial de la marca
    └── manifest.json     # Configuración de Progressive Web App (PWA)
```

---

## 🚀 Instalación y Ejecución Local

1. **Clonar el repositorio:**
   ```bash
   git clone https://github.com/tu-usuario/mdspectra-app.git
   cd mdspectra-app
   ```

2. **Instalar dependencias:**
   ```bash
   npm install
   ```

3. **Iniciar el servidor en modo desarrollo/local:**
   ```bash
   npm start
   ```

4. **Abrir en el navegador:**
   Ingresa a `http://localhost:3000` (o el puerto configurado en tus variables de entorno).

---

## 🌐 Despliegue (Render + GitHub)

El proyecto está preparado para despliegue continuo:
1. Conecta tu repositorio de GitHub a un nuevo **Web Service** en [Render](https://render.com/).
2. Configura el comando de construcción (`Build Command`): `npm install`
3. Configura el comando de inicio (`Start Command`): `npm start`
4. Cada `git push` a la rama `main` actualizará automáticamente la aplicación en producción.

---

## 📄 Licencia

Este proyecto está desarrollado con fines educativos y de entretenimiento. Siéntete libre de contribuir o adaptarlo a tus necesidades.
