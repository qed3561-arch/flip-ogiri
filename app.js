
const $ = (id) => document.getElementById(id);

let supabaseClient = null, user = null, room = null, me = null;
let players = [], answers = [], channel = null, timerInterval = null, currentFlip = -1;
let isHost = false, endAt = null, previousPublishedCount = 0;

function say(id, text){ $(id).textContent = text || ""; }
function show(id){ $(id).classList.remove("hidden"); }
function hide(id){ $(id).classList.add("hidden"); }

function config(){
  return {
    url: localStorage.getItem("ogiri_url") || "",
    key: localStorage.getItem("ogiri_key") || ""
  };
}

function setConnection(t){
  $("connection").textContent = t;
}

function escapeHtml(s){
  return String(s).replace(/[&<>"']/g,c=>({
    "&":"&amp;",
    "<":"&lt;",
    ">":"&gt;",
    '"':"&quot;",
    "'":"&#39;"
  }[c]));
}

// ルームコードを生成
function code(){
  return Math.random().toString(36).slice(2,8).toUpperCase();
}

function timeText(sec){
  sec = Math.max(0,sec);
  return `${String(Math.floor(sec/60)).padStart(2,"0")}:${String(sec%60).padStart(2,"0")}`;
}

// Supabase接続
async function connect(){
  const c = config();

  if(!c.url || !c.key){
    throw new Error("初回設定でSupabaseのURLとキーを保存してください。");
  }

  if(!supabaseClient){
    supabaseClient = window.supabase.createClient(c.url,c.key);
  }

  const {data,error} = await supabaseClient.auth.getSession();
  if(error) throw error;

  if(data.session){
    user = data.session.user;
  }else{
    const r = await supabaseClient.auth.signInAnonymously();
    if(r.error) throw r.error;
    user = r.data.user;
  }

  setConnection("接続済み");
}

// ルーム情報を更新
async function refreshRoom(){
  const [p,a,r] = await Promise.all([
    supabaseClient.from("players").select("*").eq("room_id",room.id).order("joined_at"),
    supabaseClient.from("answers").select("*").eq("room_id",room.id).order("published_at",{ascending:true}),
    supabaseClient.from("rooms").select("*").eq("id",room.id).single()
  ]);

  if(p.error) throw p.error;
  if(a.error) throw a.error;
  if(r.error) throw r.error;

  players = p.data;
  answers = a.data;
  room = r.data;

  me = players.find(x=>x.user_id===user.id);
  isHost = room.host_id===user.id;

  renderPlayers();
  renderAnswers();
  renderScores();
  renderControls();
  renderRoomState();
}

function renderPlayers(){
  $("playerCount").textContent = players.length;

  $("playerList").innerHTML = players.map(p=>
    `<span class="player">${escapeHtml(p.nickname)} ${p.is_host?"👑":""}</span>`
  ).join("");

  $("hostLabel").textContent = isHost?"あなたは司会者です":"参加者";
}

function renderControls(){
  if(isHost){
    show("hostLobbyControls");
    show("hostGameControls");
  }else{
    hide("hostLobbyControls");
    hide("hostGameControls");
  }
}

function renderRoomState(){
  $("roomCode").textContent = room.code;

  if(room.status==="lobby"){
    show("lobby");
    hide("game");
  }else{
    hide("lobby");
    show("game");
    $("gamePrompt").textContent = room.prompt||"お題";
    startTimer();
  }
}

