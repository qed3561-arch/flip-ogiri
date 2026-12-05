const $ = (id) => document.getElementById(id);

const SUPABASE_URL = "https://gqngeeffvnocanntggay.supabase.co";
const SUPABASE_KEY = "sb_publishable_6lkdilPsogqDf4fxEkKhHg_VWWdeXbz";

let supabaseClient, user = null, room = null, me = null;
let players = [], answers = [], games = [], gameScores = [], channel = null;
let timerInterval = null, currentFlip = -1, endAt = null, lastPublishedIds = "";

function say(id, text){ $(id).textContent = text || ""; }
function show(id){ $(id).classList.remove("hidden"); }
function hide(id){ $(id).classList.add("hidden"); }
function setConnection(text){ $("connection").textContent = text; }
function escapeHtml(value){
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  }[c]));
}
function makeCode(){ return Math.random().toString(36).slice(2,8).toUpperCase(); }
function timeText(seconds){
  seconds = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(seconds/60)).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`;
}
function getSeconds(minId, secId){
  const minutes = Number($(minId).value);
  const seconds = Number($(secId).value);
  if(!Number.isInteger(minutes) || !Number.isInteger(seconds) || minutes < 0 || seconds < 0 || seconds > 59 || minutes > 1440){
    throw new Error("時間は0分〜1440分、秒は0〜59で入力してください。");
  }
  const total = minutes * 60 + seconds;
  if(total < 1 || total > 86400) throw new Error("制限時間は1秒以上、24時間以内にしてください。");
  return total;
}
function currentGame(){ return games.find(g => g.id === room?.current_game_id) || null; }

async function connect(){
  if(!supabaseClient) supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  const {data,error} = await supabaseClient.auth.getSession();
  if(error) throw error;
  if(data.session) user = data.session.user;
  else {
    const result = await supabaseClient.auth.signInAnonymously();
    if(result.error) throw result.error;
    user = result.data.user;
  }
  setConnection("接続済み");
}

async function refreshRoom(){
  if(!room) return;
  const [p,a,r,g] = await Promise.all([
    supabaseClient.from("players").select("*").eq("room_id",room.id).order("joined_at"),
    supabaseClient.from("answers").select("*").eq("room_id",room.id).order("created_at"),
    supabaseClient.from("rooms").select("*").eq("id",room.id).single(),
    supabaseClient.from("games").select("*").eq("room_id",room.id).order("round_no")
  ]);
  for(const result of [p,a,r,g]) if(result.error) throw result.error;
  players = p.data || [];
  answers = a.data || [];
  room = r.data;
  games = g.data || [];
  me = players.find(player => player.user_id === user.id) || null;
  if(!me) throw new Error("参加者情報が見つかりません。ルームに入り直してください。");

  const gameIds = games.map(game => game.id);
  if(gameIds.length){
    const scoresResult = await supabaseClient.from("game_scores").select("*").in("game_id",gameIds);
    if(scoresResult.error) throw scoresResult.error;
    gameScores = scoresResult.data || [];
  }else gameScores = [];

  renderAll();
}

function renderAll(){
  renderPlayers();
  renderScores();
  renderHistory();
  renderRoomState();
  renderAnswers();
}

function renderPlayers(){
  $("roomCode").textContent = room.code;
  $("playerCount").textContent = players.length;
  $("playerList").innerHTML = players.map(p =>
    `<span class="player">${escapeHtml(p.nickname)} ${p.is_host ? "👑" : ""}</span>`
  ).join("");
  $("hostLabel").textContent = room.host_id === user.id ? "あなたは司会者です" : "参加者";
  if(room.host_id === user.id) show("hostLobbyControls"); else hide("hostLobbyControls");
}

function tiedRanking(items, valueKey){
  const sorted = [...items].sort((a,b) => Number(b[valueKey] || 0) - Number(a[valueKey] || 0));
  let previous = null, rank = 0;
  return sorted.map((item,index) => {
    const value = Number(item[valueKey] || 0);
    if(value !== previous) rank = index + 1;
    previous = value;
    return {...item, displayRank:rank};
  });
}

function scoreMarkup(items, hostControls){
  return tiedRanking(items,"cushions").map(p =>
    `<div class="scoreitem"><span>${p.displayRank}位　${escapeHtml(p.nickname || p.nickname_snapshot)}</span><span><strong>座布団 ${Number(p.cushions)||0}枚</strong>${hostControls ? ` <button class="secondary" data-score="${p.id}" data-delta="1">＋</button><button class="secondary" data-score="${p.id}" data-delta="-1">－</button>` : ""}</span></div>`
  ).join("") || '<p class="muted small">まだ参加者がいません。</p>';
}

function renderScores(){
  const host = room.host_id === user.id;
  $("scoreList").innerHTML = scoreMarkup(players,host);
  $("lobbyScoreList").innerHTML = scoreMarkup(players,false);
  document.querySelectorAll("[data-score]").forEach(button => {
    button.onclick = () => runAction(() => changeScore(button.dataset.score,Number(button.dataset.delta)));
  });
  if(host && room.status === "playing") show("hostGameControls"); else hide("hostGameControls");
}

function renderHistory(){
  const finished = games.filter(g => g.status === "finished").slice().reverse();
  $("historyList").innerHTML = finished.map(g =>
    `<button class="historyitem" data-history="${g.id}"><span>第${g.round_no}回　${escapeHtml(g.prompt)}</span><span>履歴を見る →</span></button>`
  ).join("") || '<p class="muted small">終了したラウンドはまだありません。</p>';
  document.querySelectorAll("[data-history]").forEach(button => {
    button.onclick = () => runAction(() => openArchive(button.dataset.history));
  });
}

function renderRoomState(){
  if(timerInterval){ clearInterval(timerInterval); timerInterval = null; }
  if(room.status === "playing" && currentGame()?.status === "playing"){
    hide("setup"); hide("lobby"); hide("archive"); show("game");
    $("gamePrompt").textContent = currentGame().prompt || room.prompt || "お題";
    $("roundLabel").textContent = `第${currentGame().round_no}回`;
    startTimer();
  }else{
    hide("setup"); hide("game"); hide("archive"); show("lobby");
  }
}

function renderAnswers(){
  const game = currentGame();
  const roundAnswers = answers.filter(a => !game || a.game_id === game.id);
  const published = roundAnswers.filter(a => a.published).sort((a,b) =>
    new Date(a.published_at || a.created_at) - new Date(b.published_at || b.created_at)
  );
  const ids = published.map(a=>a.id).join(",");
  if(ids !== lastPublishedIds && published.length > 0) currentFlip = published.length - 1;
  lastPublishedIds = ids;
  $("publishedCount").textContent = `公開 ${published.length}枚`;
  if(published.length && currentFlip < 0) currentFlip = published.length - 1;
  currentFlip = Math.max(0,Math.min(currentFlip,published.length-1));
  const answer = published[currentFlip];

  if(answer){
    $("flipDisplay").classList.remove("empty");
    $("flipDisplay").innerHTML = `<span class="flip-label">FLIP BOARD</span><p>${escapeHtml(answer.body)}</p>`;
    const author = players.find(p=>p.id===answer.player_id);
    $("flipAuthor").textContent = author ? `回答者：${author.nickname}` : "";
  }else{
    $("flipDisplay").classList.add("empty");
    $("flipDisplay").innerHTML = '<span class="flip-label">FLIP BOARD</span><p>公開されたフリップは<br>ここに表示されます</p><small>回答者が公開ボタンを押すと全員に表示されます</small>';
    $("flipAuthor").textContent = "";
  }
  $("flipPosition").textContent = published.length ? `${currentFlip+1} / ${published.length}` : "0 / 0";
  $("prevFlip").disabled = currentFlip <= 0;
  $("nextFlip").disabled = currentFlip >= published.length-1;

  const mine = roundAnswers.filter(a => me && a.player_id === me.id);
  $("myAnswers").innerHTML = mine.map(a =>
    `<div class="answeritem"><span>${escapeHtml(a.body)}</span><small>${a.published ? "公開済み" : "未公開"}</small>${!a.published && room.status==="playing" ? `<button class="secondary" data-publish="${a.id}">公開</button>` : ""}</div>`
  ).join("");
  document.querySelectorAll("[data-publish]").forEach(button => {
    button.onclick = () => runAction(() => publishAnswer(button.dataset.publish));
  });
  const accepting = room.status === "playing" && !!game && game.status === "playing" && (!room.ends_at || Date.now() < new Date(room.ends_at).getTime());
  $("answerInput").disabled = !accepting;
  $("submitAnswer").disabled = !accepting;
}

function startTimer(){
  if(timerInterval) clearInterval(timerInterval);
  endAt = room.ends_at ? new Date(room.ends_at).getTime() : null;
  const tick = () => {
    const left = endAt ? Math.ceil((endAt-Date.now())/1000) : 0;
    $("timer").textContent = timeText(left);
    if(left <= 0){
      $("timer").textContent = "終了";
      $("answerInput").disabled = true;
      $("submitAnswer").disabled = true;
    }
  };
  tick();
  timerInterval = setInterval(tick,500);
}

async function subscribe(){
  if(channel) await supabaseClient.removeChannel(channel);
  channel = supabaseClient.channel("flip-ogiri-"+room.id)
    .on("postgres_changes",{event:"*",schema:"public",table:"players",filter:`room_id=eq.${room.id}`},()=>refreshRoom().catch(showError))
    .on("postgres_changes",{event:"*",schema:"public",table:"answers",filter:`room_id=eq.${room.id}`},()=>refreshRoom().catch(showError))
    .on("postgres_changes",{event:"*",schema:"public",table:"rooms",filter:`id=eq.${room.id}`},()=>refreshRoom().catch(showError))
    .on("postgres_changes",{event:"*",schema:"public",table:"games",filter:`room_id=eq.${room.id}`},()=>refreshRoom().catch(showError))
    .subscribe(status => { if(status === "SUBSCRIBED") setConnection("リアルタイム同期中"); });
}

async function enterRoom(foundRoom){
  room = foundRoom;
  const {data:existing,error:existingError} = await supabaseClient.from("players")
    .select("*").eq("room_id",room.id).eq("user_id",user.id).maybeSingle();
  if(existingError) throw existingError;
  if(!existing){
    const nickname = $("nickname").value.trim().slice(0,16);
    if(!nickname) throw new Error("ニックネームを入力してください。");
    const {error} = await supabaseClient.from("players").insert({
      room_id:room.id,user_id:user.id,nickname,is_host:room.host_id===user.id
    });
    if(error) throw error;
  }
  await refreshRoom();
  await subscribe();
}

async function createRoom(){
  await connect();
  const nickname = $("nickname").value.trim();
  if(!nickname) throw new Error("ニックネームを入力してください。");
  const {data,error} = await supabaseClient.from("rooms").insert({
    code:makeCode(),host_id:user.id,status:"lobby"
  }).select().single();
  if(error) throw error;
  await enterRoom(data);
}

async function joinRoom(){
  await connect();
  const code = $("roomCodeInput").value.trim().toUpperCase();
  if(!code) throw new Error("ルームコードを入力してください。");
  const {data,error} = await supabaseClient.from("rooms").select("*").eq("code",code).single();
  if(error) throw new Error("ルームが見つかりません。コードを確認してください。");
  await enterRoom(data);
}

async function startGame(){
  if(room.host_id !== user.id) throw new Error("司会者だけが開始できます。");
  const prompt = $("promptInput").value.trim();
  if(!prompt) throw new Error("お題を入力してください。");
  const seconds = getSeconds("durationMinutes","durationSeconds");
  const {data,error} = await supabaseClient.rpc("host_start_game",{
    p_room_id:room.id,p_prompt:prompt,p_duration_seconds:seconds,p_reset_scores:$("resetScores").checked
  });
  if(error) throw error;
  $("resetScores").checked = false;
  await refreshRoom();
  say("gameMessage","新しいラウンドを開始しました。");
}

async function submitAnswer(){
  const game = currentGame();
  if(!game || room.status !== "playing" || (endAt && Date.now() > endAt)) throw new Error("現在は回答を受け付けていません。");
  const body = $("answerInput").value.trim();
  if(!body) throw new Error("回答を入力してください。");
  const {error} = await supabaseClient.from("answers").insert({
    room_id:room.id,game_id:game.id,player_id:me.id,body,published:false
  });
  if(error) throw error;
  $("answerInput").value = "";
  say("gameMessage","回答を保存しました。公開するタイミングを選んでください。");
  await refreshRoom();
}

async function publishAnswer(answerId){
  if(endAt && Date.now() > endAt) throw new Error("公開時間が終了しました。");
  const {error} = await supabaseClient.rpc("publish_own_answer",{p_answer_id:answerId});
  if(error) throw error;
  currentFlip = 999999;
  await refreshRoom();
}

async function changeScore(playerId,delta){
  if(room.host_id !== user.id) throw new Error("司会者だけが変更できます。");
  const {error} = await supabaseClient.rpc("host_change_score",{p_player_id:playerId,p_delta:delta});
  if(error) throw error;
  await refreshRoom();
}

async function finishGame(){
  if(room.host_id !== user.id) throw new Error("司会者だけが終了できます。");
  const {error} = await supabaseClient.rpc("host_finish_game",{p_room_id:room.id});
  if(error) throw error;
  await refreshRoom();
  say("lobbyMessage","ラウンドを終了しました。次のお題を設定できます。");
}

async function setTime(){
  if(room.host_id !== user.id) throw new Error("司会者だけが変更できます。");
  const seconds = getSeconds("changeMinutes","changeSeconds");
  const {error} = await supabaseClient.rpc("host_set_time",{p_room_id:room.id,p_duration_seconds:seconds});
  if(error) throw error;
  await refreshRoom();
  say("gameMessage","残り時間を変更しました。");
}

async function openArchive(gameId){
  const game = games.find(g=>g.id===gameId);
  if(!game) throw new Error("ラウンドが見つかりません。");
  const roundAnswers = answers.filter(a=>a.game_id===gameId && a.published)
    .sort((a,b)=>new Date(a.published_at || a.created_at)-new Date(b.published_at || b.created_at));
  const scores = gameScores.filter(s=>s.game_id===gameId)
    .sort((a,b)=>Number(a.rank)-Number(b.rank));
  $("archiveTitle").textContent = `第${game.round_no}回：${game.prompt}`;
  $("archiveAnswers").innerHTML = roundAnswers.map(a=>{
    const author = players.find(p=>p.id===a.player_id);
    return `<div class="archiveanswer">${escapeHtml(a.body)}<small>回答者：${escapeHtml(author?.nickname || "退室した参加者")}</small></div>`;
  }).join("") || '<p class="muted small">公開された回答はありません。</p>';
  $("archiveScores").innerHTML = scores.map(s=>
    `<div class="scoreitem"><span>${s.rank}位　${escapeHtml(s.nickname_snapshot)}</span><strong>座布団 ${s.cushions}枚</strong></div>`
  ).join("") || '<p class="muted small">保存されたランキングはありません。</p>';
  hide("lobby"); hide("game"); show("archive");
}

async function leaveRoom(){
  if(channel){ await supabaseClient.removeChannel(channel); channel = null; }
  if(timerInterval){ clearInterval(timerInterval); timerInterval = null; }
  room = null; me = null; players = []; answers = []; games = []; gameScores = [];
  lastPublishedIds = ""; currentFlip = -1;
  hide("lobby"); hide("game"); hide("archive"); show("setup");
  setConnection("接続済み");
}
function showError(error){
  const message = error?.message || String(error);
  say(room ? (room.status==="playing" ? "gameMessage" : "lobbyMessage") : "setupMessage",message);
  console.error(error);
}
async function runAction(action){
  say("setupMessage",""); say("lobbyMessage",""); say("gameMessage","");
  try{ await action(); }catch(error){ showError(error); }
}

$("createRoom").addEventListener("click",()=>runAction(createRoom));
$("joinRoom").addEventListener("click",()=>runAction(joinRoom));
$("startGame").addEventListener("click",()=>runAction(startGame));
$("submitAnswer").addEventListener("click",()=>runAction(submitAnswer));
$("finishGame").addEventListener("click",()=>runAction(finishGame));
$("setTime").addEventListener("click",()=>runAction(setTime));
$("leaveRoom").addEventListener("click",()=>runAction(leaveRoom));
$("backToLobby").addEventListener("click",()=>{ hide("archive"); show("lobby"); });
$("copyCode").addEventListener("click",async()=>{
  try{ await navigator.clipboard.writeText(room.code); $("copyCode").textContent="コピーしました"; }
  catch{ say("lobbyMessage","コードをコピーできませんでした。表示されているコードを手動で共有してください。"); }
});
$("prevFlip").addEventListener("click",()=>{ currentFlip--; renderAnswers(); });
$("nextFlip").addEventListener("click",()=>{ currentFlip++; renderAnswers(); });

connect().catch(error=>{
  setConnection("接続エラー");
  say("setupMessage",error.message || String(error));
});