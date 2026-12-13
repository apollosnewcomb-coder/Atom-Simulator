// Atom Lab relay: serves the game page and passes messages between a host and the players who join their room.
// It does no physics. The host's browser runs the simulation; this only forwards.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PAGE = path.join(__dirname, 'public', 'index.html');
const MAX_GUESTS = 8, MAX_ROOMS = 200, MAX_MSG = 512 * 1024;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (url === '/' || url === '/index.html') {
    fs.readFile(PAGE, (err, buf) => {
      if (err) { res.writeHead(500); return res.end('Game page missing'); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(buf);
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found');
});

const wss = new WebSocketServer({ server, maxPayload: MAX_MSG, perMessageDeflate: false });
const rooms = new Map(); // code -> { host, guests: Map(gid -> ws), next }

function code() {
  for (let t = 0; t < 50; t++) {
    let c = ''; for (let i = 0; i < 4; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}
const send = (ws, o) => { try { if (ws.readyState === 1) ws.send(JSON.stringify(o)); } catch (e) {} };

function closeRoom(room) {
  rooms.delete(room.code);
  for (const g of room.guests.values()) { send(g, { op: 'closed' }); try { g.close(); } catch (e) {} }
  room.guests.clear();
}

wss.on('connection', ws => {
  ws.alive = true; ws.room = null; ws.gid = null; ws.isHost = false;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;

    if (m.op === 'host') {
      if (ws.room) return;
      if (rooms.size >= MAX_ROOMS) return send(ws, { op: 'error', msg: 'The server is full. Try again in a minute.' });
      const c = code(); if (!c) return send(ws, { op: 'error', msg: 'Could not make a room.' });
      const room = { code: c, host: ws, guests: new Map(), next: 1 };
      rooms.set(c, room); ws.room = room; ws.isHost = true;
      return send(ws, { op: 'hosted', room: c });
    }
    if (m.op === 'join') {
      if (ws.room) return;
      const room = rooms.get(String(m.room || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
      if (!room) return send(ws, { op: 'error', msg: 'No game with that code. Check it and try again.' });
      if (room.guests.size >= MAX_GUESTS) return send(ws, { op: 'error', msg: 'That game is full.' });
      const gid = room.next++;
      room.guests.set(gid, ws); ws.room = room; ws.gid = gid;
      send(ws, { op: 'joined' });
      return send(room.host, { op: 'join', gid });
    }
    if (m.op === 'msg' && ws.room && typeof m.d === 'string') {
      if (ws.isHost) { // host -> one guest
        const g = ws.room.guests.get(m.gid); if (g) send(g, { op: 'msg', d: m.d });
      } else { // guest -> host
        send(ws.room.host, { op: 'msg', gid: ws.gid, d: m.d });
      }
      return;
    }
    if (m.op === 'kick' && ws.isHost && ws.room) {
      const g = ws.room.guests.get(m.gid); if (g) { ws.room.guests.delete(m.gid); send(g, { op: 'closed' }); try { g.close(); } catch (e) {} }
    }
  });

  ws.on('close', () => {
    const room = ws.room; if (!room) return;
    if (ws.isHost) closeRoom(room);
    else if (room.guests.delete(ws.gid)) send(room.host, { op: 'leave', gid: ws.gid });
  });
  ws.on('error', () => {});
});

// Keeps connections alive through hosting proxies and drops dead ones.
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { try { ws.terminate(); } catch (e) {} continue; } ws.alive = false; try { ws.ping(); } catch (e) {} }
}, 25000);

server.listen(PORT, () => console.log('Atom Lab relay on port ' + PORT));
