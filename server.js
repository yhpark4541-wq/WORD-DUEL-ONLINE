require("dotenv").config();
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.URIMALSAM_API_KEY || "";

app.use(express.static("public"));
app.get("/api/status", (req, res) => {
  res.json({ dictionaryReady: Boolean(API_KEY), message: API_KEY ? "우리말샘 API 연결 설정됨" : "우리말샘 인증키 설정 필요" });
});

const rooms = new Map();
const wordCache = new Map();
const syllableCache = new Map();

function roomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  do {
    code = Array.from({length: 5}, () => chars[Math.floor(Math.random()*chars.length)]).join("");
  } while (rooms.has(code));
  return code;
}
function cleanName(value) {
  return String(value || "").trim().replace(/[<>]/g, "").slice(0, 12);
}
function emitRoom(room) {
  const players = room.players.map((p, i) => ({name:p.name, score:room.scores[i], ready:true}));
  io.to(room.code).emit("roomState", {
    code:room.code, players, status:room.status, mode:room.mode,
    turn:room.turn, current:room.current, remaining:room.remaining,
    duration:room.duration, used:room.used, drawRequests:room.drawRequests
  });
}
function stopClock(room) {
  if (room.clock) clearInterval(room.clock);
  room.clock = null;
}
function finish(room, winner, reason) {
  if (room.status !== "playing") return;
  stopClock(room);
  room.status = "finished";
  io.to(room.code).emit("gameOver", {
    winner: winner === -1 ? -1 : winner,
    winnerName: winner < 0 ? "" : room.players[winner]?.name || "",
    reason,
    scores: room.scores,
    players: room.players.map(p=>p.name)
  });
  emitRoom(room);
}
function startClock(room) {
  stopClock(room);
  room.remaining = room.duration;
  room.clock = setInterval(() => {
    if (room.status !== "playing") return;
    room.remaining -= 1;
    io.to(room.code).emit("timer", {remaining:room.remaining});
    if (room.remaining <= 0) finish(room, 1-room.turn, "시간 초과");
  }, 1000);
}
function startGame(room) {
  if (room.players.length !== 2 || room.status === "playing") return;
  room.status = "playing";
  room.turn = Math.random() < .5 ? 0 : 1;
  room.duration = room.mode === "일반전" ? 60 : 25;
  room.remaining = room.duration;
  room.current = ["가","나","다","라","마","바","사","아","자","하","고","도","부","수","정","한","대","전"][Math.floor(Math.random()*18)];
  room.used = [];
  room.scores = [0,0];
  room.drawRequests = [false,false];
  io.to(room.code).emit("gameStarted", {first:room.turn, current:room.current, duration:room.duration});
  emitRoom(room);
  startClock(room);
}
function getItems(data) {
  let items = data?.channel?.item || [];
  if (!Array.isArray(items)) items = [items];
  return items.filter(Boolean);
}
async function searchWord(word) {
  if (!API_KEY) throw new Error("서버에 우리말샘 인증키가 설정되지 않았어.");
  if (wordCache.has(word)) return wordCache.get(word);
  const params = new URLSearchParams({
    key:API_KEY, q:word, req_type:"json", advanced:"y",
    target:"1", method:"exact", type1:"all", type3:"all", type4:"all", num:"100"
  });
  const response = await fetch("https://opendict.korean.go.kr/api/search?" + params.toString());
  if (!response.ok) throw new Error("우리말샘 API 응답 오류");
  const data = await response.json();
  if (data?.error) throw new Error(data.error.message || "우리말샘 API 오류");
  const found = getItems(data).some(item => String(item.word || "").trim() === word);
  wordCache.set(word, found);
  if (wordCache.size > 5000) wordCache.delete(wordCache.keys().next().value);
  return found;
}
async function hasContinuation(last, submittedWord) {
  if (!API_KEY) throw new Error("우리말샘 인증키가 설정되지 않았어.");
  const cacheKey = last;
  let items;
  if (syllableCache.has(cacheKey)) {
    items = syllableCache.get(cacheKey);
  } else {
    const params = new URLSearchParams({
      key:API_KEY, q:last, req_type:"json", advanced:"y",
      target:"1", method:"start", type1:"all", type3:"all", type4:"all", num:"100"
    });
    const response = await fetch("https://opendict.korean.go.kr/api/search?" + params.toString());
    if (!response.ok) throw new Error("우리말샘 API 응답 오류");
    const data = await response.json();
    if (data?.error) throw new Error(data.error.message || "우리말샘 API 오류");
    items = getItems(data).map(item=>String(item.word || "").trim()).filter(Boolean);
    syllableCache.set(cacheKey, items);
    if (syllableCache.size > 500) syllableCache.delete(syllableCache.keys().next().value);
  }
  return items.some(candidate => candidate !== submittedWord && candidate.startsWith(last));
}

