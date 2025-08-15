#!/usr/bin/env node
/**
 * Imposter – Ein-Datei-Version
 * Voraussetzungen: Nur Node.js. Beim ersten Start installiert dieses Skript
 * automatisch die nötigen Pakete (express, socket.io) mit npm.
 */

const { execSync } = require('child_process');
const { randomBytes } = require('crypto');

function hasModule(name) {
  try { require.resolve(name); return true; } catch { return false; }
}

function ensureDependencies() {
  const needed = ['express', 'socket.io'];
  const missing = needed.filter(m => !hasModule(m));
  if (missing.length) {
    console.log('\n>> Installiere fehlende Pakete mit npm:', missing.join(', '), '\n');
    execSync('npm init -y', { stdio: 'ignore' }); // falls noch keine package.json existiert
    execSync(`npm install ${missing.join(' ')}`, { stdio: 'inherit' });
    console.log('\n>> Pakete installiert. Starte Server …\n');
  }
}
ensureDependencies();

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

// ------------------------ Server-/Spieldaten ------------------------
const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const games = Object.create(null); // code -> game

const WORDS = [
  'Flugzeug','Banane','Hamster','Auto','Pizza','Computer','Schule','Berge','Kaffee','Schokolade',
  'Gitarre','Wolke','Regenbogen','Zahnarzt','Feuerwehr','Känguru','Rakete','Strand','Buch','Telefon',
  'Lampe','Fenster','Drache','Eiscreme','Schneemann','Pinguin','Zug','Stadt','Kuchen','Museum'
];

function code4() { return randomBytes(2).toString('hex').toUpperCase(); }

// ------------------------ Routen ------------------------
app.get('/', (_req, res) => {
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(indexHtml());
});

// ------------------------ Socket-Logik ------------------------
io.on('connection', (socket) => {
  // Neues Spiel erzeugen
  socket.on('createGame', (name, cb) => {
    if (!name || !String(name).trim()) return cb?.({ error: 'Bitte Namen eingeben.' });
    const code = code4();
    const game = {
      code,
      ownerId: socket.id,
      players: [{ id: socket.id, name: String(name).trim() }],
      started: false,
      word: null,
      imposterId: null,
      order: []
    };
    games[code] = game;
    socket.join(code);
    cb?.({ code, players: game.players, ownerId: game.ownerId });
    io.to(code).emit('lobbyUpdate', gamePublic(game));
  });

  // Spiel beitreten
  socket.on('joinGame', (code, name, cb) => {
    code = String(code || '').toUpperCase().trim();
    const game = games[code];
    if (!game) return cb?.({ error: 'Spiel nicht gefunden.' });
    if (game.started) return cb?.({ error: 'Spiel läuft bereits.' });
    if (!name || !String(name).trim()) return cb?.({ error: 'Bitte Namen eingeben.' });

    // Namen ggf. eindeutiger machen
    let finalName = String(name).trim();
    const base = finalName; let n = 2;
    while (game.players.some(p => p.name === finalName)) finalName = base + ' ' + (n++);

    game.players.push({ id: socket.id, name: finalName });
    socket.join(code);
    cb?.({ code, players: game.players, ownerId: game.ownerId });
    io.to(code).emit('lobbyUpdate', gamePublic(game));
  });

  // Spiel starten (nur Owner, min 3 Spieler)
  socket.on('startGame', (code) => {
    code = String(code || '').toUpperCase().trim();
    const game = games[code];
    if (!game) return;
    if (socket.id !== game.ownerId) return;
    if (game.players.length < 3) return;
    if (game.started) return;

    game.started = true;
    game.order = [...game.players].sort(() => Math.random() - 0.5).map(p => p.id);
    game.word = WORDS[Math.floor(Math.random() * WORDS.length)];
    game.imposterId = game.players[Math.floor(Math.random() * game.players.length)].id;

    io.to(code).emit('drawingWord', { orderNames: game.order.map(id => nameById(game, id)) });

    setTimeout(() => {
      const perPlayer = game.players.map(p => ({ id: p.id, word: p.id === game.imposterId ? '?' : game.word }));
      io.to(code).emit('gameStarted', {
        orderNames: game.order.map(id => nameById(game, id)),
        perPlayer
      });
    }, 2000);
  });

  // Chat
  socket.on('chatMessage', (code, text) => {
    code = String(code || '').toUpperCase().trim();
    const game = games[code];
    if (!game) return;
    const player = game.players.find(p => p.id === socket.id);
    if (!player) return;
    const msg = String(text || '').slice(0, 300);
    if (!msg) return;
    io.to(code).emit('chatMessage', { name: player.name, text: msg });
  });

  // Imposter aufdecken (nur Owner)
  socket.on('revealImposter', (code) => {
    code = String(code || '').toUpperCase().trim();
    const game = games[code];
    if (!game) return;
    if (socket.id !== game.ownerId) return;
    io.to(code).emit('imposterRevealed', {
      imposterName: nameById(game, game.imposterId),
      word: game.word
    });
  });

  // Neue Runde (gleiches Spiel, gleicher Code – nur Owner)
  socket.on('newRound', (code) => {
    code = String(code || '').toUpperCase().trim();
    const game = games[code];
    if (!game) return;
    if (socket.id !== game.ownerId) return;
    game.started = false;
    game.word = null;
    game.imposterId = null;
    game.order = [];
    io.to(code).emit('roundReset', gamePublic(game));
  });

  // Aufräumen beim Disconnect
  socket.on('disconnect', () => {
    for (const code in games) {
      const game = games[code];
      const before = game.players.length;
      game.players = game.players.filter(p => p.id !== socket.id);
      if (game.ownerId === socket.id) game.ownerId = game.players[0]?.id || null;
      if (game.players.length === 0) {
        delete games[code];
      } else if (before !== game.players.length) {
        io.to(code).emit('lobbyUpdate', gamePublic(game));
      }
    }
  });
});

