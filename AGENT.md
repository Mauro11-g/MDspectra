# AGENT.md — MDSpectra Architecture & Context Guidelines

## 1. Executive Summary
**MDSpectra** is a web-based, real-time video synchronization and interactive room platform (alternative to Rave / Watch2Gether). It allows users to watch videos (YouTube, Vimeo, Google Drive, HTML5/local files), send reactions, chat in real time, and talk using WebRTC peer-to-peer audio.

---

## 2. Tech Stack & Infrastructure
- **Backend**: Node.js, Express, Socket.io.
- **Frontend**: Single-page architecture (`public/index.html`), Plain HTML5, Modern Vanilla JS, CSS Glassmorphism styling.
- **Media Integrations**: YouTube IFrame API, Vimeo Player API, Web Audio API (voice detection), HTML5 `<video>` / `<audio>` APIs.
- **Real-Time Communication**: WebSockets (Socket.io) for sync/chat/reactions, WebRTC (Mesh P2P architecture) for voice chat.
- **Hosting / CI**: Versioned on GitHub, auto-deployed to Render.

---

## 3. Directory Structure
```
mdspectra-app/
├── server.js             # Express server, Socket.io room management & WebRTC signaling
├── package.json          # Dependencies (express, socket.io, etc.)
├── public/
│   ├── index.html        # Single-file HTML/CSS/JS frontend application
│   ├── favicon.svg       # Brand vector icon
│   └── manifest.json     # Web app manifest
├── AGENT.md              # Agent context and instructions file
└── .vscode/
    └── settings.json     # Workspace formatting & indexing settings
```

---

## 4. Socket.io Event Dictionary

### A. Lobby & Room Management
| Event Name | Direction | Payload / Description |
| :--- | :--- | :--- |
| `get-rooms` | Client ➔ Server | Requests active rooms list. |
| `rooms-list-updated` | Server ➔ Client | Sends updated list of rooms `[{ id, name, usersCount, videoTitle, videoThumbnail, sourceType, isPrivate }]` (passwords are never exposed). |
| `join-room` | Client ➔ Server | `{ roomId, username, roomName, isCreator, password? }`. Joins a room; emits `room-not-found { roomId }` if missing and `!isCreator`, or `room-password-required { roomId, roomName, invalid }` if private and password is missing/incorrect (skipped for host, existing members, and grace-period reconnects). |
| `update-room-privacy` | Client ➔ Server | `{ isPrivate: boolean, password?: string }`. (Host only). Updates room privacy, clears password when public, broadcasts `rooms-list-updated` and `room-privacy-updated`. |
| `room-privacy-updated` | Server ➔ Client | `{ roomId, isPrivate }`. Broadcasts privacy changes to room members. |
| `room-password-required` | Server ➔ Client | `{ roomId, roomName, invalid }`. Prompts joining client for the room password. |
| `sync-state` | Server ➔ Client | `{ roomId, roomName, videoSource, videoTitle, videoThumbnail, sourceType, currentTime, isPlaying, queue, hostId, isHost, isPrivate }`. Initial state for joiners. |
| `room-users-update` | Server ➔ Client | Sends updated list of users in the room `[{ socketId, username, isHost }]`. |
| `users-updated` | Server ➔ Client | Alias broadcast of user list for client synchronization. |

### B. Playback Synchronization
| Event Name | Direction | Payload / Description |
| :--- | :--- | :--- |
| `playback-action` | Client ➔ Server | `{ type: 'play'\|'pause'\|'seek', time: number }`. (Host only). |
| `apply-action` | Server ➔ Client | Broadcasts playback action to room members. |
| `playback-heartbeat` | Client ➔ Server | `{ time: number }`. Host periodic heartbeat (every 3-5s). |
| `playback-sync` | Server ➔ Client | `{ time: number, isPlaying: boolean }`. Resync for non-host clients (>1.5s delta). |
| `action-denied` | Server ➔ Client | `{ message: string }`. Notifies client when restricted action is denied. |
| `host-changed` | Server ➔ Client | `{ hostId: string }`. Broadcasts new host after migration. |
| `change-source` | Client ➔ Server | `{ source: string, sourceType: string, title: string, thumbnail: string\|null }`. Changes media for everyone. |
| `source-changed` | Server ➔ Client | Broadcasts media source change `{ source, sourceType, title, thumbnail }`. |

### C. Queue System
| Event Name | Direction | Payload / Description |
| :--- | :--- | :--- |
| `add-to-queue` | Client ➔ Server | `{ source, sourceType, title, thumbnail }`. Adds item to room queue. |
| `play-next-in-queue` | Client ➔ Server | Triggers playback of the next queued item. |
| `queue-updated` | Server ➔ Client | Sends updated queue array `[{ id, source, sourceType, title, thumbnail }]`. |

### D. Chat & Reactions
| Event Name | Direction | Payload / Description |
| :--- | :--- | :--- |
| `send-message` | Client ➔ Server | `{ text, replyTo?: { id, username, text } }` (a plain string is still accepted). |
| `chat-message` | Server ➔ Client | `{ id, user, text, ts, replyTo? }`. |
| `send-reaction` | Client ➔ Server | `string` emoji character. |
| `new-reaction` | Server ➔ Client | `{ emoji, id }`. Triggers floating UI animation over player. |

### E. WebRTC Voice & Audio Detection
| Event Name | Direction | Payload / Description |
| :--- | :--- | :--- |
| `webrtc-offer` | Client ⇄ Server ⇄ Client | `{ targetId, offer }`. SDP offer forwarding. |
| `webrtc-answer` | Client ⇄ Server ⇄ Client | `{ targetId, answer }`. SDP answer forwarding. |
| `webrtc-ice-candidate` | Client ⇄ Server ⇄ Client | `{ targetId, candidate }`. ICE candidate exchange. |
| `user-speaking` | Client ➔ Server | `boolean`. Voice threshold status via Web Audio API. |
| `user-speaking-update` | Server ➔ Client | `{ socketId, username, speaking }`. Triggers visual pulse indicator. |

---

## 5. UI/UX Design System Guidelines

1. **Global Personalization (Themes & Fonts)**:
   - Managed from the Lobby-only settings gear (`localStorage` keys `mdspectra_theme` and `mdspectra_font`) using global CSS variables (`--bg-primary`, `--bg-secondary`, `--bg-card`, `--accent`, `--accent-hover`, `--accent-glow`).
   - Themes: **Negro puro** (`black`: `#000000` base, `#0a0a0a` / `#121212` surfaces, high-contrast white/violet accent), **Rosa** (`pink`: `#0d060a` base, `#f43f8e` / `#ec4899` accents), and **Rojo** (`red`: `#0d0505` base, `#ef4444` / `#dc2626` accents).
   - Fonts (Google Fonts): `Plus Jakarta Sans`, `Outfit`, `Space Grotesk`, `JetBrains Mono`.
   - Brand mark: Original minimalist prism + synchronized spectrum waves SVG used in headers and as a dynamic theme-aware SVG favicon.
2. **Iconography**: Clean SVG icons only. Avoid raw text emoji icons in UI controls.
3. **Mobile Resilience**:
   - Universal full-screen fallback using vendor prefixes (`webkitRequestFullscreen`, `webkitEnterFullscreen`).
   - Muted autoplay fallback strategy for browser Autoplay Policy compliance.
   - Auto-hiding control overlays after 3 seconds of inactivity during playback.