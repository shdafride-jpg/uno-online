import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { RoomManager } from './src/roomManager.js';

function getLanIPv4Addresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const entries of Object.values(nets)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function getAdConfigFromEnv() {
  const adsenseClient = (process.env.ADSENSE_CLIENT || '').trim();
  const rawProvider = (process.env.AD_PROVIDER || 'auto').trim().toLowerCase();
  const provider =
    rawProvider === 'none'
      ? 'none'
      : rawProvider === 'adsense' || rawProvider === 'crazygames'
      ? rawProvider
      : adsenseClient
      ? 'adsense'
      : 'auto';

  return {
    provider,
    adsenseClient,
    bannerSlotHome: (process.env.ADSENSE_BANNER_HOME || process.env.ADSENSE_BANNER_SLOT || '').trim(),
    bannerSlotLobby: (process.env.ADSENSE_BANNER_LOBBY || process.env.ADSENSE_BANNER_SLOT || '').trim(),
    testMode: process.env.AD_TEST_MODE === '1' || process.env.AD_TEST_MODE === 'true',
  };
}

export function createUnoServer(options = {}) {
  const roomManager = new RoomManager(options);

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(urlObj.pathname);

      // Health endpoint for hosting providers & readiness checks
      if (pathname === '/api/health') {
        const stats = roomManager.getOnlineStats();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            rooms: roomManager.rooms.size,
            onlinePlayers: stats.onlinePlayers,
            openPublicRooms: stats.openPublicRooms,
            lanIps: getLanIPv4Addresses(),
          })
        );
        return;
      }

      // Live Public Online Rooms Search & Browser API
      if (pathname === '/api/public-rooms') {
        const query = urlObj.searchParams.get('q') || '';
        const data = roomManager.listPublicRooms(query);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, ...data }));
        return;
      }

      // Ad Configuration API (reads ADSENSE_CLIENT / AD_PROVIDER env vars cleanly)
      if (pathname === '/api/ad-config') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, config: getAdConfigFromEnv() }));
        return;
      }

      // Dynamic ads.txt required by Google AdSense
      if (pathname === '/ads.txt') {
        const cfg = getAdConfigFromEnv();
        const pubId = cfg.adsenseClient.replace(/^ca-/i, '');
        const body = pubId
          ? `google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`
          : '# Set ADSENSE_CLIENT=ca-pub-XXXXXXXXXXXXXXXX in your Render Environment Variables to activate ads.txt\n';
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(body);
        return;
      }

      // Clean robots.txt for search engines & AdSense crawler
      if (pathname === '/robots.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('User-agent: *\nAllow: /\n');
        return;
      }

      // Clean sitemap.xml for SEO & AdSense site review
      if (pathname === '/sitemap.xml') {
        const proto = req.headers['x-forwarded-proto'] || 'https';
        const origin = `${proto}://${req.headers.host || 'localhost:3000'}`;
        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${origin}/</loc></url>\n  <url><loc>${origin}/how-to-play.html</loc></url>\n  <url><loc>${origin}/about.html</loc></url>\n  <url><loc>${origin}/privacy.html</loc></url>\n</urlset>\n`;
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(xml);
        return;
      }

      // Room preview metadata endpoint (used by invite link join screen)
      if (pathname.startsWith('/api/room/')) {
        const code = pathname.slice('/api/room/'.length).trim();
        const summary = roomManager.getRoomSummary(code);
        if (!summary) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Room not found' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, room: summary }));
        return;
      }

      // Static file serving from public/
      let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, relPath);

      // Prevent directory traversal outside PUBLIC_DIR
      if (!fullPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let fileData;
      let targetPath = fullPath;
      try {
        const stat = await fs.stat(targetPath);
        if (stat.isDirectory()) {
          targetPath = path.join(targetPath, 'index.html');
        }
        fileData = await fs.readFile(targetPath);
      } catch {
        // SPA fallback for direct room paths like /room/ABC123
        targetPath = path.join(PUBLIC_DIR, 'index.html');
        fileData = await fs.readFile(targetPath);
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
      });
      res.end(fileData);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });

  const wss = new WebSocketServer({ server });

  // Heartbeat keep-alive so mobile clients & cloud proxies stay connected
  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25000);
  if (heartbeatInterval.unref) heartbeatInterval.unref();

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    let boundRoomCode = null;
    let boundPlayerId = null;

    const sendError = (message) => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'error', message }));
      }
    };

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        sendError('Invalid message format.');
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong' }));
        return;
      }

      if (msg.type === 'list_public_rooms') {
        const data = roomManager.listPublicRooms(msg.query || '');
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'public_rooms', ...data }));
        }
        return;
      }

      if (msg.type === 'quick_play') {
        if (boundRoomCode && boundPlayerId) {
          roomManager.leaveRoom(boundRoomCode, boundPlayerId);
        }
        const res = roomManager.quickPlay({
          name: msg.name,
          avatar: msg.avatar,
          sessionId: msg.sessionId,
          preferredTag: msg.preferredTag,
          maxPlayers: msg.maxPlayers,
          ws,
        });
        if (!res.ok) {
          sendError(res.error);
          return;
        }
        boundRoomCode = res.room.code;
        boundPlayerId = res.playerId;
        return;
      }

      if (msg.type === 'create_room') {
        if (boundRoomCode && boundPlayerId) {
          roomManager.leaveRoom(boundRoomCode, boundPlayerId);
        }
        const res = roomManager.createRoom({
          name: msg.name,
          avatar: msg.avatar,
          sessionId: msg.sessionId,
          preferredTag: msg.preferredTag,
          isPublic: Boolean(msg.isPublic),
          autoMatch: Boolean(msg.autoMatch),
          roomTitle: msg.roomTitle,
          maxPlayers: msg.maxPlayers,
          ws,
        });
        if (!res.ok) {
          sendError(res.error);
          return;
        }
        boundRoomCode = res.room.code;
        boundPlayerId = res.playerId;
        return;
      }

      if (msg.type === 'join_room') {
        if (boundRoomCode && boundPlayerId && boundRoomCode !== (msg.roomCode || '').trim().toUpperCase()) {
          roomManager.leaveRoom(boundRoomCode, boundPlayerId);
        }
        const res = roomManager.joinRoom({
          roomCode: msg.roomCode,
          name: msg.name,
          avatar: msg.avatar,
          sessionId: msg.sessionId,
          preferredTag: msg.preferredTag,
          ws,
        });
        if (!res.ok) {
          sendError(res.error);
          return;
        }
        boundRoomCode = res.room.code;
        boundPlayerId = res.playerId;
        return;
      }

      if (msg.type === 'leave_room') {
        if (boundRoomCode && boundPlayerId) {
          roomManager.leaveRoom(boundRoomCode, boundPlayerId);
          boundRoomCode = null;
          boundPlayerId = null;
        }
        return;
      }

      if (!boundRoomCode || !boundPlayerId) {
        sendError('Join or create a room first.');
        return;
      }

      const room = roomManager.getRoom(boundRoomCode);
      if (!room) {
        sendError('Room no longer exists.');
        boundRoomCode = null;
        boundPlayerId = null;
        return;
      }

      const res = roomManager.handleGameMessage(room, boundPlayerId, msg);
      if (!res.ok && res.error) {
        sendError(res.error);
      }
    });

    ws.on('close', () => {
      if (boundRoomCode && boundPlayerId) {
        roomManager.handleDisconnect(boundRoomCode, boundPlayerId, ws);
      }
    });
  });

  server.on('close', () => {
    clearInterval(heartbeatInterval);
    roomManager.destroy();
  });

  return { server, wss, roomManager };
}

// Start server when run directly
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createUnoServer();
  server.listen(port, host, () => {
    const lanIps = getLanIPv4Addresses();
    console.log(`\n🎴 LastCard! Online Server running (PC & Mobile Cross-Play)!`);
    console.log(`   PC Local:    http://localhost:${port}`);
    for (const ip of lanIps) {
      console.log(`   Same Wi-Fi:  http://${ip}:${port}`);
    }
    console.log(`   Health:      http://localhost:${port}/api/health\n`);
  });
}
