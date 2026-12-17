/* リングタイマー — Boxing Timer G 風インターバルタイマー
 * iOS 12 (iPhone 6) の Safari で動くよう ES5 中心で書いている。
 * ?. ?? Promise版decodeAudioData などの新しい機能は使わない。
 */
(function () {
  'use strict';

  var VERSION = '1.9.5';
  var STORE_KEY = 'ringtimer.cfg.v1';

  /* ================================================================
   * 調整しやすい定数 (ここをいじれば挙動が変わる)
   * ================================================================ */
  var CONFIG = {
    startStrikes: 1,                              // ラウンド開始時に鳴らす回数
    /* 各ラウンド終了の打ち方: [開始からの秒数, 音量(0〜1)] を並べる
     *   gong  = カンカン (2回。間隔を縮めるなら 0.3 の数字を小さく、空けるなら大きく)
     *   taiko = ドドン  (軽い1打 → すぐ強い1打の2回)。間隔や音量はここをいじって調整 */
    endPattern: {
      gong:  [[0, 1], [0.3, 1]],
      taiko: [[0, 0.7], [0.2, 1]]
    },
    matchEndStrikes: 3,                           // 試合終了: gong2/taiko2 が無いときの代用の回数
    gap: { gong: 0.75, taiko: 0.45, both: 0.75 }, // 開始音の連打の間隔(秒)
    endGap: { gong: 0.5, taiko: 0.35, both: 0.5 },// 終了音(各ラウンド終了/代用)の連打の間隔(秒)
    callLead: 3,                                  // 「ラウンド○」を言い始める、休憩終了の何秒前か
    fightDelay: 0.6,                              // ゴングの何秒後に「ファイト」を言うか
    tickMs: 50
  };

  /* 録音ファイルを audio/ に置くと、合成音/TTS の代わりに自動で使われる
   *   audio/gong.mp3 taiko.mp3   (ラウンド開始の合図)
   *   (各ラウンド終了は gong を2回「カンカン」/ taiko を2回「ドドン」)
   *   audio/gong2.mp3 taiko2.mp3 (試合終了=最後のラウンド終了の合図。1ファイルをそのまま1回鳴らす)
   *   audio/clap.mp3             (拍子木)
   *   audio/r1.mp3 ... r10.mp3 (11以降は1に戻る) (ラウンドコール) final.mp3 (ファイナルラウンド)
   *   audio/fight.mp3 box.mp3 hajime.mp3 yame.mp3
   */
  var AUDIO_KEYS = ['gong', 'gong2', 'taiko', 'taiko2', 'clap', 'buzzer', 'whistle', 'showtime', 'min1', 'last1', 'last30', 'final', 'fight', 'box', 'hajime', 'yame'];
  (function () { for (var n = 1; n <= 10; n++) { AUDIO_KEYS.push('r' + n); } })();

  var SHOUTS = {
    none:   { label: 'なし' },
    fight:  { label: 'ファイト', text: 'ファイト', key: 'fight' },
    box:    { label: 'ボックス', text: 'ボックス', key: 'box' },
    hajime: { label: '始め/やめ', text: '始め', key: 'hajime', endText: 'やめ', endKey: 'yame' }
  };

  /* プリセット。書いてある項目だけ設定が上書きされる (書いてない項目は今の設定のまま) */
  var PRESET_KEYS = ['prepare', 'rounds', 'round', 'rest', 'warn', 'beep3', 'buzz30', 'sound', 'voice',
                     'shout', 'intro', 'min1', 'last1', 'last30'];
  /* プリセットを選ぶと、書いていない項目は標準の値に戻る (前に選んだプリセットの設定が残らないように) */
  var PRESET_BASE = { warn: 10, beep3: true, buzz30: false, sound: 'gong', voice: true,
                      shout: 'fight', intro: true, min1: false, last1: false, last30: false };

  var PRESETS = [
    { name: 'ヒムカノミット',  prepare: 15, rounds: 2,  round: 180, rest: 45,
      warn: 10, beep3: false, buzz30: true,  sound: 'gong', voice: true, min1: true, last1: true },
    { name: '２分交互ミット',  prepare: 15, rounds: 20, round: 120, rest: 15,
      warn: 10, beep3: false, buzz30: true,  sound: 'gong', voice: true, min1: true, last1: true },
    { name: 'BOX HI(i)T',      prepare: 15, rounds: 8,  round: 20,  rest: 10,
      warn: 10, beep3: false, buzz30: false, sound: 'gong', voice: true, shout: 'box' },
    { name: 'ボクシング 3分×4',   prepare: 30, rounds: 4, round: 180, rest: 60, shout: 'box', min1: true, last1: true },
    { name: 'キック 3分×5',       prepare: 30, rounds: 5, round: 180, rest: 60, min1: true, last1: true },
    { name: 'MMA 5分×3',          prepare: 30, rounds: 3, round: 300, rest: 60 },
    { name: '空手 2分×3',         prepare: 10, rounds: 3, round: 120, rest: 30, sound: 'taiko',
      voice: false, intro: false, shout: 'hajime', min1: true, last1: true },
    { name: 'サンドバッグ 3分×6', prepare: 10, rounds: 6, round: 180, rest: 30 },
    { name: 'タバタ 20秒×8',      prepare: 10, rounds: 8, round: 20,  rest: 10, sound: 'taiko', intro: false }
  ];

  function applyPreset(p) {
    for (var i = 0; i < PRESET_KEYS.length; i++) {
      var k = PRESET_KEYS[i];
      if (p.hasOwnProperty(k)) { cfg[k] = p[k]; }
      else if (PRESET_BASE.hasOwnProperty(k)) { cfg[k] = PRESET_BASE[k]; }
    }
  }

  var DEFAULTS = {
    prepare: 30, rounds: 3, round: 180, rest: 60,
    warn: 10,          // 拍子木を鳴らす残り秒数 (0でOFF)
    beep3: true,       // ラスト3秒のピッ
    buzz30: false,     // 残り30秒のブザー (ラウンドが30秒より長いときだけ)
    secOut: true,      // セコンドアウトのホイッスル: 休憩の残り10秒 (休憩が10秒より長いときだけ)
    min1: false,       // 「1分経過」のセコンドの声 (audio/min1.mp3)
    last1: false,      // 「ラスト1分」のセコンドの声 (audio/last1.mp3)
    last30: false,     // 「ラスト30」のセコンドの声 (audio/last30.mp3)。30秒ブザーとは別に、片方だけでも両方でも可
    intro: true,       // 準備時間の開始時に「Are you ready? It's SHOWTIME!」(audio/showtime.mp3)
    keepAwake: true,   // タイマー動作中は画面を消さない
    sound: 'gong',     // gong / taiko / both
    voice: true,       // ラウンドコール
    shout: 'fight',    // none / fight / box / hajime
    voiceName: '',     // TTSの声の名前 (空なら男性の声を自動選択)
    vol: 0.9
  };

  /* ================================================================
   * ユーティリティ
   * ================================================================ */
  function $(id) { return document.getElementById(id); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function fmt(sec) {
    sec = Math.max(0, Math.round(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + pad2(s);
  }
  /* 診断ログ: 音が鳴らなかったときの原因調べ用 (設定画面の一番下で見られる。直近80件) */
  var diagLog = [], diagT0 = Date.now();
  function dlog(s) {
    var sec = Math.floor((Date.now() - diagT0) / 1000);
    diagLog.push(pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60) + ' ' + s);
    if (diagLog.length > 80) { diagLog.shift(); }
  }
  function trace(s) {
    dlog(s);
    if (window.__RT_TEST && window.__RT_TEST.log) { window.__RT_TEST.log(s); }
  }

  /* ================================================================
   * 設定の保存/読み込み
   * ================================================================ */
  function sanitize(c) {
    c.prepare = clamp(Math.round(c.prepare), 0, 300);
    c.rounds  = clamp(Math.round(c.rounds), 1, 99);
    c.round   = clamp(Math.round(c.round), 5, 599);
    c.rest    = clamp(Math.round(c.rest), 0, 599);
    c.warn    = clamp(Math.round(c.warn), 0, 60);
    c.vol     = clamp(Number(c.vol), 0, 1);
    if (!/^(gong|taiko|both)$/.test(c.sound)) { c.sound = 'gong'; }
    if (!SHOUTS[c.shout]) { c.shout = 'fight'; }
    return c;
  }

  function loadCfg() {
    var c = {}, k;
    for (k in DEFAULTS) { if (DEFAULTS.hasOwnProperty(k)) { c[k] = DEFAULTS[k]; } }
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (s && typeof s === 'object') {
        for (k in DEFAULTS) {
          if (DEFAULTS.hasOwnProperty(k) && s.hasOwnProperty(k) && typeof s[k] === typeof DEFAULTS[k]) {
            c[k] = s[k];
          }
        }
      }
    } catch (e) {}
    return sanitize(c);
  }

  function saveCfg() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  var cfg = loadCfg();

  /* ================================================================
   * 音: Web Audio の合成音 + 録音ファイル(あれば優先) + TTS(声の仮置き)
   * ================================================================ */
  var AudioEngine = (function () {
    var ctx = null, master = null, noise = null;
    var raw = {}, buffers = {};

    /* 音を鳴らす前に毎回呼ぶ。止まっていた(suspended / interrupted)ら再開を試みる */
    function ensure() {
      if (ctx) {
        if (ctx.state && ctx.state !== 'running') {
          dlog('!! 再生前に ctx=' + ctx.state);
          tryResume();
        }
        return ctx;
      }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { return null; }
      try {
        ctx = new AC();
        /* 電話・読み上げ・画面ロックなどで止まったら、すぐ再開を試みる */
        try {
          ctx.onstatechange = function () {
            dlog('ctx→' + ctx.state);
            if (ctx.state !== 'running') { tryResume(); }
          };
        } catch (e0) {}
        master = ctx.createGain();
        master.gain.value = cfg.vol;
        master.connect(ctx.destination);
        noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        var d = noise.getChannelData(0);
        for (var i = 0; i < d.length; i++) { d[i] = Math.random() * 2 - 1; }
        for (var k in raw) { if (raw.hasOwnProperty(k)) { decode(k); } }
      } catch (e) { ctx = null; }
      return ctx;
    }

    /* --- 消音スイッチ対策 ---
     * iOS の Web Audio は消音スイッチがONだと無音になる。
     * 無音の <audio> をループ再生しておくと「メディア再生」扱いになり、スイッチに関係なく鳴る。
     */
    var keepEl = null;

    function silentWavURI() {
      var n = 8000, bytes = [], i;
      function w32(v) { bytes.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255); }
      function w16(v) { bytes.push(v & 255, (v >> 8) & 255); }
      function ws(s) { for (var k = 0; k < s.length; k++) { bytes.push(s.charCodeAt(k)); } }
      ws('RIFF'); w32(36 + n); ws('WAVE'); ws('fmt '); w32(16);
      w16(1); w16(1); w32(8000); w32(8000); w16(1); w16(8);
      ws('data'); w32(n);
      for (i = 0; i < n; i++) { bytes.push(128); }   // 8bit PCM の無音は 128
      var s = '';
      for (i = 0; i < bytes.length; i++) { s += String.fromCharCode(bytes[i]); }
      return 'data:audio/wav;base64,' + btoa(s);
    }

    function keepAlive() {
      try { if (navigator.audioSession) { navigator.audioSession.type = 'playback'; } } catch (e) {}
      try {
        if (!keepEl) {
          keepEl = document.createElement('audio');
          keepEl.src = silentWavURI();
          keepEl.loop = true;
          keepEl.setAttribute('playsinline', '');
          keepEl.setAttribute('webkit-playsinline', '');
        }
        var p = keepEl.play();
        if (p && p.catch) { p.catch(function () {}); }
      } catch (e2) {}
    }

    /* iOS は最初のタップ内で音を鳴らさないと以後ずっと無音になる */
    function unlock() {
      keepAlive();
      var c = ensure();
      if (c) {
        try {
          if (c.state !== 'running') { tryResume(); }
          var b = c.createBuffer(1, 1, 22050);
          var s = c.createBufferSource();
          s.buffer = b;
          s.connect(c.destination);
          if (s.start) { s.start(0); } else { s.noteOn(0); }
        } catch (e) {}
      }
      try {
        if (window.speechSynthesis && !unlock.spoke) {
          unlock.spoke = true;
          var u = new SpeechSynthesisUtterance(' ');
          u.volume = 0;
          window.speechSynthesis.speak(u);
        }
      } catch (e2) {}
    }

    /* 無音ループ(audio)が止まっていたら再開 */
    function kick() {
      try {
        if (keepEl && keepEl.paused) {
          var p = keepEl.play();
          if (p && p.catch) { p.catch(function () {}); }
        }
      } catch (e) {}
    }

    function tryResume() {
      if (!ctx) { return; }
      kick();
      if (ctx.state === 'running' || !ctx.resume) { return; }
      try {
        var p = ctx.resume();
        if (p && p.then) {
          p.then(function () { dlog('resume成功 ctx=' + ctx.state); },
                 function () { dlog('resume失敗 ctx=' + ctx.state); });
        }
      } catch (e) {}
    }

    /* 画面に戻ったとき */
    function resumeCtx() { tryResume(); }

    /* 動作中、1秒ごとに見張る: 止まっていたら再開 */
    var lastWatch = '';
    function watch() {
      if (!ctx) { return; }
      if (ctx.state !== 'running') {
        if (lastWatch !== ctx.state) { dlog('見張り: ctx=' + ctx.state); }
        lastWatch = ctx.state;
        tryResume();
      } else {
        lastWatch = '';
        kick();
      }
    }

    /* 音を鳴らす少し前に呼ぶ: 先に目を覚まさせておく */
    function prime() {
      tryResume();
    }

    function ctxState() { return ctx ? ctx.state : '(未作成)'; }

    function setVol(v) { if (master) { master.gain.value = v; } }

    /* --- 録音ファイルの先読み(無ければ何もしない) --- */
    function fetchRaw(key) {
      try {
        var x = new XMLHttpRequest();
        x.open('GET', 'audio/' + key + '.mp3', true);
        x.responseType = 'arraybuffer';
        x.onload = function () {
          if (x.status === 200 && x.response && x.response.byteLength > 500) {
            raw[key] = x.response;
            decode(key);
          }
        };
        x.send();
      } catch (e) {}
    }

    function decode(key) {
      if (!ctx || !raw[key]) { return; }
      var data = raw[key];
      raw[key] = null;
      delete raw[key];
      try {
        /* iOS12 の webkitAudioContext は Promise 版が無いのでコールバック版を使う */
        ctx.decodeAudioData(data, function (b) { buffers[key] = b; }, function () {});
      } catch (e) {}
    }

    function preload() {
      for (var i = 0; i < AUDIO_KEYS.length; i++) { fetchRaw(AUDIO_KEYS[i]); }
    }

    function playBuf(key, t, gain) {
      var b = buffers[key];
      if (!b || !ctx) { return false; }
      var s = ctx.createBufferSource();
      s.buffer = b;
      var g = ctx.createGain();
      g.gain.value = gain || 1;
      s.connect(g);
      g.connect(master);
      if (s.start) { s.start(t); } else { s.noteOn(t); }
      return true;
    }

    /* --- 合成音の部品 --- */
    function tone(f, t, dur, type, vol, f2) {
      var o = ctx.createOscillator();
      var g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f, t);
      if (f2) { o.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.35); }
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g);
      g.connect(master);
      o.start(t);
      o.stop(t + dur + 0.05);
    }

    function noiseBurst(t, dur, ftype, freq, q, vol) {
      var s = ctx.createBufferSource();
      s.buffer = noise;
      var f = ctx.createBiquadFilter();
      f.type = ftype;
      f.frequency.value = freq;
      f.Q.value = q;
      var g = ctx.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f);
      f.connect(g);
      g.connect(master);
      s.start(t);
      s.stop(t + dur + 0.05);
    }

    /* ゴング: 鐘っぽい非整数倍音を重ねる */
    function gongSynth(t) {
      var base = 820;
      var parts = [[1, 0.50, 2.4], [2.0, 0.28, 1.6], [2.76, 0.30, 1.4],
                   [4.07, 0.16, 0.9], [5.4, 0.12, 0.6], [8.93, 0.06, 0.3]];
      for (var i = 0; i < parts.length; i++) {
        tone(base * parts[i][0], t, parts[i][2], 'sine', parts[i][1] * 0.8);
      }
      noiseBurst(t, 0.03, 'highpass', 3000, 0.7, 0.5);
    }

    /* 太鼓: 低音のピッチ下降 + 皮を叩く打撃音 */
    function taikoSynth(t) {
      tone(150, t, 0.9, 'sine', 1.0, 45);
      tone(95, t, 0.7, 'triangle', 0.5, 50);
      tone(260, t, 0.12, 'sine', 0.35, 120);
      noiseBurst(t, 0.09, 'lowpass', 2200, 0.7, 0.55);
    }

    /* 拍子木: 乾いたカンカン */
    function clapSynth(t) {
      for (var k = 0; k < 2; k++) {
        var tt = t + k * 0.14;
        noiseBurst(tt, 0.06, 'bandpass', 2600, 2.5, 1.0);
        tone(1900, tt, 0.05, 'square', 0.18, 1100);
      }
    }

    function hit(kind, off, gain) {
      trace('hit:' + kind + '@' + off.toFixed(2) + (gain && gain !== 1 ? ' x' + gain : ''));
      var c = ensure();
      if (!c) { return; }
      var t = c.currentTime + off + 0.02;
      if (buffers[kind]) { playBuf(kind, t, gain || 1); }
      else if (kind === 'gong') { gongSynth(t); }
      else { taikoSynth(t); }
    }

    function soundKinds() {
      return cfg.sound === 'both' ? ['gong', 'taiko'] : [cfg.sound];
    }

    /* ラウンド開始の合図 (設定が「両方」ならゴングと太鼓を同時に) */
    function startSound() {
      var kinds = soundKinds();
      var gap = CONFIG.gap[cfg.sound];
      for (var i = 0; i < CONFIG.startStrikes; i++) {
        for (var j = 0; j < kinds.length; j++) { hit(kinds[j], i * gap); }
      }
    }

    /* 終了の合図
     *  isFinal = false … 各ラウンド終了: gong を2回「カンカン」/ taiko を2回「ドドン」
     *  isFinal = true  … 試合終了(最後のラウンド終了): audio/gong2.mp3 / taiko2.mp3 を1回そのまま鳴らす。
     *                    無いときは gong/taiko を matchEndStrikes 回連打して代用。
     */
    function endSound(isFinal) {
      var kinds = soundKinds();
      var gap = CONFIG.endGap[cfg.sound];
      var c = ensure();
      for (var j = 0; j < kinds.length; j++) {
        var k2 = kinds[j] + '2';
        if (isFinal && c && buffers[k2]) {
          trace('end:' + k2);
          playBuf(k2, c.currentTime + 0.02, 1);
        } else if (isFinal) {
          for (var i = 0; i < CONFIG.matchEndStrikes; i++) { hit(kinds[j], i * gap); }
        } else {
          var pat = CONFIG.endPattern[kinds[j]];
          for (var p = 0; p < pat.length; p++) { hit(kinds[j], pat[p][0], pat[p][1]); }
        }
      }
    }

    function clap() {
      trace('clap');
      var c = ensure();
      if (!c) { return; }
      var t = c.currentTime + 0.02;
      if (!playBuf('clap', t, 1)) { clapSynth(t); }
    }

    function beep() {
      trace('beep');
      var c = ensure();
      if (!c) { return; }
      tone(1000, c.currentTime + 0.02, 0.1, 'sine', 0.35);
    }

    /* ブザー: のこぎり波を2つ、わずかにずらして重ねた「ブーッ」(減衰せず、鳴らし切って止める) */
    function buzzTone(f, t, dur, vol) {
      var o = ctx.createOscillator();
      var g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.01);
      g.gain.setValueAtTime(vol, t + dur - 0.06);
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      o.connect(g);
      g.connect(master);
      o.start(t);
      o.stop(t + dur + 0.05);
    }

    /* audio/buzzer.mp3 があればそれを優先 */
    function buzz() {
      trace('buzz');
      var c = ensure();
      if (!c) { return; }
      var t = c.currentTime + 0.02;
      if (!playBuf('buzzer', t, 1)) {
        buzzTone(233, t, 0.6, 0.22);
        buzzTone(239, t, 0.6, 0.22);
      }
    }

    /* ホイッスル: 高い2つの正弦波をわずかにずらして重ねる(ピーを転がす「ピーーッ」の震えになる) + 息のノイズ */
    function whistleSynth(t) {
      var dur = 0.85;
      var fs = [2950, 2982];
      for (var i = 0; i < fs.length; i++) {
        var o = ctx.createOscillator();
        var g = ctx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(fs[i] - 120, t);
        o.frequency.linearRampToValueAtTime(fs[i], t + 0.04);   // 吹き始めに少し音程が上がる
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.32, t + 0.03);
        g.gain.setValueAtTime(0.32, t + dur - 0.1);
        g.gain.linearRampToValueAtTime(0.0001, t + dur);
        o.connect(g);
        g.connect(master);
        o.start(t);
        o.stop(t + dur + 0.05);
      }
      var s = ctx.createBufferSource();
      s.buffer = noise;
      var f = ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = 3500;
      var ng = ctx.createGain();
      ng.gain.setValueAtTime(0.06, t);
      ng.gain.setValueAtTime(0.06, t + dur - 0.1);
      ng.gain.linearRampToValueAtTime(0.0001, t + dur);
      s.connect(f);
      f.connect(ng);
      ng.connect(master);
      s.start(t);
      s.stop(t + dur + 0.05);
    }

    /* audio/whistle.mp3 があればそれを優先 */
    function whistle() {
      trace('whistle');
      var c = ensure();
      if (!c) { return; }
      var t = c.currentTime + 0.02;
      if (!playBuf('whistle', t, 1)) { whistleSynth(t); }
    }

    /* 録音ファイルがあるときだけ鳴る声 (合成音や読み上げの代わりは無し) */
    function playVoice(key) {
      trace('voice:' + key);
      var c = ensure();
      if (!c) { return; }
      playBuf(key, c.currentTime + 0.02, 1);
    }
    function intro() { playVoice('showtime'); }

    /* --- 声: 録音ファイルがあればそれ、無ければ TTS --- */
    /* 端末に入っている日本語の声を集める */
    var jaVoices = [];
    var MALE_RE = /otoya|hattori|ichiro|keita|takumi|ryo|kenji|shin/i;

    function refreshVoices() {
      try {
        var all = window.speechSynthesis.getVoices() || [];
        jaVoices = [];
        for (var i = 0; i < all.length; i++) {
          if (/^ja/i.test(String(all[i].lang).replace('_', '-'))) { jaVoices.push(all[i]); }
        }
      } catch (e) {}
    }

    function voiceNames() {
      refreshVoices();
      var out = [];
      for (var i = 0; i < jaVoices.length; i++) { out.push(jaVoices[i].name); }
      return out;
    }

    /* 設定で選んだ声 → 無ければ男性っぽい名前の声 → 無ければ端末の既定 */
    function pickVoice() {
      if (!jaVoices.length) { refreshVoices(); }
      var i;
      if (cfg.voiceName) {
        for (i = 0; i < jaVoices.length; i++) {
          if (jaVoices[i].name === cfg.voiceName) { return jaVoices[i]; }
        }
      }
      for (i = 0; i < jaVoices.length; i++) {
        if (MALE_RE.test(jaVoices[i].name)) { return jaVoices[i]; }
      }
      return null;
    }

    /* iOS Safari の読み上げは、(1)発話オブジェクトが途中で破棄されて止まる (2)キューが詰まって以後無音になる
     * ことがあるので、発話は変数に持っておき、詰まっていたら一度キャンセルしてから話す */
    var ttsRef = null;

    function tts(text) {
      try {
        var ss = window.speechSynthesis;
        if (!ss) { return; }
        var u = new SpeechSynthesisUtterance(text);
        var v = pickVoice();
        if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = 'ja-JP'; }
        u.rate = 0.9;
        u.pitch = 0.7;
        u.volume = cfg.vol;
        u.onerror = function (e) { dlog('読み上げエラー ' + (e && e.error)); };
        ttsRef = u;
        var go = function () {
          try { if (ss.paused) { ss.resume(); } ss.speak(u); } catch (e2) {}
        };
        if (ss.speaking || ss.pending) {
          dlog('読み上げが詰まっていたのでキャンセルして再開');
          ss.cancel();
          setTimeout(go, 80);
        } else {
          go();
        }
      } catch (e) {}
    }

    function say(key, text) {
      trace('say:' + text);
      var c = ensure();
      if (c && buffers[key]) { playBuf(key, c.currentTime + 0.02, 1); return; }
      tts(text);
    }

    function cancelSpeech() {
      try { if (window.speechSynthesis) { window.speechSynthesis.cancel(); } } catch (e) {}
    }

    return {
      unlock: unlock, resumeCtx: resumeCtx, watch: watch, prime: prime, ctxState: ctxState,
      setVol: setVol, preload: preload,
      startSound: startSound, endSound: endSound, hit: hit, clap: clap, beep: beep, buzz: buzz, whistle: whistle, intro: intro, playVoice: playVoice, say: say, cancelSpeech: cancelSpeech,
      voiceNames: voiceNames, refreshVoices: refreshVoices
    };
  })();

  /* ================================================================
   * 7セグ表示 (SVG)
   * ================================================================ */
  var SEG_ORDER = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  var SEG_POLY = {
    a: [[10, 6], [14, 2], [36, 2], [40, 6], [36, 10], [14, 10]],
    g: [[10, 50], [14, 46], [36, 46], [40, 50], [36, 54], [14, 54]],
    d: [[10, 94], [14, 90], [36, 90], [40, 94], [36, 98], [14, 98]],
    f: [[6, 7], [10, 11], [10, 45], [6, 49], [2, 45], [2, 11]],
    b: [[44, 7], [48, 11], [48, 45], [44, 49], [40, 45], [40, 11]],
    e: [[6, 51], [10, 55], [10, 89], [6, 93], [2, 89], [2, 55]],
    c: [[44, 51], [48, 55], [48, 89], [44, 93], [40, 89], [40, 55]]
  };
  var DIGITS = {
    '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc',
    '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg'
  };

  function pts(arr, dx) {
    var out = [];
    for (var i = 0; i < arr.length; i++) { out.push((arr[i][0] + dx) + ',' + arr[i][1]); }
    return out.join(' ');
  }

  function segSVG(str) {
    var x = 0, body = '', i, j, c;
    for (i = 0; i < str.length; i++) {
      c = str.charAt(i);
      if (c >= '0' && c <= '9') {
        for (j = 0; j < SEG_ORDER.length; j++) {
          var s = SEG_ORDER[j];
          body += '<polygon class="' + (DIGITS[c].indexOf(s) >= 0 ? 'on' : 'off') +
                  '" points="' + pts(SEG_POLY[s], x) + '"/>';
        }
        x += 58;
      } else if (c === ':') {
        body += '<rect class="on" x="' + (x + 6) + '" y="30" width="10" height="10"/>' +
                '<rect class="on" x="' + (x + 6) + '" y="62" width="10" height="10"/>';
        x += 24;
      } else if (c === '/') {
        body += '<polygon class="on" points="' + (x + 22) + ',6 ' + (x + 29) + ',6 ' +
                (x + 8) + ',94 ' + (x + 1) + ',94"/>';
        x += 34;
      } else {
        x += 30;
      }
    }
    var w = Math.max(20, x - 8) + 12;
    return '<svg viewBox="0 0 ' + w + ' 100" preserveAspectRatio="xMidYMid meet">' +
           '<g transform="translate(10,0) skewX(-6)">' + body + '</g></svg>';
  }

  /* ================================================================
   * タイマー本体
   * ================================================================ */
  function buildSegments(c) {
    var s = [], r;
    if (c.prepare > 0) { s.push({ type: 'prepare', dur: c.prepare, round: 1 }); }
    for (r = 1; r <= c.rounds; r++) {
      s.push({ type: 'round', dur: c.round, round: r });
      if (r < c.rounds && c.rest > 0) { s.push({ type: 'rest', dur: c.rest, round: r }); }
    }
    return s;
  }

  var segs = buildSegments(cfg);
  var run = { status: 'idle', i: 0, segStart: 0, pausedAt: 0, flags: {}, token: 0 };
  var timerId = null;
  var wakeLock = null;

  var elApp, elPhase, elRoundSeg, elTimeSeg, elInfo, elBtnStart, elBtnReset, elBtnSkip, elBtnSettings;

  function startTimer() {
    if (timerId === null) { timerId = setInterval(tick, CONFIG.tickMs); }
  }
  function stopTimer() {
    if (timerId !== null) { clearInterval(timerId); timerId = null; }
  }

  /* 画面を点けたままにする (自動ロックで消えないように)
   *  1) Screen Wake Lock API … iOS 16.4以降のSafari。ホーム画面アプリでは iOS 18.4以降
   *  2) 保険: 見えない小さな無音動画をループ再生 (NoSleep方式)。古いiOS(iPhone 6など)でも効く
   */
  var NOSLEEP_MP4 = 'data:video/mp4;base64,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';
  var awakeVideo = null;

  function startVideoAwake() {
    try {
      if (!awakeVideo) {
        awakeVideo = document.createElement('video');
        awakeVideo.setAttribute('playsinline', '');
        awakeVideo.setAttribute('webkit-playsinline', '');
        awakeVideo.setAttribute('muted', '');
        awakeVideo.muted = true;
        awakeVideo.loop = true;
        awakeVideo.src = NOSLEEP_MP4;
        awakeVideo.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;' +
                                   'opacity:.01;pointer-events:none;z-index:-1;';
        document.body.appendChild(awakeVideo);
      }
      var p = awakeVideo.play();
      if (p && p.catch) { p.catch(function () {}); }
    } catch (e) {}
  }
  function stopVideoAwake() {
    try { if (awakeVideo) { awakeVideo.pause(); } } catch (e) {}
  }

  function requestWake() {
    if (!cfg.keepAwake) { return; }
    try {
      if (navigator.wakeLock && navigator.wakeLock.request) {
        navigator.wakeLock.request('screen').then(function (l) { wakeLock = l; }, function () {});
      }
    } catch (e) {}
    startVideoAwake();
  }
  function releaseWake() {
    try { if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch (e) {}
    stopVideoAwake();
  }

  /* TTSに数字を渡すと「ラウンドいち」と読むので、英語風にカタカナで渡す */
  var ROUND_WORDS = ['', 'ワン', 'ツー', 'スリー', 'フォー', 'ファイブ', 'シックス',
                     'セブン', 'エイト', 'ナイン', 'テン', 'イレブン', 'トゥエルブ'];

  function roundCallText(n) {
    if (n === cfg.rounds && n > 1) { return { key: 'final', text: 'ファイナルラウンド' }; }
    /* 11ラウンド目以降は 1 に戻して読む (11→1, 12→2 …) */
    var m = ((n - 1) % 10) + 1;
    return { key: 'r' + m, text: 'ラウンド ' + ROUND_WORDS[m] };
  }

  function shoutStart() {
    var s = SHOUTS[cfg.shout];
    if (s && s.text) { AudioEngine.say(s.key, s.text); }
  }

  function shoutEnd() {
    var s = SHOUTS[cfg.shout];
    if (s && s.endText) {
      var tk = run.token;
      setTimeout(function () {
        if (run.token === tk) { AudioEngine.say(s.endKey, s.endText); }
      }, 700);
    }
  }

  /* セグメントに入った瞬間の音 */
  function enterSound(seg) {
    if (seg.type === 'prepare') {
      /* 準備が短いと、ラウンドコール(残り3秒)と重なるので鳴らさない */
      if (cfg.intro && seg.dur >= 8) { AudioEngine.intro(); }
    } else if (seg.type === 'round') {
      AudioEngine.startSound();
    } else if (seg.type === 'rest') {
      AudioEngine.endSound(false);
      shoutEnd();
    }
  }

  /* セグメント内で時間経過に応じて鳴らす音 */
  function events(seg, elapsed) {
    var f = run.flags;
    var remaining = seg.dur - elapsed;

    /* 次の合図の約1.5秒前に、音の出力を先に目覚めさせておく (読み上げの後などで止まっていても間に合わせる) */
    if (!f.prime && remaining <= 1.5) {
      f.prime = true;
      AudioEngine.prime();
    }

    if (cfg.voice && (seg.type === 'prepare' || seg.type === 'rest') &&
        !f.call && remaining <= CONFIG.callLead) {
      f.call = true;
      var n = seg.type === 'prepare' ? 1 : seg.round + 1;
      var rc = roundCallText(n);
      AudioEngine.say(rc.key, rc.text);
    }

    /* セコンドアウト: 休憩の残り10秒にホイッスル (休憩が10秒以下だと開始と同時になるので鳴らさない) */
    if (cfg.secOut && seg.type === 'rest' && seg.dur > 10 && !f.secOut && remaining <= 10) {
      f.secOut = true;
      AudioEngine.whistle();
    }

    if (seg.type === 'round') {
      if (!f.shout && elapsed >= CONFIG.fightDelay) {
        f.shout = true;
        shoutStart();
      }
      /* セコンドの声: 「1分経過」(開始から60秒) / 「ラスト1分」(残り60秒)。
         90秒未満のラウンドでは鳴らさない。2分前後だと同時になるので「ラスト1分」を優先 */
      if (cfg.min1 && seg.dur >= 90 && !f.min1 && elapsed >= 60 &&
          !(cfg.last1 && Math.abs((seg.dur - 60) - 60) < 8)) {
        f.min1 = true;
        AudioEngine.playVoice('min1');
      }
      if (cfg.last1 && seg.dur >= 90 && !f.last1 && remaining <= 60) {
        f.last1 = true;
        AudioEngine.playVoice('last1');
      }
      if (cfg.last30 && seg.dur > 30 && !f.last30 && remaining <= 30) {
        f.last30 = true;
        AudioEngine.playVoice('last30');
      }
      if (cfg.warn > 0 && seg.dur > cfg.warn && !f.clap && remaining <= cfg.warn) {
        f.clap = true;
        AudioEngine.clap();
      }
      /* 拍子木も30秒に設定しているときは、同時に鳴らさないよう拍子木を優先 */
      if (cfg.buzz30 && seg.dur > 30 && cfg.warn !== 30 && !f.buzz && remaining <= 30) {
        f.buzz = true;
        AudioEngine.buzz();
      }
      if (cfg.beep3 && seg.dur > 5) {
        var k = Math.ceil(remaining);
        if (k >= 1 && k <= 3 && (f.b === undefined || k < f.b)) {
          f.b = k;
          AudioEngine.beep();
        }
      }
    }
  }

  function finishRun(playSound) {
    run.status = 'done';
    stopTimer();
    releaseWake();
    if (playSound) {
      AudioEngine.endSound(true);
      shoutEnd();
    }
    render();
    updateButtons();
  }

  var lastTickAt = 0, lastWatchAt = 0;

  function tick() {
    if (run.status !== 'running') { return; }
    var now = Date.now();
    /* タイマーが長く止まっていたら記録 (iPhoneが処理を絞っていないかの確認用) */
    if (lastTickAt && now - lastTickAt > 1000) { dlog('!! タイマー遅延 ' + (now - lastTickAt) + 'ms'); }
    lastTickAt = now;
    /* 1秒ごとに、音の出力が止まっていないか見張る */
    if (now - lastWatchAt >= 1000) {
      lastWatchAt = now;
      AudioEngine.watch();
      if (cfg.keepAwake && awakeVideo && awakeVideo.paused) { startVideoAwake(); }
    }
    var seg = segs[run.i];
    var elapsed = (now - run.segStart) / 1000;
    var entered = false;

    /* 端末がスリープ等で複数セグメント分ずれていても追いつく */
    while (elapsed >= seg.dur) {
      var endAt = run.segStart + seg.dur * 1000;
      run.i++;
      if (run.i >= segs.length) {
        finishRun((now - endAt) / 1000 < 3);
        return;
      }
      run.segStart = endAt;
      run.flags = {};
      seg = segs[run.i];
      elapsed = (now - run.segStart) / 1000;
      entered = true;
    }
    if (entered) {
      /* 遅れが3秒以内なら鳴らす。それより遅れたら(復帰直後など)鳴らさない */
      if (elapsed < 3) { enterSound(seg); }
      else { dlog('!! 合図をスキップ(遅れ ' + elapsed.toFixed(1) + '秒) ' + seg.type); }
    }
    events(seg, elapsed);
    render();
  }

  function begin() {
    segs = buildSegments(cfg);
    run.token++;
    run.status = 'running';
    run.i = 0;
    run.segStart = Date.now();
    run.pausedAt = 0;
    run.flags = {};
    lastTickAt = 0;
    dlog('--- スタート ctx=' + AudioEngine.ctxState());
    enterSound(segs[0]);
    startTimer();
    tick();
    updateButtons();
  }

  function pause() {
    run.status = 'paused';
    run.pausedAt = Date.now();
    stopTimer();
    AudioEngine.cancelSpeech();
    render();
    updateButtons();
  }

  function resume() {
    run.segStart += Date.now() - run.pausedAt;
    run.status = 'running';
    lastTickAt = 0;
    startTimer();
    tick();
    updateButtons();
  }

  function resetRun() {
    stopTimer();
    releaseWake();
    AudioEngine.cancelSpeech();
    run.token++;
    run.status = 'idle';
    run.i = 0;
    run.flags = {};
    segs = buildSegments(cfg);
    render();
    updateButtons();
  }

  function onStartPressed() {
    AudioEngine.unlock();
    if (run.status === 'idle') {
      requestWake();
      begin();
    } else if (run.status === 'done') {
      resetRun();
      requestWake();
      begin();
    } else if (run.status === 'running') {
      pause();
    } else if (run.status === 'paused') {
      requestWake();
      resume();
    }
  }

  /* ⏭ 次のフェーズへ飛ばす (準備→R1→休憩→R2…)。最後のフェーズなら終了 */
  function onSkipPressed() {
    if (run.status !== 'running' && run.status !== 'paused') { return; }
    var wasRunning = run.status === 'running';
    AudioEngine.unlock();
    AudioEngine.cancelSpeech();
    run.token++;
    dlog('--- スキップ ' + segs[run.i].type);
    run.i++;
    if (run.i >= segs.length) {
      run.i = segs.length - 1;
      finishRun(false);
      return;
    }
    run.segStart = Date.now();
    run.pausedAt = run.segStart;
    run.flags = {};
    lastTickAt = 0;
    if (wasRunning) { enterSound(segs[run.i]); }
    tick();
    render();
    updateButtons();
  }

  function onResetPressed() {
    if (run.status === 'paused' || run.status === 'done') { resetRun(); }
  }

  /* ================================================================
   * 描画
   * ================================================================ */
  var lastKey = '';

  function infoText() {
    return fmt(cfg.round) + ' × ' + cfg.rounds + 'R　REST ' + fmt(cfg.rest) +
           '　PREP ' + fmt(cfg.prepare);
  }

  function render() {
    var type, secs, round, warn = false, elapsed = 0, seg;

    if (run.status === 'idle') {
      seg = segs[0];
      type = 'idle';
      secs = seg ? seg.dur : 0;
      round = 1;
    } else if (run.status === 'done') {
      type = 'done';
      secs = 0;
      round = cfg.rounds;
    } else {
      seg = segs[run.i];
      type = seg.type;
      round = seg.round;
      var t = run.status === 'paused' ? run.pausedAt : Date.now();
      elapsed = (t - run.segStart) / 1000;
      var remaining = seg.dur - elapsed;
      secs = Math.max(0, Math.ceil(remaining - 0.0001));
      warn = type === 'round' && cfg.warn > 0 && seg.dur > cfg.warn && remaining <= cfg.warn;
    }

    var key = [type, round, secs, warn ? 1 : 0, run.status, cfg.rounds, cfg.round].join('|');
    if (key === lastKey) { return; }
    lastKey = key;

    var labels = { idle: 'READY', prepare: 'PREPARE', round: 'ROUND', rest: 'REST', done: 'FINISH' };
    elPhase.textContent = labels[type];
    elRoundSeg.innerHTML = segSVG(pad2(round) + '/' + pad2(cfg.rounds));
    elTimeSeg.innerHTML = segSVG(fmt(secs));
    elInfo.textContent = infoText();
    elApp.className = 'ph-' + type + (warn ? ' warn' : '') + (run.status === 'paused' ? ' paused' : '');
  }

  function updateButtons() {
    var st = run.status;
    elBtnStart.textContent = st === 'idle' ? 'スタート' :
                             st === 'running' ? '一時停止' :
                             st === 'paused' ? '再開' : 'もう一度';
    elBtnStart.className = 'btn primary' + (st === 'running' ? ' running' : '');
    elBtnReset.disabled = !(st === 'paused' || st === 'done');
    elBtnSkip.disabled = !(st === 'running' || st === 'paused');
    elBtnSettings.disabled = !(st === 'idle' || st === 'done');
  }

  function onCfgChanged() {
    sanitize(cfg);
    saveCfg();
    AudioEngine.setVol(cfg.vol);
    if (run.status === 'idle' || run.status === 'done') {
      if (run.status === 'done') { run.status = 'idle'; }
      segs = buildSegments(cfg);
      lastKey = '';
      render();
      updateButtons();
    }
  }

  /* ================================================================
   * 設定画面
   * ================================================================ */
  var ROWS = [
    { k: 'prepare', label: '準備時間',       kind: 'time', min: 0,  max: 300, step: 5 },
    { k: 'rounds',  label: 'ラウンド数',     kind: 'int',  min: 1,  max: 99,  step: 1 },
    { k: 'round',   label: 'ラウンド時間',   kind: 'time', min: 5,  max: 599, step: 5 },
    { k: 'rest',    label: '休憩時間',       kind: 'time', min: 0,  max: 599, step: 5 },
    { k: 'warn',    label: '拍子木(残り秒)', kind: 'sec',  min: 0,  max: 60,  step: 5 },
    { k: 'beep3',   label: 'ラスト3秒ピッ',  kind: 'toggle' },
    { k: 'buzz30',  label: '残り30秒ブザー', kind: 'toggle' },
    { k: 'secOut',  label: 'セコンドアウト(休憩10秒前)', kind: 'toggle' },
    { k: 'min1',    label: 'セコンド「1分経過」', kind: 'toggle' },
    { k: 'last1',   label: 'セコンド「ラスト1分」', kind: 'toggle' },
    { k: 'last30',  label: 'セコンド「ラスト30」', kind: 'toggle' },
    { k: 'intro',   label: '準備開始コール(SHOWTIME)', kind: 'toggle' },
    { k: 'sound',   label: '合図の音',       kind: 'seg',
      opts: [['gong', 'ゴング'], ['taiko', '太鼓'], ['both', '両方']] },
    { k: 'voice',   label: 'ラウンドコール', kind: 'toggle' },
    { k: 'voiceName', label: '声の種類(仮の読み上げ)', kind: 'voicepick', stack: true },
    { k: 'shout',   label: 'かけ声',         kind: 'seg', stack: true,
      opts: [['none', 'なし'], ['fight', 'ファイト'], ['box', 'ボックス'], ['hajime', '始め/やめ']] },
    { k: 'vol',     label: '音量',           kind: 'range' },
    { k: 'keepAwake', label: '動作中は画面を消さない', kind: 'toggle' }
  ];
  var updaters = [];

  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) { e.className = cls; }
    if (text !== undefined) { e.textContent = text; }
    return e;
  }

  /* 長押しで連続変更 */
  function holdable(btn, fn) {
    var t1 = null, t2 = null;
    function stop() {
      if (t1) { clearTimeout(t1); t1 = null; }
      if (t2) { clearInterval(t2); t2 = null; }
    }
    function start(e) {
      if (e && e.preventDefault) { e.preventDefault(); }
      stop();
      fn();
      t1 = setTimeout(function () { t2 = setInterval(fn, 90); }, 450);
    }
    btn.addEventListener('touchstart', start, false);
    btn.addEventListener('touchend', stop, false);
    btn.addEventListener('touchcancel', stop, false);
    btn.addEventListener('mousedown', start, false);
    btn.addEventListener('mouseup', stop, false);
    btn.addEventListener('mouseleave', stop, false);
  }

  function valueText(row, v) {
    if (row.kind === 'time') { return fmt(v); }
    if (row.kind === 'int') { return v + 'R'; }
    return v === 0 ? 'OFF' : v + '秒';
  }

  function buildRow(row) {
    var wrap = h('div', row.stack ? 'row stack' : 'row');
    wrap.appendChild(h('span', 'lbl', row.label));
    var ctl = h('div', 'ctl');
    wrap.appendChild(ctl);

    if (row.kind === 'time' || row.kind === 'int' || row.kind === 'sec') {
      var minus = h('button', 'step', '−');
      var val = h('span', 'val', '');
      var plus = h('button', 'step', '+');
      var change = function (dir) {
        cfg[row.k] = clamp(cfg[row.k] + dir * row.step, row.min, row.max);
        onCfgChanged();
        refreshSheet();
      };
      holdable(minus, function () { change(-1); });
      holdable(plus, function () { change(1); });
      ctl.appendChild(minus);
      ctl.appendChild(val);
      ctl.appendChild(plus);
      updaters.push(function () { val.textContent = valueText(row, cfg[row.k]); });
    } else if (row.kind === 'toggle') {
      var tg = h('button', 'toggle', '');
      tg.addEventListener('click', function () {
        cfg[row.k] = !cfg[row.k];
        onCfgChanged();
        refreshSheet();
      }, false);
      ctl.appendChild(tg);
      updaters.push(function () {
        tg.textContent = cfg[row.k] ? 'ON' : 'OFF';
        tg.className = 'toggle' + (cfg[row.k] ? ' on' : '');
      });
    } else if (row.kind === 'seg') {
      var btns = [];
      row.opts.forEach(function (o) {
        var b = h('button', 'segopt', o[1]);
        b.addEventListener('click', function () {
          cfg[row.k] = o[0];
          onCfgChanged();
          refreshSheet();
        }, false);
        ctl.appendChild(b);
        btns.push([o[0], b]);
      });
      updaters.push(function () {
        btns.forEach(function (p) {
          p[1].className = 'segopt' + (cfg[row.k] === p[0] ? ' sel' : '');
        });
      });
    } else if (row.kind === 'voicepick') {
      var vb = h('button', 'chip', '');
      vb.addEventListener('click', function () {
        AudioEngine.unlock();
        var list = [''].concat(AudioEngine.voiceNames());
        var at = list.indexOf(cfg.voiceName);
        cfg.voiceName = list[(at + 1) % list.length];
        onCfgChanged();
        refreshSheet();
        AudioEngine.cancelSpeech();
        var rc = roundCallText(1);
        AudioEngine.say(rc.key, rc.text);
      }, false);
      ctl.appendChild(vb);
      updaters.push(function () {
        vb.textContent = (cfg.voiceName || '自動(男性の声を優先)') + '　▶ タップで切替';
      });
    } else if (row.kind === 'range') {
      var inp = document.createElement('input');
      inp.type = 'range';
      inp.min = 0;
      inp.max = 100;
      inp.addEventListener('input', function () {
        cfg.vol = Number(inp.value) / 100;
        onCfgChanged();
      }, false);
      ctl.appendChild(inp);
      updaters.push(function () { inp.value = Math.round(cfg.vol * 100); });
    }
    return wrap;
  }

  function refreshSheet() {
    for (var i = 0; i < updaters.length; i++) { updaters[i](); }
  }

  function buildSheet() {
    var host = $('sheetBody');
    host.innerHTML = '';
    updaters = [];

    host.appendChild(h('div', 'sec-title', 'プリセット'));
    var pr = h('div', 'presets');
    PRESETS.forEach(function (p) {
      var b = h('button', 'chip', p.name);
      b.addEventListener('click', function () {
        applyPreset(p);
        onCfgChanged();
        refreshSheet();
      }, false);
      pr.appendChild(b);
    });
    host.appendChild(pr);

    host.appendChild(h('div', 'sec-title', 'タイマー'));
    ROWS.forEach(function (row, idx) {
      if (idx === 5) { host.appendChild(h('div', 'sec-title', '音・声')); }
      if (row.k === 'keepAwake') { host.appendChild(h('div', 'sec-title', '画面')); }
      host.appendChild(buildRow(row));
    });

    host.appendChild(h('div', 'sec-title', '音を試す'));
    var tests = h('div', 'tests');
    [
      ['開始の合図', function () { AudioEngine.startSound(); }],
      ['ラウンド終了', function () { AudioEngine.endSound(false); }],
      ['試合終了', function () { AudioEngine.endSound(true); }],
      ['拍子木', function () { AudioEngine.clap(); }],
      ['ブザー', function () { AudioEngine.buzz(); }],
      ['ホイッスル', function () { AudioEngine.whistle(); }],
      ['準備コール', function () { AudioEngine.intro(); }],
      ['1分経過', function () { AudioEngine.playVoice('min1'); }],
      ['ラスト1分', function () { AudioEngine.playVoice('last1'); }],
      ['ラスト30', function () { AudioEngine.playVoice('last30'); }],
      ['ラウンドコール', function () { var rc = roundCallText(1); AudioEngine.say(rc.key, rc.text); }],
      ['かけ声', function () { shoutStart(); }]
    ].forEach(function (t) {
      var b = h('button', 'chip', t[0]);
      b.addEventListener('click', function () { AudioEngine.unlock(); t[1](); }, false);
      tests.appendChild(b);
    });
    host.appendChild(tests);

    /* 音が鳴らなかったとき用: 直近の動作ログを画面に出す (スクリーンショットで教えてもらえる) */
    host.appendChild(h('div', 'sec-title', '音の診断 (鳴らなかったとき用)'));
    var dbtn = h('button', 'chip', '診断ログを表示');
    var dpre = h('pre', 'diag', '');
    dpre.hidden = true;
    dbtn.addEventListener('click', function () {
      dpre.textContent = 'Ver ' + VERSION + '　音の出力=' + AudioEngine.ctxState() +
        '　読み上げ=' + (window.speechSynthesis ? '可' : '不可') + '\n' +
        (diagLog.slice(-40).join('\n') || '(まだログなし)');
      dpre.hidden = false;
      dbtn.textContent = '診断ログを更新';
    }, false);
    host.appendChild(dbtn);
    host.appendChild(dpre);

    host.appendChild(h('div', 'note',
      'Ver ' + VERSION + '\n' +
      '・消音スイッチがONでも鳴る作りですが、音が出ないときはスイッチをOFFにしてみてください。\n' +
      '・使用中は 設定 > 画面表示と明るさ > 自動ロック を「しない」にしてください。\n' +
      '・録音した声や音は audio フォルダに置くと自動で使われます。'));
    host.lastChild.style.whiteSpace = 'pre-line';

    refreshSheet();
  }

  function openSheet() {
    AudioEngine.unlock();
    buildSheet();
    $('sheet').hidden = false;
  }
  function closeSheet() { $('sheet').hidden = true; }

  /* ================================================================
   * 起動
   * ================================================================ */
  function init() {
    elApp = $('app');
    elPhase = $('phase');
    elRoundSeg = $('roundSeg');
    elTimeSeg = $('timeSeg');
    elInfo = $('info');
    elBtnStart = $('btnStart');
    elBtnReset = $('btnReset');
    elBtnSkip = $('btnSkip');
    elBtnSettings = $('btnSettings');

    elBtnStart.addEventListener('click', onStartPressed, false);
    elBtnReset.addEventListener('click', onResetPressed, false);
    elBtnSkip.addEventListener('click', onSkipPressed, false);
    elBtnSettings.addEventListener('click', openSheet, false);
    $('btnClose').addEventListener('click', closeSheet, false);

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        AudioEngine.resumeCtx();
        if (run.status === 'running') { requestWake(); tick(); }
      }
    }, false);

    /* 画面のダブルタップ拡大を防ぐ */
    var lastTouch = 0;
    document.addEventListener('touchend', function (e) {
      var n = Date.now();
      if (n - lastTouch < 350 && e.cancelable) { e.preventDefault(); }
      lastTouch = n;
    }, false);

    AudioEngine.preload();
    AudioEngine.refreshVoices();
    try {
      if (window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = function () { AudioEngine.refreshVoices(); };
      }
    } catch (e) {}
    render();
    updateButtons();

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').then(function () {}, function () {});
      });
    }
  }

  /* テスト用フック (通常は何もしない) */
  if (window.__RT_TEST) {
    window.__RT_TEST.api = {
      init: init,
      pressStart: onStartPressed, pressSkip: onSkipPressed,
      pressReset: onResetPressed,
      getLog: function () { return diagLog; },
      getRun: function () { return run; },
      getSegs: function () { return segs; },
      setCfg: function (o) { for (var k in o) { if (o.hasOwnProperty(k)) { cfg[k] = o[k]; } } onCfgChanged(); },
      buildSegments: buildSegments,
      segSVG: segSVG,
      tick: tick,
      applyPreset: applyPreset, presets: PRESETS, getCfg: function () { return cfg; }
    };
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, false);
  } else {
    init();
  }
})();