function renderAnswers(){
  const published = answers.filter(a=>a.published);

  $("publishedCount").textContent = `公開 ${published.length}枚`;

  if(published.length > previousPublishedCount){
    currentFlip = published.length-1;
  }

  previousPublishedCount = published.length;

  if(published.length && currentFlip<0){
    currentFlip = published.length-1;
  }

  currentFlip = Math.min(currentFlip,published.length-1);

  const a = published[currentFlip];

  if(a){
    $("flipDisplay").classList.remove("empty");
    $("flipDisplay").innerHTML =
      `<span class="flip-label">FLIP BOARD</span><p>${escapeHtml(a.body)}</p>`;

    const author = players.find(p=>p.id===a.player_id);
    $("flipAuthor").textContent = author?`回答者：${author.nickname}`:"";
  }else{
    $("flipDisplay").classList.add("empty");
    $("flipDisplay").innerHTML =
      `<span class="flip-label">FLIP BOARD</span><p>公開されたフリップは<br>ここに表示されます</p><small>回答者が公開ボタンを押すと全員に表示されます</small>`;
    $("flipAuthor").textContent = "";
  }

  $("flipPosition").textContent =
    published.length?`${currentFlip+1} / ${published.length}`:"0 / 0";

  $("prevFlip").disabled = currentFlip<=0;
  $("nextFlip").disabled = currentFlip>=published.length-1;

  const mine = answers.filter(x=>me&&x.player_id===me.id);

  $("myAnswers").innerHTML = mine.map(a=>
    `<div class="answeritem"><span>${escapeHtml(a.body)}</span><small>${a.published?"公開済み":"未公開"}</small>${!a.published&&room.status==="playing"?`<button class="secondary" data-publish="${a.id}">公開</button>`:""}</div>`
  ).join("");

  document.querySelectorAll("[data-publish]").forEach(b=>
    b.addEventListener("click",()=>publishAnswer(b.dataset.publish))
  );
}

function renderScores(){
  const sorted = [...players].sort((a,b)=>b.cushions-a.cushions);

  $("scoreList").innerHTML = sorted.map((p,i)=>
    `<div class="scoreitem"><span>${i+1}. ${escapeHtml(p.nickname)}</span><span><strong>座布団 ${p.cushions}枚</strong>${isHost?` <button class="secondary" data-score="${p.id}" data-delta="1">＋</button><button class="secondary" data-score="${p.id}" data-delta="-1">－</button>`:""}</span></div>`
  ).join("");

  document.querySelectorAll("[data-score]").forEach(b=>
    b.addEventListener("click",()=>changeScore(b.dataset.score,Number(b.dataset.delta)))
  );
}

function startTimer(){
  if(timerInterval) clearInterval(timerInterval);

  endAt = room.ends_at?new Date(room.ends_at).getTime():null;

  const tick = ()=>{
    const left = endAt?Math.ceil((endAt-Date.now())/1000):0;

    $("timer").textContent = timeText(left);

    if(left<=0 && room.status==="playing"){
      $("timer").textContent = "終了";
      $("submitAnswer").disabled = true;
    }
  };

  tick();
  timerInterval = setInterval(tick,500);
}

// リアルタイム通信
async function subscribe(){
  if(channel) await supabaseClient.removeChannel(channel);

  channel = supabaseClient.channel("room-"+room.id)
    .on("postgres_changes",{
      event:"*",
      schema:"public",
      table:"players",
      filter:`room_id=eq.${room.id}`
    },()=>refreshRoom().catch(e=>say("gameMessage",e.message)))

    .on("postgres_changes",{
      event:"*",
      schema:"public",
      table:"answers",
      filter:`room_id=eq.${room.id}`
    },()=>refreshRoom().catch(e=>say("gameMessage",e.message)))

    .on("postgres_changes",{
      event:"*",
      schema:"public",
      table:"rooms",
      filter:`id=eq.${room.id}`
    },()=>refreshRoom().catch(e=>say("gameMessage",e.message)))

    .subscribe(s=>{
      if(s==="SUBSCRIBED") setConnection("リアルタイム同期中");
    });
}

// ルームに入る
async function enterRoom(foundRoom){
  room = foundRoom;

  const {data:existing,error:existingError} =
    await supabaseClient.from("players")
      .select("*")
      .eq("room_id",room.id)
      .eq("user_id",user.id)
      .maybeSingle();

  if(existingError) throw existingError;

  if(existing){
    me = existing;
  }else{
    const nickname = $("nickname").value.trim().slice(0,16);

    if(!nickname) throw new Error("ニックネームを入力してください。");

    const {data,error} = await supabaseClient.from("players")
      .insert({
        room_id:room.id,
        user_id:user.id,
        nickname,
        is_host:room.host_id===user.id
      })
      .select()
      .single();

    if(error) throw error;
    me = data;
  }

  await refreshRoom();
  await subscribe();
}

// ルーム作成
async function createRoom(){
  await connect();

  const nickname = $("nickname").value.trim();

  if(!nickname) throw new Error("ニックネームを入力してください。");

  const roomCode = code();

  const {data:r,error} = await supabaseClient.from("rooms")
    .insert({
      code:roomCode,
      host_id:user.id,
      status:"lobby"
    })
    .select()
    .single();

  if(error) throw error;

  await enterRoom(r);
}