function nameById(game, id) {
  return game.players.find(p => p.id === id)?.name || '???';
}
function gamePublic(game) {
  return { code: game.code, ownerId: game.ownerId, players: game.players };
}

// ------------------------ Start ------------------------
server.listen(PORT, () => {
  console.log(`\nImposter läuft! Öffne: http://localhost:${PORT}\n`);
});

// ------------------------ Inline-HTML (UI) ------------------------
function indexHtml() {
  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Imposter – Ein Datei Spiel</title>
  <style>
    :root{--bg:#0f1220;--card:#171a2b;--muted:#a7b0d0;--text:#e8ecff;--accent:#7aa2ff;--accent2:#74f0c0;--danger:#ff6b6b;}
    *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial}
    .container{max-width:960px;margin:28px auto;padding:0 16px}
    .card{background:#121526;border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:16px;box-shadow:0 10px 30px rgba(0,0,0,.35)}
    .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
    .stack{display:grid;gap:12px}
    .subtitle{color:var(--muted)}
    .button{appearance:none;border:0;border-radius:12px;padding:11px 16px;font-weight:700;cursor:pointer;background:var(--accent);color:#0a0e1a;box-shadow:0 8px 18px rgba(122,162,255,.35)}
    .button.secondary{background:#2a2f49;color:var(--text);box-shadow:none}
    .button.danger{background:var(--danger);color:#220a0a}
    .button[disabled]{opacity:.45;filter:grayscale(.3);cursor:not-allowed}
    .input{width:100%;padding:11px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.1);background:#0b0e1b;color:var(--text)}
    .badge{display:inline-block;padding:4px 10px;border-radius:999px;background:#2a2f49}
    .list{list-style:none;margin:0;padding:0}
    .list li{padding:8px 0;border-bottom:1px dashed rgba(255,255,255,.08)}
    .chat{background:#0b0e1b;border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:12px;height:260px;overflow-y:auto}
    .order{background:#0b0e1b;border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:12px;max-height:260px;overflow-y:auto}
    .active{color:#86efac;font-weight:700}
    .drawbox{display:grid;place-items:center;height:120px;background:#0b0e1b;border:1px solid rgba(255,255,255,.08);border-radius:14px}
    .spinner{width:44px;height:44px;border:3px solid rgba(255,255,255,.15);border-top-color:var(--accent2);border-radius:50%;animation:spin 1s linear infinite;margin-bottom:8px}
    @keyframes spin{to{transform:rotate(360deg)}}
  </style>
</head>
<body>
  <div class="container">
    <header class="stack" style="text-align:center">
      <h1>Imposter</h1>
      <p class="subtitle">Sag ein passendes Wort – einer kennt das richtige nicht.</p>
    </header>
    <main id="view" class="card"></main>
    <footer style="text-align:center;margin-top:12px" class="subtitle"><small>Ein-Datei-Version – lokal im Browser</small></footer>
  </div>

  <script src="/socket.io/socket.io.js"></script>
  <script>
    const socket = io();
    let me = { id:null, name:null };
    let current = { code:null, ownerId:null, players:[] };
    let myWord = null;
    let orderNames = [];
    let msgCount = 0;

    const view = document.getElementById('view');
    const $ = (sel) => document.querySelector(sel);
    function render(html){ view.innerHTML = html; }
    function esc(s){ return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#039;"); }

    // Menüü
    function renderMenu(){
      render(
        '<div class="stack">'+
          '<div style="text-align:center"><p>Neues Spiel erstellen oder einem Spiel beitreten.</p></div>'+
          '<div class="row">'+
            '<button class="button" id="create">Neues Spiel</button>'+
            '<button class="button secondary" id="join">Spiel beitreten</button>'+
          '</div>'+
        '</div>'
      );
      document.getElementById('create').onclick = () => {
        const name = prompt('Dein Name:'); if(!name) return;
        socket.emit('createGame', name, (data) => {
          if(data && data.error) return alert(data.error);
          me.id = socket.id; me.name = name;
          current.code = data.code; current.ownerId = data.ownerId; current.players = data.players;
          renderLobby();
        });
      };
      document.getElementById('join').onclick = () => {
        const code = prompt('Spielcode:'); if(!code) return;
        const name = prompt('Dein Name:'); if(!name) return;
        socket.emit('joinGame', code, name, (data) => {
          if(data && data.error) return alert(data.error);
          me.id = socket.id; me.name = name;
          current.code = data.code; current.ownerId = data.ownerId; current.players = data.players;
          renderLobby();
        });
      };
    }

    function renderLobby(){
      const isOwner = current.ownerId === socket.id;
      const canStart = current.players.length >= 3;
      render(
        '<div class="stack">'+
          '<div class="row" style="justify-content:space-between">'+
            '<div><h2>Lobby <span class="badge">'+esc(current.code)+'</span></h2><p class="subtitle">Teile den Code mit deinen Freunden</p></div>'+
            '<div class="row">'+
              (isOwner ? '<button class="button" id="start" '+(canStart?'':'disabled')+'>Spiel starten</button>' : '')+
              '<button class="button secondary" id="back">Zurück</button>'+
            '</div>'+
          '</div>'+
          '<div class="card" style="padding:0">'+
            '<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px"><strong>Spieler ('+current.players.length+')</strong></div>'+
            '<hr style="border:none;border-top:1px solid rgba(255,255,255,.1)">'+
            '<ul class="list" style="padding:0 16px 16px 16px">'+
              current.players.map(p => '<li>'+esc(p.name)+(p.id===current.ownerId?' <span class="badge">Besitzer</span>':'')+'</li>').join('')+
            '</ul>'+
          '</div>'+
          '<p class="subtitle">Der Start-Button ist abgedunkelt, bis mindestens 3 Spieler da sind.</p>'+
        '</div>'
      );
      document.getElementById('back').onclick = () => location.reload();
      if (isOwner) document.getElementById('start').onclick = () => socket.emit('startGame', current.code);
    }

    function renderDrawing(){
      render(
        '<div class="stack">'+
          '<div class="row" style="justify-content:space-between;align-items:center">'+
            '<div><h2>Wort wird ausgelost</h2><p class="subtitle">Reihenfolge steht fest</p></div>'+
            '<span class="badge">'+esc(current.code)+'</span>'+
          '</div>'+
          '<div class="drawbox"><div class="stack" style="place-items:center">'+
            '<div class="spinner"></div>'+
            '<div id="roller" class="subtitle">… mischt Wörter</div>'+
          '</div></div>'+
          '<div class="stack"><strong>Reihenfolge:</strong><ul class="list" id="orderList"></ul></div>'+
        '</div>'
      );
      const list = document.getElementById('orderList');
      if (list) list.innerHTML = orderNames.map((n,i)=>'<li>'+(i+1)+'. '+esc(n)+'</li>').join('');
      const texts = ['… mischt Wörter','… wählt zufällig','… Trommelwirbel','… gleich geht’s los'];
      let i = 0;
      const roller = document.getElementById('roller');
      const t = setInterval(()=>{ if(roller){ roller.textContent = texts[i=(i+1)%texts.length]; } }, 350);
      // (Beim nächsten Rendern ersetzt – kein explizites clear nötig)
    }

    function renderGame(){
      const isOwner = current.ownerId === socket.id;
      const turnIdx = orderNames.length ? (msgCount % orderNames.length) : 0;
      render(
        '<div class="stack">'+
          '<div class="row" style="justify-content:space-between;align-items:center">'+
            '<div><h2>Runde läuft</h2><p class="subtitle">Dein Wort: <strong>'+esc(myWord)+'</strong></p></div>'+
            '<div class="row">'+
              (isOwner ? '<button class="button danger" id="reveal">Imposter aufdecken</button>' : '')+
              '<span class="badge">'+esc(current.code)+'</span>'+
            '</div>'+
          '</div>'+
          '<div class="row" style="align-items:flex-start">'+
            '<div style="flex:2" class="stack">'+
              '<div class="chat" id="chat"></div>'+
              '<div class="row"><input id="msg" class="input" placeholder="Schreibe dein Wort… (Enter)"><button class="button" id="send">Senden</button></div>'+
            '</div>'+
            '<div style="flex:1" class="stack">'+
              '<div class="order"><strong>Reihenfolge</strong><ul class="list" id="orderUl">'+
                orderNames.map((n,i)=>'<li class="'+(i===turnIdx?'active':'')+'">'+(i+1)+'. '+esc(n)+'</li>').join('')+
              '</ul></div>'+
              '<p class="subtitle">Hinweis: Reihenfolge ist sichtbar, aber nicht streng erzwungen.</p>'+
            '</div>'+
          '</div>'+
        '</div>'
      );
      if (isOwner) $('#reveal').onclick = () => socket.emit('revealImposter', current.code);
      const input = $('#msg'); const btn = $('#send');
      function send(){ const t = input.value.trim(); if(!t) return; socket.emit('chatMessage', current.code, t); input.value=''; }
      btn.onclick = send; input.onkeydown = (e)=>{ if(e.key==='Enter') send(); };
    }

    // Socket-Events
    socket.on('connect', () => renderMenu());

    socket.on('lobbyUpdate', (g) => {
      current.code = g.code; current.ownerId = g.ownerId; current.players = g.players || [];
      if (document.getElementById('start') || document.getElementById('create')) renderLobby();
    });

    socket.on('drawingWord', ({ orderNames:names }) => {
      orderNames = names || []; msgCount = 0; renderDrawing();
    });

    socket.on('gameStarted', ({ orderNames:names, perPlayer }) => {
      orderNames = names || [];
      const mine = perPlayer.find(x => x.id === socket.id);
      myWord = mine ? mine.word : '?';
      msgCount = 0;
      renderGame();
    });

    socket.on('chatMessage', (msg) => {
      const chat = document.getElementById('chat'); if(!chat) return;
      const atBottom = Math.abs(chat.scrollTop + chat.clientHeight - chat.scrollHeight) < 4;
      chat.innerHTML += '<p><strong>'+esc(msg.name)+':</strong> '+esc(msg.text)+'</p>';
      msgCount++;
      const lis = document.querySelectorAll('#orderUl li'); lis.forEach(li=>li.classList.remove('active'));
      if (orderNames.length) { const idx = msgCount % orderNames.length; const t = lis[idx]; if (t) t.classList.add('active'); }
      if (atBottom) chat.scrollTop = chat.scrollHeight;
    });

    socket.on('imposterRevealed', ({ imposterName, word }) => {
      const isOwner = current.ownerId === socket.id;
      render(
        '<div class="stack" style="text-align:center">'+
          '<h2>Imposter aufgedeckt!</h2>'+
          '<p>Der Imposter war: <strong>'+esc(imposterName)+'</strong></p>'+
          '<p>Geheimes Wort: <strong>'+esc(word)+'</strong></p>'+
          '<div class="row" style="justify-content:center">'+
            (isOwner ? '<button class="button" id="new">Neues Spiel</button>' : '')+
            '<button class="button secondary" id="lobby">Zur Lobby</button>'+
          '</div>'+
        '</div>'
      );
      if (isOwner) document.getElementById('new').onclick = () => socket.emit('newRound', current.code);
      document.getElementById('lobby').onclick = () => renderLobby();
    });

    socket.on('roundReset', (g) => {
      current.code = g.code; current.ownerId = g.ownerId; current.players = g.players || [];
      myWord = null; orderNames = []; msgCount = 0; renderLobby();
    });
  </script>
</body>
</html>`;
}
