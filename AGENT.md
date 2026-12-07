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
| `rooms-list-updated` | Server ➔ Client | Sends updated list of rooms `[{ id, name, usersCount, videoTitle, videoThumbnail, sourceType }]`. |
| `join-room` | Client ➔ Server | `{ roomId, username, roomName, isCreator }`. Joins a room; if the room does not exist and `!isCreator`, server emits `room-not-found { roomId }`. |
| `sync-state` | Server ➔ Client | `{ roomName, videoSource, videoTitle, videoThumbnail, sourceType, currentTime, isPlaying, queue, hostId, isHost }`. Initial state for joiners. |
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

1. **Theme**: Dark Glassmorphism.
   - Background Base: `#08080c`
   - Primary Accent: Indigo `#6366f1` / `#4f46e5`
   - Success Accent: Emerald `#10b981`
   - Cyan Accent: `#06b6d4`
   - Card Panel Background: `rgba(22, 22, 30, 0.65)` with `backdrop-filter: blur(20px)`
2. **Iconography**: Clean SVG icons only. Avoid raw text emoji icons in UI controls.
3. **Mobile Resilience**:
   - Universal full-screen fallback using vendor prefixes (`webkitRequestFullscreen`, `webkitEnterFullscreen`).
   - Muted autoplay fallback strategy for browser Autoplay Policy compliance.
   - Auto-hiding control overlays after 3 seconds of inactivity during playback.