// ルーム参加
async function joinRoom(){
  await connect();

  const c = $("roomCodeInput").value.trim().toUpperCase();

  if(!c) throw new Error("ルームコードを入力してください。");

  const {data,error} = await supabaseClient.from("rooms")
    .select("*")
    .eq("code",c)
    .single();

  if(error) throw new Error("ルームが見つかりません。コードを確認してください。");

  await enterRoom(data);
}

// ゲーム開始
async function startGame(){
  const prompt = $("promptInput").value.trim();

  if(!prompt) throw new Error("お題を入力してください。");

  const seconds = Number($("duration").value);

  const {error} = await supabaseClient.from("rooms")
    .update({
      prompt,
      status:"playing",
      ends_at:new Date(Date.now()+seconds*1000).toISOString()
    })
    .eq("id",room.id);

  if(error) throw error;

  await refreshRoom();
}

// 回答送信
async function submitAnswer(){
  if(!room || room.status!=="playing"){
    throw new Error("現在は回答を受け付けていません。");
  }

  if(endAt && Date.now()>endAt){
    throw new Error("回答時間が終了しました。");
  }

  const body = $("answerInput").value.trim();

  if(!body) throw new Error("回答を入力してください。");

  const {error} = await supabaseClient.from("answers")
    .insert({
      room_id:room.id,
      player_id:me.id,
      body,
      published:false
    });

  if(error) throw error;

  $("answerInput").value = "";
  say("gameMessage","回答を保存しました。公開するタイミングを選んでください。");

  await refreshRoom();
}

// 回答公開
async function publishAnswer(id){
  if(endAt && Date.now()>endAt){
    throw new Error("公開時間が終了しました。");
  }

  const {error} = await supabaseClient.from("answers")
    .update({
      published:true,
      published_at:new Date().toISOString()
    })
    .eq("id",id)
    .eq("player_id",me.id)
    .eq("published",false);

  if(error) throw error;

  currentFlip = 999;
  await refreshRoom();
}

// 座布団変更
async function changeScore(playerId,delta){
  if(!isHost) return;

  const p = players.find(x=>x.id===playerId);
  if(!p) return;

  const {error} = await supabaseClient.from("players")
    .update({
      cushions:Math.max(0,p.cushions+delta)
    })
    .eq("id",playerId);

  if(error) throw error;

  await refreshRoom();
}

// ゲーム終了
async function finishGame(){
  if(!isHost) return;

  const {error} = await supabaseClient.from("rooms")
    .update({status:"finished"})
    .eq("id",room.id);

  if(error) throw error;

  await refreshRoom();
  say("gameMessage","ゲーム終了！");
}

// ルーム退出
async function leaveRoom(){
  if(channel) await supabaseClient.removeChannel(channel);
  if(timerInterval) clearInterval(timerInterval);

  room = null;
  me = null;
  players = [];
  answers = [];

  hide("lobby");
  hide("game");
  show("setup");

  setConnection("接続済み");
}

// ボタン処理
function bindAction(id,action){
  $(id).addEventListener("click",async()=>{
    try{
      say("setupMessage","");
      say("lobbyMessage","");
      say("gameMessage","");

      await action();
    }catch(e){
      say(room?"gameMessage":"setupMessage",e.message||String(e));
      console.error(e);
    }
  });
}

$("saveConfig").addEventListener("click",()=>{
  localStorage.setItem("ogiri_url",$("supabaseUrl").value.trim());
  localStorage.setItem("ogiri_key",$("supabaseKey").value.trim());
  say("setupMessage","設定を保存しました。");
});

bindAction("createRoom",createRoom);
bindAction("joinRoom",joinRoom);
bindAction("startGame",startGame);
bindAction("submitAnswer",submitAnswer);
bindAction("finishGame",finishGame);

$("leaveRoom").addEventListener("click",leaveRoom);

$("copyCode").addEventListener("click",async()=>{
  await navigator.clipboard.writeText(room.code);
  $("copyCode").textContent = "コピーしました";
});

$("prevFlip").addEventListener("click",()=>{
  currentFlip--;
  renderAnswers();
});

$("nextFlip").addEventListener("click",()=>{
  currentFlip++;
  renderAnswers();
});

// 保存済み設定を読み込む
const c = config();
$("supabaseUrl").value = c.url;
$("supabaseKey").value = c.key;