io.on("connection", socket => {
  socket.on("createRoom", ({name, mode}, callback) => {
    const playerName = cleanName(name);
    if (!playerName) return callback?.({ok:false, message:"닉네임을 입력해 줘."});
    const code = roomCode();
    const room = {
      code, mode: mode === "스피드전" || mode === "랭크전" ? mode : "일반전",
      players:[{id:socket.id,name:playerName}], status:"waiting",
      turn:0,current:"",remaining:0,duration:60,used:[],scores:[0,0],
      drawRequests:[false,false],clock:null
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.playerIndex = 0;
    callback?.({ok:true, code});
    emitRoom(room);
  });

  socket.on("joinRoom", ({name, code}, callback) => {
    const playerName = cleanName(name);
    const roomCodeInput = String(code || "").trim().toUpperCase();
    const room = rooms.get(roomCodeInput);
    if (!playerName) return callback?.({ok:false, message:"닉네임을 입력해 줘."});
    if (!room) return callback?.({ok:false, message:"방을 찾을 수 없어. 방 코드를 확인해 줘."});
    if (room.players.length >= 2 || room.status !== "waiting") return callback?.({ok:false, message:"이미 시작했거나 인원이 가득 찬 방이야."});
    room.players.push({id:socket.id,name:playerName});
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.data.playerIndex = 1;
    callback?.({ok:true, code:room.code});
    emitRoom(room);
    startGame(room);
  });

  socket.on("startGame", callback => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return callback?.({ok:false,message:"방 정보가 없어."});
    if (room.players[0]?.id !== socket.id) return callback?.({ok:false,message:"방장만 시작할 수 있어."});
    if (room.players.length !== 2) return callback?.({ok:false,message:"상대가 입장할 때까지 기다려 줘."});
    startGame(room);
    callback?.({ok:true});
  });

  socket.on("submitWord", async ({word}, callback) => {
    const room = rooms.get(socket.data.roomCode);
    const index = socket.data.playerIndex;
    if (!room || room.status !== "playing") return callback?.({ok:false,message:"진행 중인 경기가 아니야."});
    if (index !== room.turn) return callback?.({ok:false,message:"상대방 차례야."});
    const value = String(word || "").trim().replace(/\s/g,"");
    if (!/^[가-힣]+$/.test(value)) return callback?.({ok:false,message:"한글로 된 단어를 입력해 줘."});
    if (room.used.includes(value)) return callback?.({ok:false,message:"이미 사용한 단어야."});
    if (!value.startsWith(room.current)) return callback?.({ok:false,message:`'${room.current}'으로 시작해야 해.`});
    try {
      const valid = await searchWord(value);
      if (!valid) return callback?.({ok:false,message:"우리말샘에서 표제어를 찾지 못했어."});
      if (room.used.length === 0) {
        const continuation = await hasContinuation(value.slice(-1), value);
        if (!continuation) return callback?.({ok:false,message:"첫 단어에는 한방단어를 사용할 수 없어."});
      }
      if (room.status !== "playing" || index !== room.turn) return callback?.({ok:false,message:"턴이 변경됐어. 다시 확인해 줘."});
      room.used.push(value);
      room.scores[index] += 1;
      room.current = value.slice(-1);
      room.turn = 1 - room.turn;
      room.drawRequests = [false,false];
      io.to(room.code).emit("wordAccepted", {word:value, player:index, current:room.current, turn:room.turn, scores:room.scores, used:room.used});
      startClock(room);
      emitRoom(room);
      callback?.({ok:true});
    } catch (error) {
      callback?.({ok:false,message:error.message || "사전 확인 중 오류가 발생했어."});
    }
  });

  socket.on("requestDraw", callback => {
    const room = rooms.get(socket.data.roomCode);
    const index = socket.data.playerIndex;
    if (!room || room.status !== "playing") return;
    room.drawRequests[index] = true;
    if (room.drawRequests[0] && room.drawRequests[1]) {
      finish(room, -1, "두 플레이어가 무승부에 동의했어.");
    } else {
      io.to(room.code).emit("drawRequested", {player:index, name:room.players[index].name});
      room.turn = 1-index;
      room.remaining = room.duration;
      emitRoom(room);
      startClock(room);
    }
    callback?.({ok:true});
  });

  socket.on("giveUp", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.status !== "playing") return;
    finish(room, 1-socket.data.playerIndex, "상대 플레이어 기권");
  });

  socket.on("leaveRoom", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    socket.leave(code);
    if (room.status === "playing") finish(room, 1-socket.data.playerIndex, "상대 플레이어가 나갔어.");
    room.players = room.players.filter(p=>p.id !== socket.id);
    socket.data.roomCode = null;
    if (room.players.length === 0) {
      stopClock(room);
      rooms.delete(code);
    } else if (room.status === "waiting") {
      emitRoom(room);
    }
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    if (room.status === "playing") finish(room, 1-socket.data.playerIndex, "상대 플레이어 연결이 끊겼어.");
    room.players = room.players.filter(p=>p.id !== socket.id);
    if (room.players.length === 0) {
      stopClock(room);
      rooms.delete(code);
    } else if (room.status === "waiting") emitRoom(room);
  });
});

server.listen(PORT, () => console.log(`WORD DUEL running on ${PORT}`));
