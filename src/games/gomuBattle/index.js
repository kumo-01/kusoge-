// いぬいぬゴム鉄砲バトル: 犬になって輪ゴム鉄砲で撃ち合う、一人称視点の 3D ゲーム（3 ラウンドの合計点）。
//
// 計算はホスト（sim.js）。自分の犬の移動だけは自分の端末で計算してホストへ送る（撃ち合いの操作感のため）。
// 撃つときは、自分の画面に見えているとおりの向きで撃ち、ホストへ「撃った」を送る（当たりはホストが決める）。
// ゲストの画面の輪ゴムは、ホストから届いた「撃った」をもとに、同じ計算で飛ばして見せる（当たって消えるのはホストの知らせで）。

import { PLAYERS } from '../../screens/common.js';
import { device } from '../../core/device.js';
import { GomuSim } from './sim.js';
import { ARENAS, segmentHit, groundY } from './arena.js';
import { createBody, stepMove, stepBand, bandSpec, aimDir, eyeOf, heightOf, movableBox, segCylinder, rayCylinder, hitDamage, isHead } from './physics.js';
import { GomuWorld } from './world.js';
import { GomuHud } from './hud.js';
import { packPilot, unpackPilot, packState, unpackState, packBin, unpackBin, toB64, fromB64, packFire, packRemoteHit, unpackGameBin, packInts, unpackInts, packEvents, unpackEvents } from './net.js';
import { GUN, PLAYER, ITEM, ITEMS, ITEM_INFO, ROUND, BOT, WEAPON, WEAPONS, noAmmoProof, MODE, TEAMS, teamList, BOSS, HAIRBALL, BOT_DOGS, BOMB_COUNT, TREAT, FUN, EXTRA, MINE } from './constants.js';
import { getSens } from './prefs.js';
import { hunt } from './secret.js';
import { ROOM } from './arena.js';
import { canSee } from './arena.js';

/** 一人称の手（前足）の色。犬の形は dogKart/dog.js と同じ */
const FUR = { shiba: 0xf2a04b, corgi: 0xe8893a, poodle: 0xfff3f6, pug: 0xead1a4, chihuahua: 0xe9c08a, dachs: 0xb5622e, husky: 0x8d97aa, beagle: 0xc98a4b, golden: 0xf0c060, doberman: 0x2d2d38 };

const SLOT_CSS = ['#ff4d5e', '#3d8bff', '#ff5fb0', '#22b573'];

// キーボードで向きを変える速さ（ラジアン/秒）。押し始めはゆっくり（細かく狙える）、押し続けると速くなる
const KEY_TURN_MIN = 1.1;
const KEY_TURN_MAX = 3.2;
const KEY_PITCH_MIN = 0.7;
const KEY_PITCH_MAX = 1.6;
const KEY_RAMP = 0.4; // 速くなりきるまでの秒数
const LOOK = 0.0024; // マウスの感度（ラジアン / ピクセル）
const TOUCH_LOOK = 0.006; // タッチの感度（ゆっくりなぞると細かく、速くなぞると大きく回る）
// タッチで指を 100 動かしたときに視点が動く割合（武器ごと。重い武器ほどゆっくり）
const TOUCH_LOOK_MUL = { [WEAPON.NORMAL]: 0.8, [WEAPON.SNIPER]: 0.7, [WEAPON.RIFLE]: 0.6 };
const AIM_RANGE = 45; // 照準が相手に重なっているかを調べる距離
const PITCH_MAX = 1.35;

export function createGame() {
  return new GomuGame();
}

class GomuGame {
  start(ctx) {
    this.ctx = ctx;
    this.isHost = ctx.isHost;
    this.me = ctx.playerIndex;
    this.humans = ctx.players.length;
    this.nBots = Math.max(0, Math.min(BOT.MAX, ctx.options?.bots ?? 2));
    this.n = this.humans + this.nBots;
    this.mode = [MODE.TEAM, MODE.BOSS].includes(ctx.options?.mode) ? ctx.options.mode : MODE.FFA;
    // チーム（準備画面で組んだもの。なければ交互）
    this.teams = teamList(this.mode, ctx.options?.teams, ctx.players, this.nBots);
    const names = ctx.getNames?.() || [];
    this.idents = Array.from({ length: this.n }, (_, i) => {
      if (i < this.humans) {
        const slot = ctx.players[i];
        const p = PLAYERS[slot] || PLAYERS[0];
        return { slot, kind: p.kind, name: names[slot] || p.name, css: SLOT_CSS[slot] || '#999', bot: false };
      }
      const b = BOT_DOGS[(i - this.humans) % BOT_DOGS.length];
      return { slot: null, kind: b.kind, name: `${b.name}（CPU）`, css: b.css, bot: true };
    });
    this.paused = false;
    this.sens = getSens(); // 視点の感度（この端末の設定。準備画面で変える）
    this.seenEv = new Set();
    this.netEvents = [];
    this.evSeq = 0;
    this.bands = []; // ゲスト: 見せる輪ゴム
    this.cid = 0;
    this._judged = new Set(); // 自分の画面で当てた輪ゴム（ゲスト）
    this.buffer = []; // ゲスト: 受け取った要約（ほかの犬を滑らかに動かすため）
    this.last = null;
    this.round = -1;
    this.pilot = { ...createBody(), weapon: WEAPON.NORMAL, ammo: GUN.AMMO, reload: 0, fireCd: 0, sp: 0, spN: 0, g: -1, moving: false };
    this.zoom = false; // のぞいている（どの武器でも）
    this._fov = 72;
    this._bossView = null;
    this.prevPos = null;
    this.fireHeld = false;
    this.shakeT = 0;
    this._fired = false;
    this._sendN = 0;
    this._seq = 0;
    this._finished = false;
    this._smooth = []; // ホスト: ほかの人の犬の見た目の位置（報告は毎秒 30 回なので、なめらかにする）
    this._hurtDirs = []; // { x, z, t } 撃ってきた場所と残り時間
    this._frame = 0;
    this._starT = []; // 無敵スターの残り（見た目のため。番号ごと）
    this._keyHeld = 0; // 矢印キーを押し続けている秒数
    this._onTarget = false;
    try {
      this.world = new GomuWorld(ctx.container);
      // チーム戦は、足もとの輪の色をチームの色に
      const colors = this.idents.map((d, i) => (this.mode === MODE.TEAM ? TEAMS[this._team(i)].hex : parseInt(d.css.slice(1), 16)));
      // 人の犬は背中に旗（見た目だけ。当たり判定は変わらない）
      this.world.ensureDogs(this.idents.map((d) => d.kind), colors, this.idents.map((d, i) => (d.bot ? null : colors[i])));
    } catch (err) {
      console.warn('[gomu] 3D を始められませんでした', err);
      this.world = null;
    }
    this.hud = new GomuHud(ctx.container, { touch: device.coarse, mode: this.mode });
    this.hud.onPick = (w) => this._pickWeapon(w);
    if (this.hud.touch) this.hud.touch.onZoom = () => (this.zoom = !this.zoom);
    this.hud.itemBox.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this._wantItem = true;
    });
    this._bindMouse();
    if (this.isHost) {
      this.sim = new GomuSim({ humans: this.humans, bots: this.nBots, mode: this.mode, teams: this.teams, pick: true });
      // ゲストが撃った輪ゴムの当たりは、撃った人の画面で決める（その人が見ているとおりに当たる。遅れがない）
      this.sim.clientJudge = (i) => i > 0 && i < this.humans && i !== this.me;
      // ホストだけの小さなボタン（ホストの端末だけの設定）: 選ばれた人を CPU が何よりも先に狙う。ひとりのときは使わない
      this.sim.huntTarget = hunt.on && this.humans > 1 ? ctx.players.indexOf(hunt.slot) : -1;
      this._hostEvents(this.sim.drainEvents());
    }
  }

  // ---- 入力（マウス: 画面をクリックすると視点を固定。動かすと向きが変わる） ----
  _bindMouse() {
    const cv = this.world?.renderer.domElement || this.ctx.container;
    this._cv = cv;
    this._onDown = (e) => {
      if (e.pointerType !== 'mouse' || this.paused) return;
      if (document.pointerLockElement !== cv) {
        if (this.phase === 'pick') return; // 武器を選ぶ間はマウスを固定しない（カーソルでカードを押す）
        cv.requestPointerLock?.()?.catch?.(() => {});
        return;
      }
      if (e.button === 0) this.fireHeld = true;
      if (e.button === 2) this._rightZoom = true; // 右クリックを押している間はのぞく（スナイパー）
    };
    // ボタンをもう 1 つ押したとき（右クリックでのぞきながら左クリックで撃つ など）は、pointerdown が来ないで
    // pointermove だけが来る。押されているボタン（buttons）をそのまま写す
    this._onButtons = (e) => {
      if (e.pointerType !== 'mouse' || this.paused || document.pointerLockElement !== cv || e.button < 0) return;
      this.fireHeld = !!(e.buttons & 1);
      this._rightZoom = !!(e.buttons & 2);
    };
    this._onUp = (e) => {
      if (e.button === 0) this.fireHeld = false;
      if (e.button === 2) this._rightZoom = false;
    };
    this._onCtx = (e) => e.preventDefault();
    cv.addEventListener('contextmenu', this._onCtx);
    this._onMove = (e) => {
      if (document.pointerLockElement !== cv || this.paused) return;
      const k = LOOK * (this._fov / 72) * this.sens; // のぞいているときはゆっくり回る。感度はこの端末の設定
      this._turn(e.movementX * k, e.movementY * k);
    };
    this._onLock = () => {
      if (document.pointerLockElement !== cv) this.fireHeld = false;
    };
    cv.addEventListener('pointerdown', this._onDown);
    cv.addEventListener('pointermove', this._onButtons);
    window.addEventListener('mouseup', this._onUp);
    document.addEventListener('mousemove', this._onMove);
    document.addEventListener('pointerlockchange', this._onLock);
  }

  _turn(dx, dy) {
    const p = this.pilot;
    p.yaw -= dx;
    p.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, p.pitch - dy));
  }

  // ---- 状態 ----
  /** 自分の犬の、ホストが持っている状態（体力・倒れた・ゴム切れなど） */
  _myRec() {
    if (this.isHost) return this.sim.s.players[this.me];
    return this.last?.players[this.me] || null;
  }

  get phase() {
    return this.isHost ? this.sim.s.phase : this.last?.phase || 'intro';
  }

  get roundT() {
    if (this.isHost) return this.sim.s.t;
    if (!this.last) return -ROUND.INTRO;
    return this.last.t + (this.paused ? 0 : Math.min(0.5, (performance.now() - this._lastAt) / 1000));
  }

  get arena() {
    // 会場の配列は「はじめて使うときに作る」仕組みで、読むたびに少し重い。ラウンドが変わったときだけ読み直す
    const r = Math.max(0, this.round);
    if (this._arenaR !== r) {
      this._arenaR = r;
      this._arena = ARENAS[r % ARENAS.length];
    }
    return this._arena;
  }

  /** ぶつかる物すべて（家具 + 押せるもの）。ホストは計算の正本、ゲストは自分の手元の写し */
  get cw() {
    if (this.isHost) return this.sim.cw;
    return (this._gcw ||= { boxes: [...this.arena.boxes, ...this.mov], water: this.arena.water, terrain: this.arena.terrain, terrainTop: this.arena.terrainTop, floorY: this.arena.floorY, pads: this.arena.pads, pipes: this.arena.pipes, geysers: this.arena.geysers });
  }

  /** 押せるもの（ホストは計算の正本、ゲストは手元の写し） */
  get movList() {
    return this.isHost ? this.sim.s.mov || [] : this.mov;
  }

  _setRound(r) {
    if (r === this.round) return;
    this.round = r;
    this.bands = [];
    this.buffer = [];
    this._starT = [];
    this._bombLocal = BOMB_COUNT; // ゲスト: 自分の残りの爆弾（投げた瞬間に減らす。ホストの数とずれたら合わせる）
    this._myMines = []; // 自分が置いた地雷（自分にだけ見える目印）
    this._minePend = []; // ゲスト: 置いたけれど、まだホストの数に入っていない地雷（置いた時刻）
    this.world?.setMyMines([]);
    this._nemesis = -1; // 自分を倒した相手（リベンジの印。ラウンドごとにやり直し）
    this._pings = []; // 遠吠えした犬の場所（ミニマップに少しの間）
    this._bombAim = false;
    this.mov = (this.arena.movables || []).map(movableBox);
    this._gcw = null;
// 次の会場は、手があいたときに先に作っておく（ラウンドの変わり目で固まらないように）
    const idle = globalThis.requestIdleCallback || ((f) => setTimeout(f, 3000));
    idle(() => void ARENAS[(r + 1) % ARENAS.length], { timeout: 8000 });
    this.world?.setArena(ARENAS[r % ARENAS.length], r % 3); // 1 ラウンド目は朝、2 は昼、3 は夜（街灯がつく）
    // 暗視ゴーグルは夜だけ使い方を出す（ラウンドが変わったら外す）
    this.nv = false;
    this.world?.setNightVision(false);
    this.hud.setNightVision(false, r % 3 === 2);
  }

  /** 武器を選ぶ（ラウンドの前の選択画面） */
  _pickWeapon(w) {
    if (this.phase !== 'pick') return;
    this.ctx.sound.play('click');
    if (this.isHost) {
      this.sim.pickWeapon(this.me, w);
      this._hostEvents(this.sim.drainEvents());
    } else {
      this._pickedLocal = w; // 返事が来るまで、選んだものを見せておく
      this.ctx.sendGameMessage({ t: 'w', w });
    }
  }

  /** 自分の犬を (x, y, z) へ（出発・復活） */
  _placePilot(x, y, z, yaw, g) {
    Object.assign(this.pilot, createBody(x, z, yaw), { y, g, ammo: WEAPONS[this.pilot.weapon].ammo, reload: 0, fireCd: 0 });
    this.prevPos = null;
  }

  // ---- 1 tick ----
  update(dt) {
    if (this.paused) return;
    if (!this.isHost && !this.last) return; // 最初の要約が届くまで待つ
    const i = this.ctx.input;
    const t = this.hud.touch;
    const tk = t ? t.take() : { jump: false, dash: false, item: false, bark: false, nv: false };
    const rec = this._myRec();
    const phase = this.phase;
    const dead = !!rec && rec.dead > 0;
    const act = phase === 'play' && !dead;
    const p = this.pilot;
    // 武器: ホストが持っている自分の武器に合わせる（選び直したら弾も入れ直す）
    const wpn = rec?.weapon ?? WEAPON.NORMAL;
    if (p.weapon !== wpn) {
      p.weapon = wpn;
      p.ammo = WEAPONS[wpn].ammo;
      p.reload = 0;
      p.fireCd = 0;
    }
    if (phase === 'pick') {
      // 武器を選ぶ間は、マウスの固定を外してカーソルを出す（カードを押して選べるように）
      if (document.pointerLockElement === this._cv) {
        document.exitPointerLock?.();
        this.fireHeld = false;
        this._rightZoom = false;
      }
      if (i.consume('Digit1', 'Numpad1')) this._pickWeapon(WEAPON.NORMAL);
      if (i.consume('Digit2', 'Numpad2')) this._pickWeapon(WEAPON.SNIPER);
      if (i.consume('Digit3', 'Numpad3')) this._pickWeapon(WEAPON.RIFLE);
    }
    // のぞく（スナイパー・ライフル）: 右クリックか Z を押している間、タッチはボタンで切り替え
    const canZoom = WEAPONS[p.weapon].zoomFov != null && act;
    const zoomKey = this._rightZoom || i.isDown('KeyZ');
    this.zoom = canZoom && (zoomKey || (!!t && this.zoom));
    // 移動
    const fx = (i.isDown('KeyD') ? 1 : 0) - (i.isDown('KeyA') ? 1 : 0) + (t ? t.mx : 0);
    const fz = (i.isDown('KeyW') ? 1 : 0) - (i.isDown('KeyS') ? 1 : 0) + (t ? t.mz : 0);
    // キーボードだけでも遊べるように: 矢印キーで向き（← → で左右、↑ ↓ で上下）
    if (!this.paused) {
      const kx = (i.isDown('ArrowRight') ? 1 : 0) - (i.isDown('ArrowLeft') ? 1 : 0);
      const ky = (i.isDown('ArrowDown') ? 1 : 0) - (i.isDown('ArrowUp') ? 1 : 0);
      this._keyHeld = kx || ky ? this._keyHeld + dt : 0;
      const ramp = Math.min(1, this._keyHeld / KEY_RAMP);
      const zk = this._fov / 72;
      if (kx || ky) this._turn(kx * (KEY_TURN_MIN + (KEY_TURN_MAX - KEY_TURN_MIN) * ramp) * dt * zk, ky * (KEY_PITCH_MIN + (KEY_PITCH_MAX - KEY_PITCH_MIN) * ramp) * dt * zk);
    }
    const jump = i.consume('Space') || tk.jump;
    // 走る: Shift（または Q）を押している間（ゲージがあるだけ）。タッチは「走る」ボタンで切り替え
    const dash = i.isDown('ShiftLeft') || i.isDown('ShiftRight') || i.isDown('KeyQ') || !!t?.run;
    const crouch = i.isDown('KeyC') || !!t?.crouch;
    const wantItem = i.consume('KeyE') || tk.item || this._wantItem;
    this._wantItem = false;
    const slow = !act ? 0 : rec?.stuck > 0 ? 0 : rec?.stun > 0 ? PLAYER.STUN_SPEED : 1;
    this._keepPrev(p);
    this.cw.clock = this._clock(); // 間欠泉の時刻
    const mv = stepMove(p, act ? { fx, fz, jump, dash, crouch } : { crouch: false }, dt, this.cw, slow);
    if (mv.dashed) this.ctx.sound.play('boost');
    if (mv.pad) this.ctx.sound.play('pad'); // 加速パネル
    if (mv.warped) {
      this.ctx.sound.play('warp'); // ワープ土管
      this._keepPrev(p);
      this.world?.warpFx?.(p.x, p.y, p.z);
    }
    if (mv.geyser) this.ctx.sound.play('geyser'); // 間欠泉
    if (mv.slid) this.ctx.sound.play('slip'); // スライディング
    if (mv.bounced) this.ctx.sound.play('pad'); // トランポリン
    // 遠吠え（V。タッチは「ワン」ボタン）
    if (i.consume('KeyV') || tk.bark) this._bark();
    // 暗視ゴーグル（N。タッチは「暗視」ボタン）
    if (i.consume('KeyN') || tk.nv) {
      this.nv = !this.nv;
      this.world?.setNightVision(this.nv);
      this.hud.setNightVision(this.nv, this.round % 3 === 2);
      this.ctx.sound.play('nv');
    }
    // 走っている・加速パネル: 画面のふちに集中線
    this.hud.speedLines(p.padT > 0 ? 1 : p.sprint ? 0.55 : 0);
    if (t?.run && p.stam <= 0) t.setRun(false); // ゲージが空になったら走るのをやめる
    // 爆弾: G（タッチは爆弾ボタン）を押している間は飛ぶ道を見せ、離したら投げる
    p.bombCd = Math.max(0, (p.bombCd || 0) - dt);
    // 地雷: T（タッチは「地雷」）で足もとに置く
    if ((i.consume('KeyT') || tk.mine) && act) this._placeMine(rec);
    const bombHeld = i.isDown('KeyG') || !!t?.bomb;
    if (this._bombAim && !bombHeld && act && p.bombCd <= 0) this._throwBomb();
    this._bombAim = bombHeld && act && this._bombsLeft(rec) > 0;
    p.moving = Math.hypot(p.vx, p.vz) > 0.6;
    // 輪ゴム（弾数は自分の端末で数える）
    p.fireCd = Math.max(0, p.fireCd - dt);
    if (p.reload > 0) {
      p.reload = Math.max(0, p.reload - dt);
      if (p.reload === 0) p.ammo = WEAPONS[p.weapon].ammo;
    }
    // 撃つ: クリック（マウス固定中）・発射ボタン・F / Enter キー、または画面のタップ（1 発。すぐ撃てないときは少しだけ待つ）
    if (t?.takeTap()) this._tapFire = 0.3;
    if (i.consume('Enter', 'NumpadEnter')) this._tapFire = 0.3;
    this._tapFire = Math.max(0, (this._tapFire || 0) - dt);
    const firing = this.fireHeld || !!t?.fire || i.isDown('KeyF') || this._tapFire > 0;
    if (firing && act && (!(rec?.noAmmo > 0) || noAmmoProof(p.weapon)) && p.reload <= 0 && p.fireCd <= 0 && p.ammo > 0) {
      this._fire();
      this._tapFire = 0;
    }
    if (i.consume('KeyR') && p.ammo < WEAPONS[p.weapon].ammo && p.reload <= 0) p.reload = WEAPONS[p.weapon].reload; // 自分で補充
    if (wantItem && act && rec?.item) this._useItem();
    this.shakeT += dt;
    // 自分の位置をホストへ
    if (this.isHost) {
      // 自分の犬の位置をそのまま渡す（毎 tick 写しを作らない。読むのは位置・向き・姿勢だけ）
      const pr = (this._pilotRep ||= {});
      pr.x = p.x;
      pr.y = p.y;
      pr.z = p.z;
      pr.yaw = p.yaw;
      pr.pitch = p.pitch;
      pr.crouch = p.crouch;
      pr.moving = p.moving;
      pr.ground = p.ground;
      pr.g = this.sim.s.players[this.me].g;
      this.sim.setPilot(this.me, pr);
      this.sim.step(dt);
      this._hostEvents(this.sim.drainEvents());
      if (this.sim.s.phase === 'done' && !this._finished) {
        this._finished = true;
        this.ctx.finish(this.result());
      }
    } else {
      // 自分の位置は、変わった tick は毎回（毎秒 60 回。ホストの計算・ほかの人の画面への遅れを減らす）、
      // 止まっている間は 4 tick に 1 回だけ送る（受け取り確認は続けて届けたいので、止めはしない）
      // 動いている間は毎秒 20 回。
      // 伏せ・ジャンプ・着地・復活のように、状態が変わった tick はすぐに送る。止まっている間は 4 tick に 1 回
      this._seq++;
      const pk = packPilot(p);
      const key = pk.join(',');
      const flags = pk[9] | (pk[10] << 8);
      this._pilotAcc = (this._pilotAcc || 0) + 1;
      let send;
      if (key === this._pilotKey) {
        this._pilotIdle = (this._pilotIdle | 0) + 1;
        send = this._pilotIdle === 1 || this._pilotIdle % 6 === 0 || (this._gotEv && this._pilotIdle % 3 === 0); // 止まっている間は毎秒 10 回（知らせが届いたら、確認を早く返す）
      } else {
        this._pilotIdle = 0;
        send = flags !== this._pilotFlags || this._pilotAcc >= 2; // 毎秒 30 回（ホストは報告のあいだを、報告の tick から出した速さで進める）
      }
      this._pilotKey = key;
      this._pilotFlags = flags;
      if (send) {
        this._pilotAcc = 0;
        this._gotEv = false;
        this.ctx.sendInput(this._seq, pk); // 番号 = この端末の tick（ホストが報告の間隔を正確に知るため）
      }
      this._stepGuestBands(dt);
    }
  }

  /** 前の tick の自分の位置（描画で間をつなぐ）。入れ物は使い回す */
  _keepPrev(p) {
    const q = (this._prevBuf ||= {});
    q.x = p.x;
    q.y = p.y;
    q.z = p.z;
    q.crouch = p.crouch;
    this.prevPos = q;
  }

  /** 照準ぶれの揺れ（ラジアン） */
  _shake() {
    const rec = this._myRec();
    if (!(rec?.shake > 0)) return [0, 0];
    const t = this.shakeT;
    return [Math.sin(t * 6.3) * 0.09 + Math.sin(t * 15.1) * 0.03, Math.sin(t * 5.1 + 1) * 0.06 + Math.sin(t * 13.7) * 0.02];
  }

  _aim() {
    const p = this.pilot;
    const [sx, sy] = this._shake();
    const o = [p.x, p.y + eyeOf(p), p.z];
    return { o, d: aimDir(p.yaw + sx, Math.max(-PITCH_MAX, Math.min(PITCH_MAX, p.pitch + sy))) };
  }

  _fire() {
    const p = this.pilot;
    const kind = p.sp && p.spN > 0 ? p.sp : 0;
    const W = WEAPONS[p.weapon];
    p.ammo--;
    p.fireCd = W.gap;
    if (p.ammo <= 0) p.reload = W.reload;
    if (kind) {
      p.spN--;
      if (p.spN <= 0) p.sp = 0;
    }
    const cid = ++this.cid;
    const { o, d } = this._aim();
    this._fired = true;
    this.ctx.sound.play('throw');
    if (this.isHost) {
      this.sim.fire(this.me, o, d, kind, cid);
      return;
    }
    // バイナリで送る（約 25 バイト。JSON の約 1/5）。送れない通信なら JSON
    if (!this.ctx.sendGameBinary?.(packFire(o, d, kind, cid))) this.ctx.sendGameMessage({ t: 'f', o: o.map((v) => Math.round(v * 1000) / 1000), d: d.map((v) => Math.round(v * 10000) / 10000), k: kind, c: cid });
    // 自分の画面ではすぐに飛ばす（ホストの知らせが来たら、それと結びつける）
    const yaw = Math.atan2(d[0], d[2]);
    const pitch = Math.asin(d[1]);
    const spec = bandSpec(kind, p.weapon);
    const offs = kind === ITEM.TRIPLE ? [-ITEMS.TRIPLE_SPREAD, 0, ITEMS.TRIPLE_SPREAD] : [0];
    offs.forEach((off, idx) => {
      const v = aimDir(yaw + off, pitch);
      this.bands.push({ id: 0, cid: cid * 4 + idx, o: this.me, kind, w: spec.w, mul: spec.mul, ox: o[0], oy: o[1], oz: o[2], g: spec.g, x: o[0] + v[0] * GUN.MUZZLE, y: o[1] + v[1] * GUN.MUZZLE - 0.08, z: o[2] + v[2] * GUN.MUZZLE, vx: v[0] * spec.speed, vy: v[1] * spec.speed, vz: v[2] * spec.speed, r: spec.r, bounce: spec.bounce, life: spec.life, age: 0, mine: performance.now() });
    });
  }

  /** いまの突風（ホストは計算、ゲストは配信） */
  _windNow() {
    return this.isHost ? this.sim.s.wind : this.last?.wind;
  }

  /** 遠吠え（「ワン！」） */
  _bark() {
    if (this.isHost) this.sim.bark(this.me);
    else this.ctx.sendGameMessage({ t: 'k' });
  }

  /** 自分の残りの爆弾（ホストは計算の数。ゲストは投げた瞬間に減らした数と、ホストの数の少ない方） */
  _bombsLeft(rec) {
    const host = rec?.bombs ?? BOMB_COUNT;
    if (this.isHost) return host;
    // ホストが断った（数が戻った）ときは、しばらくしてホストの数に合わせる
    if (host > this._bombLocal) {
      this._bombFix = (this._bombFix || 0) + 1;
      if (this._bombFix > 90) this._bombLocal = host;
    } else this._bombFix = 0;
    this._bombLocal = Math.min(this._bombLocal ?? BOMB_COUNT, host);
    return this._bombLocal;
  }

  /** 自分の残りの地雷（ゲストは、置いたばかりでホストの数にまだ入っていない分を引く） */
  _minesLeft(rec) {
    const host = rec?.mines ?? MINE.START;
    if (this.isHost) return host;
    const now = performance.now();
    this._minePend = (this._minePend || []).filter((at) => now - at < 1000);
    return Math.max(0, host - this._minePend.length);
  }

  /** 地雷を足もとに置く（自分にだけ見える目印を出す。ほかの人には知らせない） */
  _placeMine(rec) {
    const now = performance.now();
    if (this._minesLeft(rec) <= 0 || now - (this._mineAt || 0) < 400) return;
    this._mineAt = now;
    const p = this.pilot;
    const pos = [p.x, p.y, p.z];
    const cid = ++this.cid;
    if (this.isHost) {
      if (!this.sim.placeMine(this.me, pos, cid)) return;
    } else {
      this._minePend.push(now);
      this.ctx.sendGameMessage({ t: 'mn', o: pos.map((v) => Math.round(v * 1000) / 1000), c: cid });
    }
    this._myMines.push({ c: cid, x: p.x, y: p.y, z: p.z, at: now });
    this.world?.setMyMines(this._myMines);
    this.hud.pushFeed('💣 地雷を置いた（自分にだけ見える）', 'mine');
  }

  /** 爆弾を投げる（ラウンドの始めに 10 個。ときどき 2 個ふえる） */
  _throwBomb() {
    const p = this.pilot;
    const { o, d } = this._aim();
    p.bombCd = WEAPONS[WEAPON.BOMB].gap;
    this._fired = true;
    this.ctx.sound.play('throw');
    if (this.isHost) {
      this.sim.throwBomb(this.me, o, d);
      return;
    }
    const cid = ++this.cid;
    this._bombLocal = Math.max(0, (this._bombLocal ?? BOMB_COUNT) - 1);
    this.ctx.sendGameMessage({ t: 'g', o: o.map((v) => Math.round(v * 1000) / 1000), d: d.map((v) => Math.round(v * 10000) / 10000), c: cid });
    // 自分の画面ではすぐに飛ばす（爆発はホストの知らせで）
    const spec = bandSpec(0, WEAPON.BOMB);
    this.bands.push({ id: 0, cid: cid * 4, o: this.me, kind: 0, w: spec.w, mul: 1, ox: o[0], oy: o[1], oz: o[2], g: spec.g, x: o[0] + d[0] * GUN.MUZZLE, y: o[1] + d[1] * GUN.MUZZLE - 0.08, z: o[2] + d[2] * GUN.MUZZLE, vx: d[0] * spec.speed, vy: d[1] * spec.speed, vz: d[2] * spec.speed, r: spec.r, bounce: 0, life: spec.life, age: 0, mine: performance.now() });
  }

  _useItem() {
    const { o, d } = this._aim();
    if (this.isHost) this.sim.useItem(this.me, o, d);
    else this.ctx.sendGameMessage({ t: 'u', o, d });
  }

  /**
   * ゲスト: 見せる輪ゴムを進める。自分が撃った輪ゴムは、自分の画面に見えている相手に当たったら、その場で当たり（ホストへ知らせる）。
   * ほかの人の輪ゴムが消えるのはホストの知らせで（届かなければ時間で消す）
   */
  _stepGuestBands(dt) {
    const st = this.last;
    const views = this.bands.some((b) => b.o === this.me) ? this._remoteViews() : null;
    const target = (b) => {
      if (b.kind !== ITEM.HOMING || !st) return null;
      let best = null;
      let bd = ITEMS.HOMING_RANGE;
      const sp = Math.hypot(b.vx, b.vy, b.vz) || 1;
      for (const q of st.players) {
        if (q.i === b.o || q.dead > 0) continue;
        const pos = q.i === this.me ? this.pilot : q;
        const tx = pos.x - b.x;
        const ty = pos.y + 0.5 - b.y;
        const tz = pos.z - b.z;
        const dd = Math.hypot(tx, ty, tz);
        if (dd > bd || (tx * b.vx + ty * b.vy + tz * b.vz) / (dd * sp) < Math.cos(ITEMS.HOMING_CONE)) continue;
        bd = dd;
        best = { x: pos.x, y: pos.y + 0.5, z: pos.z };
      }
      return best;
    };
    for (let n = this.bands.length - 1; n >= 0; n--) {
      const b = this.bands[n];
      const ax = b.x;
      const ay = b.y;
      const az = b.z;
      const res = stepBand(b, dt, this.cw, target, this.last?.wind);
      if (b.o === this.me && b.w !== WEAPON.BOMB && views && this._localHit(b, ax, ay, az, views)) {
        this.bands.splice(n, 1);
        continue;
      }
      // 猫に当たった輪ゴムは、ホストの知らせを待たずに見た目だけ消す（当たりはホストが決める）
      const bv = this._bossView;
      if (bv && bv.hp > 0 && b.o >= 0 && segCylinder(ax, ay, az, b.x, b.y, b.z, bv, BOSS.HEIGHT, BOSS.HIT_RADIUS + b.r) >= 0) {
        this.world?.burst(b.x, b.y, b.z, 0xffd23f, 8, 2, 0.06);
        this.bands.splice(n, 1);
        continue;
      }
      if (res === 'end' || b.age > b.life + 0.5) {
        if (b.age < b.life) {
          this.world?.burst(b.x, b.y, b.z, 0xffffff, 4, 1.5, 0.04);
          if (b.w !== WEAPON.BOMB) this._impactMark(b.x, b.y, b.z);
        }
        this.bands.splice(n, 1);
      }
    }
  }

  /** 自分の輪ゴムが、画面に見えている相手（views）に当たったか。当たったら、その場で印を出してホストへ知らせる */
  _localHit(b, ax, ay, az, views) {
    let hit = -1;
    let ht = 2;
    views.forEach((q, i) => {
      if (!this._foes(this.me, i) || !q || q.dead > 0 || q.inv > 0) return;
      const t = segCylinder(ax, ay, az, b.x, b.y, b.z, q, heightOf(q), PLAYER.HIT_RADIUS + b.r);
      if (t >= 0 && t < ht) {
        ht = t;
        hit = i;
      }
    });
    if (hit < 0) return false;
    const hx = ax + (b.x - ax) * ht;
    const hy = ay + (b.y - ay) * ht;
    const hz = az + (b.z - az) * ht;
    if (!this.ctx.sendGameBinary?.(packRemoteHit(b.cid, hit, [hx, hy, hz]))) this.ctx.sendGameMessage({ t: 'h', c: b.cid, v: hit, p: [hx, hy, hz].map((x) => Math.round(x * 1000) / 1000) });
    this.hud.hitMarker(false);
    const head = isHead(views[hit], hy);
    this.hud.dmgPop(hitDamage(b.w, Math.hypot(hx - b.ox, hy - b.oy, hz - b.oz), b.mul, head), head);
    this.ctx.sound.play(head ? 'headshot' : 'pickup');
    this.world?.burst(hx, hy, hz, 0xffd23f, 12, 3, 0.07);
    this._judged.add(b.cid); // ホストからの「当たった」の知らせで、印と音を 2 回出さない
    return true;
  }

  // ---- 起きたこと ----
  /** ホスト: 計算で起きたことを、自分の画面に反映して、ゲストへ配る準備をする */
  _hostEvents(evs) {
    for (const e of evs) {
      // 壁・地面で止まった輪ゴムは、ゲストも自分の画面で同じ計算をして消すので、知らせない（爆弾は知らせる）
      if (e.t === 'end' && e.wl) continue;
      e.sq = ++this.evSeq; // 知らせの通し番号（取りこぼし・重なりを見分ける）。e.id は輪ゴム・煙・ガムの番号、e.n は連続撃破の数・残りの発数のまま
      // 順番どおり確実に届く通信（中継）なら 1 回、取りこぼしのある P2P の高速チャンネルなら 3 回続けて載せる
      this.netEvents.push({ e, n: this.ctx.reliableInput ? 1 : 3 });
    }
    if (this.netEvents.length > 300) this.netEvents.splice(0, this.netEvents.length - 300);
    this._handleEvents(evs);
  }

  _handleEvents(evs) {
    const name = (i) => this.idents[i]?.name || '?';
    for (const e of evs) {
      switch (e.t) {
        case 'round':
          this._setRound(e.r);
          break;
        case 'spawn':
          if (this.phase === 'play') this.world?.beam(e.x, e.y, e.z, e.i === this.me ? 0xfff3c4 : 0xcfe8ff); // 復活の光の柱
          if (e.i === this.me) {
            const first = this.pilot.g < 0;
            this._placePilot(e.x, e.y, e.z, e.yaw, e.g);
            if (!first && this.phase === 'play') this.ctx.sound.play('respawn');
          }
          break;
        case 'shot':
          if (e.o !== this.me && Math.hypot(e.x - this.pilot.x, e.z - this.pilot.z) < 60) this.world?.muzzle(e.x, e.y, e.z); // 撃った光
          if (!this.isHost) this._guestShot(e);
          else if (e.o !== this.me) this._near(e) && this.ctx.sound.play('throw');
          break;
        case 'end': {
          if (!this.isHost) {
            const k = this.bands.findIndex((b) => b.id === e.id);
            if (k >= 0) this.bands.splice(k, 1);
          }
          this.world?.burst(e.x, e.y, e.z, e.h >= 0 ? 0xffd23f : 0xffffff, e.h >= 0 ? 12 : 5, e.h >= 0 ? 3 : 1.6, e.h >= 0 ? 0.07 : 0.04);
          if (!(e.h >= 0)) this._impactMark(e.x, e.y, e.z); // 壁・地面に当たった跡
          break;
        }
        case 'hit':
          if (e.v === this.me) {
            this.hud.hurt();
            if (!e.bn) this._addHurtDir(e); // 燃えているダメージは向きを出さない
            this.ctx.sound.play('hit');
            this.pilot.vx += e.kx; // 押される
            this.pilot.vz += e.kz;
          }
          // 自分が当てた（ゲストの輪ゴムは自分の画面で当たりを出しているので、ホストが決める爆弾だけ）
          if (e.by === this.me && (this.isHost || e.bm)) {
            this.hud.hitMarker(false);
            this.hud.dmgPop(e.d, !!e.hs);
            this.ctx.sound.play(e.hs ? 'headshot' : 'pickup');
          }
          break;
        case 'kill': {
          const vq = this._posOf(e.v);
          if (vq) this.world?.confetti(vq.x, vq.y, vq.z); // 倒したときの紙吹雪
          this.hud.pushFeed(`💥 ${e.by < 0 ? BOSS.NAME : name(e.by)} が ${name(e.v)} を倒した！`, e.by === this.me ? 'mine' : e.v === this.me ? 'bad' : '');
          if (e.by === this.me) {
            this.hud.hitMarker(true);
            this.ctx.sound.play('bark');
          }
          if (e.v === this.me) {
            this.ctx.sound.play('lose');
            if (e.by >= 0) this._nemesis = e.by; // リベンジの相手（印を出す）
          }
          break;
        }
        case 'block':
          if (e.by === this.me) this.ctx.sound.play('bump');
          break;
        case 'pick': {
          const pq = this._posOf(e.i);
          if (pq) this.world?.pickupFx(pq.x, pq.y, pq.z); // 拾ったきらめき
          if (e.i === this.me) {
            this.ctx.sound.play('itemReady');
            this.hud.pushFeed(`🎁 ${ITEM_INFO[e.item]?.name} を拾った！`, 'mine');
          }
          break;
        }
        case 'use':
          if (e.i !== this.me) this.hud.pushFeed(`🎁 ${name(e.i)} が ${ITEM_INFO[e.item]?.name} を使った！`);
          else this.ctx.sound.play('drop');
          break;
        case 'sp':
          if (e.i === this.me) {
            this.pilot.sp = e.k;
            this.pilot.spN = e.n;
          }
          break;
        case 'burn':
          if (e.i === this.me) {
            this.ctx.sound.play('boom');
            this.hud.pushFeed(`🔥 ${e.by >= 0 ? `${name(e.by)} の` : ''}炎の輪ゴムで燃えた！5秒間ダメージ（水に入ると消える）`, 'bad');
          } else if (e.by === this.me) this.hud.pushFeed(`🔥 ${name(e.i)} が燃えている！`, 'mine');
          break;
        case 'smoke':
          this.world?.addSmoke(e.id, e.x, e.y, e.z);
          this.ctx.sound.play('slip');
          break;
        case 'gum':
          this.world?.addGum(e.id, e.x, e.y, e.z);
          break;
        case 'gumEnd':
          this.world?.removeGum(e.id);
          break;
        case 'stuck':
          this.world?.removeGum(e.id);
          if (e.i === this.me) {
            this.ctx.sound.play('slip');
            this.hud.pushFeed('🍬 ネバネバを踏んだ！2秒うごけない', 'bad');
          } else if (e.i < 0) this.hud.pushFeed(`🍬 ${BOSS.NAME}がネバネバを踏んだ！`, 'mine');
          break;
        case 'heal': {
          const hq = this._posOf(e.i);
          if (hq) this.world?.healFx(hq.x, hq.y, hq.z); // 回復のきらめき
          if (e.i === this.me) {
            this.ctx.sound.play('respawn');
            this.hud.pushFeed(e.k != null ? `🍖 おやつを拾った！体力 +${TREAT.HEAL}` : '🍖 体力が回復した！', 'mine');
          }
          break;
        }
        case 'star':
          this._starT[e.i] = e.d;
          if (e.i === this.me) {
            this.ctx.sound.play('boost');
            this.hud.pushFeed(`⭐ ${e.d}秒間 無敵！`, 'mine');
          }
          break;
        case 'fx':
          if (e.boss) this.hud.pushFeed(`🌀 ${BOSS.NAME}がふらふら！ しばらく攻撃してこない`, 'mine');
          else if (e.by !== this.me && this._foes(e.by, this.me)) {
            this.ctx.sound.play('thunder');
            this.hud.pushFeed(e.k === ITEM.SHAKE ? '🌀 照準がゆらゆら！' : '✂️ ゴム切れ！3秒撃てない', 'bad');
          }
          break;
        case 'weapon':
          if (e.i === this.me) this._pickedLocal = null;
          break;
        case 'boss':
          this.hud.pushFeed(`👑 ${BOSS.NAME}があらわれた！ みんなで倒そう`, 'bad');
          break;
        case 'bhit':
          if (e.by === this.me) {
            this.hud.hitMarker(false);
            this.hud.dmgPop(e.d);
            this.ctx.sound.play('pickup');
          }
          this.world?.bossFlash();
          break;
        case 'first':
          this.hud.pushFeed(`🩸 ファーストブラッド！ ${name(e.i)} +${e.b}`, e.i === this.me ? 'mine' : '');
          if (e.i === this.me) this.ctx.sound.play('perfect');
          break;
        case 'pop':
          this.world?.burst(e.x, e.y, e.z, 0xff4d6d, 16, 4, 0.08);
          if (e.i === this.me) {
            this.ctx.sound.play('pickup');
            this.hud.pushFeed(e.item ? `🎈 風船を割った！ +1 と ${ITEM_INFO[e.item]?.name}` : '🎈 風船を割った！ +1', 'mine');
          } else if (this._near(e)) this.ctx.sound.play('bump');
          break;
        case 'decoy':
          if (e.o === this.me) this.hud.pushFeed('🎭 おとり人形を置いた！', 'mine');
          break;
        case 'dhit':
          this.world?.burst(e.x, e.y, e.z, 0xdddddd, 8, 2, 0.05);
          break;
        case 'decoyEnd':
          this.world?.burst(e.x, e.y + 0.6, e.z, 0xbbbbbb, 14, 3, 0.09);
          break;
        case 'rain':
          if (e.wx === 2) this.hud.pushFeed('❄️ 雪が降ってきた！地面が白くなる', 'bad');
          else {
            this.hud.pushFeed('🌧️ 雨が降ってきた！遠くが見えにくい', 'bad');
            this.ctx.sound.play('thunder');
          }
          break;
        case 'rainEnd':
          this.hud.pushFeed(e.wx === 2 ? '🌤️ 雪がやんだ' : '🌤️ 雨がやんだ');
          break;
        case 'spurt':
          this.ctx.sound.play('finalLap');
          this.hud.pushFeed('⏱️ ラストスパート！ここから点が2倍', 'mine');
          break;
        case 'streak':
          this.hud.pushFeed(`🔥 ${name(e.i)} が${e.n}連続で倒した！ +${e.b}`, e.i === this.me ? 'mine' : '');
          if (e.i === this.me) this.ctx.sound.play('chance');
          break;
        case 'revenge':
          this.hud.pushFeed(`👊 ${name(e.i)} が ${name(e.v)} にリベンジ！ +${e.b}`, e.i === this.me ? 'mine' : e.v === this.me ? 'bad' : '');
          if (e.i === this.me) {
            this._nemesis = -1;
            this.ctx.sound.play('perfect');
          }
          break;
        case 'drop':
          this.hud.pushFeed('🪂 空から補給箱が落ちてくる！（光の柱の下）', 'mine');
          this.ctx.sound.play('itemReady');
          break;
        case 'bombs':
          // 爆弾の補充（ラウンドの間、50〜70 秒に 1 度ずつ 2 個）
          if (e.i === this.me) {
            if (!this.isHost) this._bombLocal = (this._bombLocal ?? BOMB_COUNT) + (e.n | 0);
            this.hud.pushFeed(`💣 爆弾が ${e.n} 個とどいた（のこり ${e.b}）`, 'mine');
            this.ctx.sound.play('pickup');
          }
          break;
        case 'dropget':
          {
            this.hud.pushFeed(`🪂 ${name(e.i)} が補給箱を取った！金の輪ゴム ×${FUN.GOLD_SHOTS}`, e.i === this.me ? 'mine' : '');
          }
          if (e.i === this.me) this.ctx.sound.play('chance');
          break;
        case 'wind':
          this.hud.pushFeed('🌬️ 突風！輪ゴムと爆弾が流される', 'bad');
          this.ctx.sound.play('slip');
          break;
        case 'windEnd':
          this.hud.pushFeed('🌬️ 風がやんだ');
          break;
        case 'bark':
          this.world?.bark(e.i);
          {
            const q = (this.isHost ? this.sim.s.players : this.last?.players)?.[e.i];
            if (q && e.i !== this.me) this._pings.push({ x: q.x, z: q.z, i: e.i, t: 3 }); // ミニマップに 3 秒
          }
          {
            const q = (this.isHost ? this.sim.s.players : this.last?.players)?.[e.i];
            if (e.i === this.me || (q && Math.hypot(q.x - this.pilot.x, q.z - this.pilot.z) < 30)) this.ctx.sound.play('bark');
          }
          break;
        case 'mboom':
          // 地雷の爆発（自分が置いたものなら、目印を消す）
          if (e.o === this.me && this._myMines) {
            const k = this._myMines.findIndex((m) => m.c === e.c);
            if (k >= 0) this._myMines.splice(k, 1);
            this.world?.setMyMines(this._myMines);
            this.hud.pushFeed('💥 地雷が爆発した！', 'mine');
          }
        // falls through（光・音・ゆれは爆弾と同じ）
        case 'boom': {
          // 爆弾の爆発: 光と音。近ければ画面がゆれる
          this.world?.explode(e.x, e.y, e.z, e.r);
          const p = this.pilot;
          const d = Math.hypot(e.x - p.x, e.z - p.z);
          if (d < 30) this.ctx.sound.play('boom');
          if (d < e.r * 2.5) this.shakeCam = Math.max(this.shakeCam || 0, Math.max(0.15, 0.6 - d * 0.05));
          break;
        }
        case 'bdown':
          this.hud.pushFeed(`🏆 ${BOSS.NAME}をやっつけた！${e.by >= 0 ? `（とどめ: ${name(e.by)}）` : ''}`, 'mine');
          if (e.by === this.me) this.hud.hitMarker(true);
          this.ctx.sound.play('finish');
          break;
        case 'bact':
          if (e.a === 'swipe' || e.a === 'pounce') this.ctx.sound.play('bark');
          else if (e.a === 'land') {
            this.ctx.sound.play('thunder');
            this.shakeCam = 0.4;
          } else if (e.a === 'spit') this.ctx.sound.play('throw');
          break;
        case 'phase':
          if (e.ph === 'play') this.ctx.sound.play('go');
          else if (e.ph === 'end') this.ctx.sound.play('finish');
          break;
        default:
          break;
      }
    }
  }

  /**
   * ゲスト: チームはホストが決めたものに合わせる（自分の端末で計算したものと食い違っても、ホストが正しい）。
   * 変わったら足もとの輪・旗の色も塗り直す
   */
  _syncTeams(st) {
    if (this.mode !== MODE.TEAM) return;
    let changed = false;
    st.players.forEach((q, i) => {
      if ((q.team === 0 || q.team === 1) && this.teams[i] !== q.team) {
        this.teams[i] = q.team;
        changed = true;
      }
    });
    if (!changed) return;
    this.teams.forEach((t, i) => this.world?.setDogColor(i, TEAMS[t]?.hex ?? 0xffffff));
    this.hud?.resetBoard?.();
  }

  /** 番号 i のチーム（0 = あか、1 = あお。チーム戦でなければ -1） */
  _team(i) {
    return this.teams[i] ?? -1;
  }

  /** a と b は敵どうしか（sim.foes と同じ決まり） */
  _foes(a, b) {
    if (a === b || a < 0 || b < 0) return a !== b;
    if (this.mode === MODE.BOSS) return false;
    if (this.mode === MODE.TEAM) return this._team(a) !== this._team(b);
    return true;
  }

  _near(e) {
    const p = this.pilot;
    return Math.hypot(e.x - p.x, e.z - p.z) < 14;
  }

  /** ゲスト: ホストからの「撃った」。自分が撃ったものは、すでに飛ばしている輪ゴムと結びつける */
  _guestShot(e) {
    if (e.o === this.me) {
      // 自分が撃った輪ゴム: すでに自分の画面で飛ばしているもの（同じ番号）と結びつける。もう当てた・消えたものは出さない
      const b = this.bands.find((x) => x.cid === e.cid && !x.id);
      if (b) b.id = e.id;
      return;
    }
    if (this.bands.some((x) => x.id === e.id)) return;
    const spec = bandSpec(e.k, e.w | 0);
    const b = { id: e.id, o: e.o, kind: e.k, w: spec.w, g: spec.g, x: e.x, y: e.y, z: e.z, vx: e.vx, vy: e.vy, vz: e.vz, r: spec.r, bounce: spec.bounce, life: spec.life, age: 0 };
    // ホストで撃たれてから届くまでの時間（片道）だけ先へ進めて出す（相手の輪ゴムが遅れて見えないように）
    const ahead = Math.min(0.25, this._oneWay());
    for (let t = 0; t < ahead - 1e-6 && !(stepBand(b, Math.min(1 / 60, ahead - t), this.cw, null, this.last?.wind) === 'end'); t += 1 / 60);
    this.bands.push(b);
    if (this._near(e)) this.ctx.sound.play('throw');
  }

  /** 犬 i のいまの見た目の位置（自分は操作中の位置） */
  _posOf(i) {
    if (i === this.me) return this.pilot;
    return this._views?.[i] || (this.isHost ? this.sim.s.players[i] : this.last?.players[i]) || null;
  }

  /** 輪ゴムが壁・地面に当たった跡: 近くの面を探して、その向きに貼る */
  _impactMark(x, y, z) {
    const w = this.world;
    if (!w || Math.hypot(x - this.pilot.x, z - this.pilot.z) > 45) return;
    const gy = groundY(this.arena, x, z);
    if (y - gy < 0.25) return w.impactMark(x, gy + 0.01, z, 0, 1, 0);
    const out = { t: 1, nx: 0, ny: 0, nz: 0 };
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const t = segmentHit(this.cw, x - dx * 0.05, y - dy * 0.05, z - dz * 0.05, x + dx * 0.45, y + dy * 0.45, z + dz * 0.45, 0, out);
      if (t < 1) return w.impactMark(x - dx * 0.05 + dx * 0.5 * t, y - dy * 0.05 + dy * 0.5 * t, z - dz * 0.05 + dz * 0.5 * t, out.nx, out.ny, out.nz);
    }
  }

  /**
   * 犬ごとのエフェクト: 走ると土ぼこり、着地で土煙の輪、雪の上で足あと、寒いと白い息
   */
  _dogFx(views, dt) {
    const w = this.world;
    if (!w) return;
    const st = (this._fxSt ||= []);
    const cold = (this.last?.wx ?? this.sim?.s.wx) === 2 || w.tod === 0 || w.night;
    views.forEach((q, i) => {
      const me = i === this.me;
      const v = me ? this.pilot : q;
      if (!v || q.dead > 0) return;
      const s = (st[i] ||= { x: v.x, y: v.y, z: v.z, air: false, dust: 0, step: 0, side: 1, br: Math.random() * 2 });
      const sp = Math.hypot(v.x - s.x, v.z - s.z) / Math.max(1e-3, dt);
      const gy = groundY(this.arena, v.x, v.z);
      const near = Math.hypot(v.x - this.pilot.x, v.z - this.pilot.z) < 40;
      const onGround = v.y - gy < 0.08 || (me && this.pilot.ground);
      if (near) {
        // 着地
        if (s.air && onGround) w.landRing(v.x, v.y, v.z);
        // 走る土ぼこり（自分のは見えにくいので少なめ）
        s.dust -= dt;
        if (onGround && sp > 7 && sp < 30 && s.dust <= 0) {
          s.dust = me ? 0.2 : 0.09;
          w.dust(v.x, v.y, v.z, me ? 1 : 2);
        }
        // 雪の足あと
        s.step -= dt;
        if (onGround && sp > 1 && sp < 30 && s.step <= 0) {
          s.step = 0.28;
          s.side = -s.side;
          w.footprint(v.x, v.z, v.yaw, s.side);
        }
        // 白い息
        s.br -= dt;
        if (cold && !me && s.br <= 0) {
          s.br = 1.6 + Math.random() * 0.6;
          w.breath(v.x, v.y + (v.crouch ? 0.6 : 1.05), v.z, v.yaw);
        }
      }
      s.air = !onGround && v.y - gy > 0.35;
      s.x = v.x;
      s.y = v.y;
      s.z = v.z;
    });
  }

  /** ラウンドの時刻（ホストは計算の時刻、ゲストは最後に届いた時刻 + そこからの経過） */
  _clock() {
    if (this.isHost) return this.sim.s.t;
    if (!this.last) return 0;
    return this.last.t + Math.min(0.5, (performance.now() - (this._lastAt || performance.now())) / 1000);
  }

  /** ホストとの片道の遅れ（秒）の見積もり */
  _oneWay() {
    const rtt = this.ctx.getNetInfo?.()?.rtt;
    return Number.isFinite(rtt) ? Math.max(0, rtt / 2000) : 0.05;
  }

  // ---- 通信 ----
  onMessage(msg) {
    if (!this.isHost) return;
    if (msg.type === 'player_input') {
      const st = unpackPilot(msg.inputs);
      if (st && msg.player > 0 && msg.player < this.humans) this.sim.setPilot(msg.player, st, Number.isFinite(msg.seq) ? msg.seq : null);
      return;
    }
    // バイナリのメッセージ（撃った・当たった）は、JSON と同じ形に戻して同じように扱う
    if (msg.type === 'game_bin') msg = { type: 'game_msg', player: msg.player, data: unpackGameBin(msg.data) };
    if (msg.type !== 'game_msg' || !msg.data || !(msg.player > 0)) return;
    const d = msg.data;
    if (d.t === 'f') this.sim.fire(msg.player, d.o, d.d, d.k | 0, d.c | 0);
    else if (d.t === 'h') this.sim.remoteHit(msg.player, d.c | 0, d.v | 0, d.p); // 撃った人の画面で当たった
    else if (d.t === 'u') this.sim.useItem(msg.player, d.o, d.d);
    else if (d.t === 'w') this.sim.pickWeapon(msg.player, d.w | 0);
    else if (d.t === 'g') this.sim.throwBomb(msg.player, d.o, d.d, d.c | 0); // 爆弾
    else if (d.t === 'mn') this.sim.placeMine(msg.player, d.o, d.c | 0); // 地雷
    else if (d.t === 'k') this.sim.bark(msg.player); // 遠吠え
    this._hostEvents(this.sim.drainEvents());
  }

  get netEvery() {
    return 3; // 毎秒 20 回（状態と起きたことを 1 つにまとめて送る。送る回数が少ないほど、回線の負担が小さい）
  }

  /** ラウンドごとの点は 10 回に 1 回だけ載せる（めったに変わらない） */
  _withRs() {
    this._rsN = ((this._rsN | 0) + 1) % 10;
    return this._rsN === 1 || this.sim.s.phase !== 'play';
  }

  /** 中継（文字だけ通る）: バイト列を base64 で（起きたことは別に送られる） */
  encodeNetSnapshot() {
    return { b: toB64(packBin(this.sim.s, this._withRs(), null)) };
  }

  /** バイナリを通せる通信（P2P・新しい中継）: バイト列（起きたことも一緒に）。共通の差分の配信で送るので、ラウンドごとの点も毎回載せる（変わらなければ差分は 0） */
  encodeNetBinary(ev) {
    return packBin(this.sim.s, true, ev);
  }

  /** 共通の差分の配信（src/core/gameManager.js・netcodec.js）を使う */
  get netDelta() {
    return true;
  }

  decodeNetBinary(u8) {
    const d = unpackBin(u8, this.n, this.last?.players.map((p) => p.rs));
    return d ? { snap: { st: d.st }, ev: d.ev } : null;
  }

  // ---- 整数の差分の配信（P2P・新しい中継。src/core/gameManager.js）----
  encodeNetInts() {
    return packInts(this.sim.s);
  }
  /** 席 slot のゲストへ送る起きたこと。その人が撃った輪ゴムの「撃った」は送り返さない（自分の画面ではもう飛んでいる） */
  encodeNetEventBytes(ev, slot) {
    const me = this.ctx.players.indexOf(slot);
    return packEvents(ev.filter((e) => !(e.t === 'shot' && e.o === me && e.w !== WEAPON.BOMB)));
  }
  decodeNetInts(ints, tail, evBytes) {
    const st = ints ? unpackInts(ints, tail, this.n) : null;
    return { snap: st ? { st } : null, ev: unpackEvents(evBytes) };
  }

  /**
   * 配信に載せる起きたこと。
   * ack（整数の差分の配信）があれば: 1 回送って、ゲスト全員に届いたと確認できるまで 2 回（0.1 秒）おきに送り直す（最長 1 秒）。
   * 順番どおり確実に届く通信（中継）なら 1 回だけ。ack がなければ（古い中継の JSON）、決まった回数
   */
  drainNetEvents(ack = null) {
    const out = [];
    if (ack) {
      this._evTick = (this._evTick | 0) + 1;
      for (const x of this.netEvents) {
        if (x.seqs && (ack.reliable || ack.delivered(x.seqs) || this._evTick - x.t0 >= 20)) {
          x.n = 0;
          continue;
        }
        if (out.length >= 100) continue;
        if (!x.seqs) {
          x.seqs = [];
          x.t0 = this._evTick;
        } else if ((this._evTick - x.t0) % 2 !== 0) continue;
        x.seqs.push(ack.seq);
        out.push(x.e);
      }
      this.netEvents = this.netEvents.filter((x) => x.n > 0);
      return out;
    }
    for (const x of this.netEvents) {
      if (out.length >= 120) break;
      out.push(x.e);
      x.n--;
    }
    this.netEvents = this.netEvents.filter((x) => x.n > 0);
    return out;
  }

  applyNetSnapshot(snap, events) {
    if (this.isHost) return;
    const evs = [];
    for (const e of events || []) {
      if (!e || typeof e !== 'object' || !Number.isInteger(e.sq) || this.seenEv.has(e.sq)) continue;
      this.seenEv.add(e.sq);
      evs.push(e);
    }
    if (this.seenEv.size > 800) this.seenEv = new Set([...this.seenEv].slice(-400));
    evs.sort((a, b) => a.sq - b.sq);
    if (evs.length) this._gotEv = true;
    const prevRs = this.last?.players.map((p) => p.rs);
    const st = snap?.st || (typeof snap?.b === 'string' ? unpackBin(fromB64(snap.b), this.n, prevRs)?.st : unpackState(snap, this.n));
    if (st) {
      // 「ラウンドが変わった」の知らせを取りこぼしても、要約で合わせる
      if (st.round !== this.round && !evs.some((e) => e.t === 'round')) this._setRound(st.round);
    }
    this._handleEvents(evs);
    if (!st) return;
    if (this.last && st.round === this.last.round && st.t < this.last.t - 0.001) return; // 順番が入れ替わった古いもの
    // 届く間隔とそのゆれを測る（ほかの犬を描く遅れを、できるだけ小さく決めるため）
    const now = performance.now();
    if (this._lastAt && this.last && st.round === this.last.round) {
      const gap = (now - this._lastAt) / 1000;
      this._ivl = this._ivl == null ? gap : this._ivl * 0.9 + gap * 0.1;
      this._jit = this._jit == null ? 0 : this._jit * 0.9 + Math.abs(gap - this._ivl) * 0.1;
    }
    // 描く時刻の時計: 「ホストの時刻 − 自分の時計」を、いちばん早く届いたときの値に寄せて持つ。
    // 届くたびに合わせ直すと、届く時刻のゆれがそのまま犬の動きのゆれになる
    const off = st.t - now / 1000;
    this._clockOff = this._clockOff == null || this._clockR !== st.round || Math.abs(off - this._clockOff) > 0.1 ? off : Math.max(off, this._clockOff - 0.002);
    this._clockR = st.round;
    this.last = st;
    this._lastAt = now;
    this._syncTeams(st);
    this.buffer.push({ t: st.t, st });
    if (this.buffer.length > 30) this.buffer.shift();
    // 復活の知らせを取りこぼしたとき: 要約の位置に合わせる
    const mine = st.players[this.me];
    if (mine && mine.g !== this.pilot.g && !(mine.dead > 0)) this._placePilot(mine.x, mine.y, mine.z, mine.yaw, mine.g);
    // 押せるもの: ホストの位置に合わせる。ただし自分が押している（すぐ近くの）ものは、手元で押した位置のまま
    if (st.round === this.round && this.mov) {
      st.mov.forEach(([x, z], k) => {
        const b = this.mov[k];
        if (!b) return;
        const cx = (b.x0 + b.x1) / 2;
        const cz = (b.z0 + b.z1) / 2;
        const near = Math.hypot(this.pilot.x - cx, this.pilot.z - cz) < Math.max(b.x1 - b.x0, b.z1 - b.z0) / 2 + 1.2;
        if (near && Math.hypot(x - cx, z - cz) < 1.5) return;
        b.x0 += x - cx;
        b.x1 += x - cx;
        b.z0 += z - cz;
        b.z1 += z - cz;
      });
    }
  }

  getSnapshot() {
    return this.isHost ? this.sim.getSnapshot() : null;
  }

  loadSnapshot(snap) {
    if (!snap || !Array.isArray(snap.players)) return;
    if (this.isHost) {
      this.sim.loadSnapshot(snap);
      this.netEvents = [];
    } else {
      this.last = unpackState(packState(snap), this.n);
      this._lastAt = performance.now();
      this.buffer = [];
      this.bands = (snap.bands || []).map((b) => ({ ...b }));
    }
    this._setRound(snap.round | 0);
    const me = snap.players[this.me];
    if (me) this._placePilot(me.x, me.y, me.z, me.yaw, me.g);
  }

  pause() {
    this.paused = true;
    this.fireHeld = false;
    if (document.pointerLockElement === this._cv) document.exitPointerLock?.();
  }

  resume() {
    this.paused = false;
    this._clockOff = null; // 止まっていた間は時刻が進んでいないので、描く時刻の時計を合わせ直す
  }

  // ---- 描画 ----
  /** ゲスト: ほかの犬の、少し前の時刻の位置（2 つの要約の間をなめらかに） */
  _remoteViews() {
    const buf = this.buffer;
    if (!buf.length) return this.last?.players || [];
    // 描く時刻: 最新の要約より「届く間隔 + ゆれ」だけ前（ふつうは 0.03〜0.06 秒。回線がゆれるときだけ長く）
    const delay = Math.max(0.04, Math.min(0.2, (this._ivl ?? 0.05) * 1.15 + (this._jit ?? 0.01) * 2.5)); // 配信 1 回ぶんと少し + ゆれの分だけ遅らせて、間をなめらかに
    // 時刻は、ゆれをならした時計から（止まっている間・時計がまだないときは今までどおり）
    const nowT = this.paused || this._clockOff == null ? this.roundT : Math.min(performance.now() / 1000 + this._clockOff, this.last.t + 0.5);
    const rt = nowT - delay;
    const n = buf.length;
    let a = buf[0];
    let b = buf[n - 1];
    let fMax = 1;
    if (n >= 2 && rt > b.t) {
      // 次の配信がまだ届いていない（遅れ・取りこぼし）: 止めずに、最後の 2 つの動きのまま少しだけ先へ進める
      a = buf[n - 2];
      fMax = 2;
    } else for (let k = n - 1; k >= 0; k--) {
      if (buf[k].t <= rt) {
        a = buf[k];
        b = buf[Math.min(k + 1, n - 1)];
        break;
      }
    }
    const f = b.t > a.t ? Math.max(0, Math.min(fMax, (rt - a.t) / (b.t - a.t))) : 1;
    const lerpA = (x, y) => x + Math.atan2(Math.sin(y - x), Math.cos(y - x)) * f;
    return b.st.players.map((q, i) => {
      const pa = a.st.players[i] || q;
      if (Math.hypot(q.x - pa.x, q.z - pa.z) > 4) return q; // 復活などの瞬間移動
      return { ...q, x: pa.x + (q.x - pa.x) * f, y: pa.y + (q.y - pa.y) * f, z: pa.z + (q.z - pa.z) * f, yaw: lerpA(pa.yaw, q.yaw) };
    });
  }

  /** ゲスト: 猫の、少し前の時刻の位置（ほかの犬と同じ遅れで、2 つの要約の間をなめらかに） */
  /** 爆弾を今投げたら飛ぶ道（何かに当たるまで）。点の列 */
  _lobPath() {
    const { o, d } = this._aim();
    const spec = bandSpec(0, WEAPON.BOMB);
    const b = { x: o[0] + d[0] * GUN.MUZZLE, y: o[1] + d[1] * GUN.MUZZLE - 0.08, z: o[2] + d[2] * GUN.MUZZLE, vx: d[0] * spec.speed, vy: d[1] * spec.speed, vz: d[2] * spec.speed, r: spec.r, g: spec.g, bounce: 0, life: spec.life, age: 0, kind: 0 };
    const pts = (this._lobPts ||= []);
    pts.length = 0;
    pts.push([b.x, b.y, b.z]);
    for (let k = 0; k < 63; k++) {
      const res = stepBand(b, 1 / 30, this.cw, null, this._windNow()); // 突風のときは流される道を見せる
      pts.push([b.x, b.y, b.z]);
      if (res === 'end') break;
    }
    return pts;
  }

  /** 当てられたとき、撃ってきた犬（猫）の場所を覚えて、画面に向きを出す */
  _addHurtDir(e) {
    let src = null;
    if (e.by < 0) src = this.isHost ? this.sim.s.boss : this._bossView || this.last?.boss;
    else src = this.isHost ? this.sim.s.players[e.by] : this.last?.players?.[e.by];
    const me = this.pilot;
    // わからなければ、輪ゴムの飛んできた向きの逆
    const x = src ? src.x : me.x - (e.kx || 0) * 10;
    const z = src ? src.z : me.z - (e.kz || 0) * 10;
    if (Math.hypot(x - me.x, z - me.z) < 0.05) return;
    const old = this._hurtDirs.find((d) => d.by === e.by);
    if (old) Object.assign(old, { x, z, t: 1.6 });
    else this._hurtDirs.push({ by: e.by, x, z, t: 1.6 });
    if (this._hurtDirs.length > 4) this._hurtDirs.shift();
  }

  _bossInterp() {
    const buf = this.buffer;
    const last = this.last?.boss;
    if (!last || buf.length < 2) return last || null;
    const delay = Math.max(0.03, Math.min(0.15, (this._ivl ?? 0.025) * 1.2 + (this._jit ?? 0.01) * 2.5));
    const rt = this.roundT - delay;
    let a = buf[0];
    let b = buf[buf.length - 1];
    for (let k = buf.length - 1; k >= 0; k--) {
      if (buf[k].t <= rt) {
        a = buf[k];
        b = buf[Math.min(k + 1, buf.length - 1)];
        break;
      }
    }
    const A = a.st.boss;
    const B = b.st.boss;
    if (!A || !B) return last;
    const f = b.t > a.t ? Math.max(0, Math.min(1, (rt - a.t) / (b.t - a.t))) : 1;
    const dy = Math.atan2(Math.sin(B.yaw - A.yaw), Math.cos(B.yaw - A.yaw));
    return { ...B, x: A.x + (B.x - A.x) * f, y: A.y + (B.y - A.y) * f, z: A.z + (B.z - A.z) * f, yaw: A.yaw + dy * f };
  }

  render(alpha, frameDt) {
    const dt = Math.min(0.1, frameDt || 1 / 60);
    const t = this.hud.touch;
    if (t && !this.paused) {
      const [dx, dy] = t.takeLook();
      // ゆっくりなぞると細かく、速くなぞると大きく。照準が相手に重なっている間は少しゆっくり（狙い補助）
      const k = TOUCH_LOOK * (0.75 + Math.min(1, Math.hypot(dx, dy) / 30)) * (TOUCH_LOOK_MUL[this.pilot.weapon] ?? 0.8) * this.sens * (this._onTarget ? 0.6 : 1);
      this._turn(dx * k, dy * k);
    }
    if (!this.isHost && !this.last) {
      this.hud.setHint('つないでいます…');
      return;
    }
    const p = this.pilot;
    const rec = this._myRec() || { hp: PLAYER.HP, dead: 0, item: 0 };
    const pv = this.prevPos || p;
    const al = Math.max(0, Math.min(1, alpha));
    const cx = pv.x + (p.x - pv.x) * al;
    const cy = pv.y + (p.y - pv.y) * al;
    const cz = pv.z + (p.z - pv.z) * al;
    // 目の高さ（伏せはなめらかに）
    const eyeT = p.crouch ? PLAYER.CROUCH_EYE : PLAYER.EYE;
    this._eye = this._eye == null ? eyeT : this._eye + (eyeT - this._eye) * Math.min(1, dt * 14);
    const dead = rec.dead > 0;
    const [sx, sy] = this._shake();
    // ほかの犬
    let views;
    if (this.isHost) {
      views = this.sim.s.players.map((q) => {
        if (q.bot || q.i === this.me) return q;
        const sm = (this._smooth[q.i] ||= { x: q.x, y: q.y, z: q.z, yaw: q.yaw });
        const k = Math.hypot(q.x - sm.x, q.z - sm.z) > 4 ? 1 : Math.min(1, dt * 35); // 報告は毎秒 60 回なので、ほんの少しだけならす
        sm.x += (q.x - sm.x) * k;
        sm.y += (q.y - sm.y) * k;
        sm.z += (q.z - sm.z) * k;
        sm.yaw += Math.atan2(Math.sin(q.yaw - sm.yaw), Math.cos(q.yaw - sm.yaw)) * k;
        return { ...q, x: sm.x, y: sm.y, z: sm.z, yaw: sm.yaw };
      });
    } else views = this._remoteViews();
    // 猫（ホストは計算の正本、ゲストは 2 つの要約の間をなめらかに）
    const bv = this.isHost ? this.sim.s.boss : this._bossInterp();
    this._bossView = bv;
    const w = this.world;
    if (w) {
      w.updateBoss(bv, dt);
      for (let k = 0; k < this._starT.length; k++) if (this._starT[k] > 0) this._starT[k] = Math.max(0, this._starT[k] - dt);
      this._views = views;
      this._dogFx(views, dt);
      w.updateDogs(views.map((q, i) => (i === this.me ? { hide: true } : { x: q.x, y: q.y, z: q.z, yaw: q.yaw, pitch: q.pitch, crouch: q.crouch, moving: q.moving, dead: q.dead > 0, inv: q.inv > 0, star: this._starT[i] > 0 && q.inv > 0, stuck: q.stuck > 0, stun: q.stun > 0, weapon: q.weapon, burning: !!q.burning || q.burn > 0 })), dt);
      const bands = this.isHost ? this.sim.s.bands : this.bands;
      w.updateBands(bands, dt);
      const boxes = this.isHost ? this.sim.s.boxes.map((x) => x <= 0) : this.arena.items.map((_, k) => !!((this.last?.boxes ?? 0) & (1 << k)));
      w.updateItemBoxes(boxes, dt);
      // 補給箱・突風の葉っぱ・1 位の王冠・リベンジの印
      w.updateDrop(this.isHost ? this.sim.s.drop : this.last?.drop, dt);
      w.setWind(this._windNow(), dt);
      let lead = -1;
      let best = 0;
      let tie = false;
      views.forEach((q, i) => {
        if (q.score > best) {
          best = q.score;
          lead = i;
          tie = false;
        } else if (q.score === best && best > 0) tie = true;
      });
      w.setCrown(tie ? -1 : lead);
      w.setMark(this._nemesis ?? -1);
      // 風船・おとり人形・雨
      const S = this.isHost ? this.sim.s : this.last;
      w.updateBalloons(this.isHost ? (S.balloons || []).map((x) => x <= 0) : (this.arena.balloons || []).map((_, k) => !!((S?.balloons ?? 0) & (1 << k))), dt);
      w.updateGimmicks(this._clock(), dt); // ワープ土管・加速パネル・間欠泉
      w.updateDecoys(S?.decoys || [], (o) => this.idents[o]?.kind || 'shiba', (o) => (this.mode === MODE.TEAM ? TEAMS[this._team(o)]?.hex : parseInt((this.idents[o]?.css || '#999999').slice(1), 16)));
      w.setWeather((S?.rain ?? 0) > 0 ? S.wx || 1 : 0, dt);
      // 水しぶき（水の中で動いている犬）
      this._splashT = (this._splashT || 0) - dt;
      if (this._splashT <= 0 && this.arena.water?.length) {
        this._splashT = 0.12;
        views.forEach((q, i) => {
          const pos = i === this.me ? this.pilot : q;
          if (!(pos.moving || i === this.me) || q.dead > 0) return;
          if (this.arena.water.some((wa) => pos.x > wa.x0 && pos.x < wa.x1 && pos.z > wa.z0 && pos.z < wa.z1) && pos.y < 0.3 && Math.hypot(pos.vx || 0, pos.vz || 0) + (pos.moving ? 1 : 0) > 0.5) w.burst(pos.x, 0.1, pos.z, 0x9be7ff, 5, 2.2, 0.05);
        });
      }
      // チーム戦: 味方だけ名札（壁ごしでも見える。遠いほどうすく）
      if (this.mode === MODE.TEAM) {
        const myTeam = this._team(this.me);
        this.hud.setNames(views.map((q, i) => {
          if (i === this.me || q.dead > 0 || this._team(i) !== myTeam) return null;
          const pr = w.project(q.x, q.y + heightOf(q) + 0.55, q.z);
          if (!pr) return null;
          const d = Math.hypot(q.x - cx, q.z - cz);
          return { x: pr.x, y: pr.y, text: this.idents[i].name, hp: q.hp, css: TEAMS[myTeam].css, alpha: Math.max(0.45, 1 - d / 90) };
        }));
      } else this.hud.setNames([]);
      // ミニマップ（味方・補給箱・おやつ・トランポリン・風船・遠吠えした犬）
      this._pings = this._pings.filter((g) => (g.t -= dt) > 0);
      if (this._frame % 3 === 0) {
        const myTeam = this._team(this.me);
        const healOn = this.isHost ? (S.heals || []).map((x) => x <= 0) : (this.arena.heals || []).map((_, k) => !!((S?.heals ?? 0) & (1 << k)));
        const balOn = this.isHost ? (S.balloons || []).map((x) => x <= 0) : (this.arena.balloons || []).map((_, k) => !!((S?.balloons ?? 0) & (1 << k)));
        this.hud.drawMinimap({
          arena: { W: ROOM.W, D: ROOM.D, boxes: this.arena.draw || this.arena.boxes },
          me: { x: p.x, z: p.z, yaw: p.yaw },
          allies: this.mode === MODE.TEAM ? views.filter((q, i) => i !== this.me && q.dead <= 0 && this._team(i) === myTeam).map((q) => ({ x: q.x, z: q.z, css: TEAMS[myTeam].css })) : [],
          drop: S?.drop || null,
          treats: (this.arena.heals || []).filter((_, k) => healOn[k]),
          tramps: this.arena.tramps || [],
          balloons: (this.arena.balloons || []).filter((_, k) => balOn[k]),
          pings: this._pings.map((g) => ({ x: g.x, z: g.z, css: this.idents[g.i]?.css || '#ffffff' })),
          boss: bv && bv.hp > 0 ? bv : null,
        });
      }
      // 詳しい成績表（Tab を押している間）
      const showSb = this.ctx.input.isDown('Tab');
      this.hud.setScoreboard(showSb, showSb ? [...views.keys()].map((i) => {
        const q = (this.isHost ? this.sim.s.players : this.last?.players)?.[i] || {};
        return { name: this.idents[i].name, css: this.mode === MODE.TEAM ? TEAMS[this._team(i)].css : this.idents[i].css, score: q.score | 0, kills: q.kills | 0, deaths: q.deaths | 0, acc: this.isHost ? (q.shots ? Math.round((q.landed / q.shots) * 100) : 0) : q.acc | 0, hs: q.hs | 0, me: i === this.me };
      }).sort((a, b) => b.score - a.score) : []);
      const treats = this.isHost ? (this.sim.s.heals || []).map((x) => x <= 0) : (this.arena.heals || []).map((_, k) => !!((this.last?.heals ?? 0) & (1 << k)));
      w.updateTreats(treats, dt);
      w.updateMovables(this.movList);
      // 煙・ガム（知らせを取りこぼしても、要約に合わせる）
      const smokes = this.isHost ? this.sim.s.smokes : this.last?.smokes || [];
      for (const s of smokes) if (!w.smokes.has(s.id)) w.addSmoke(s.id, s.x, s.y, s.z);
      const gums = this.isHost ? this.sim.s.gums : this.last?.gums || [];
      const gids = new Set(gums.map((g) => g.id));
      for (const g of gums) if (!w.gums.has(g.id)) w.addGum(g.id, g.x, g.y, g.z);
      for (const id of [...w.gums.keys()]) if (!gids.has(id)) w.removeGum(id);
      // カメラ（倒れているときは床に転がる）
      const ey = dead ? 0.25 : this._eye;
      // 猫の着地で画面がゆれる
      this.shakeCam = Math.max(0, (this.shakeCam || 0) - dt);
      const qk = this.shakeCam > 0 ? Math.sin(performance.now() / 18) * this.shakeCam * 0.08 : 0;
      w.setCamera(cx, cy + ey + qk, cz, p.yaw + sx, Math.max(-PITCH_MAX, Math.min(PITCH_MAX, p.pitch + sy)));
      w.camera.rotation.z = dead ? 0.35 : 0;
      // のぞく（スナイパー）: 見える範囲をせまく
      const fovT = this.zoom && !dead ? WEAPONS[p.weapon].zoomFov ?? 24 : 72;
      const nf = this._fov + (fovT - this._fov) * Math.min(1, dt * 14);
      if (Math.abs(nf - this._fov) > 0.01) {
        this._fov = nf;
        w.camera.fov = nf;
        w.camera.updateProjectionMatrix();
      }
      // 爆弾: 飛ぶ道と落ちる所を見せる
      w.setLobArc(this._bombAim && !dead && this.phase === 'play' ? this._lobPath() : null);
      w.setViewModel({ fired: this._fired, reloading: p.reload > 0 || (rec.noAmmo > 0 && !noAmmoProof(p.weapon)), kind: p.sp && p.spN > 0 ? p.sp : 0, moving: p.moving && p.ground, visible: !dead && !(this.zoom && this._fov < 40), weapon: p.weapon, bomb: this._bombAim, furColor: FUR[this.idents[this.me].kind] ?? 0xf2a04b }, dt);
      this._fired = false;
      w.render(dt);
      this._frame++;
      // 当てられた向き（いまの向きから見て、どちらから撃たれたか）
      this._hurtDirs = this._hurtDirs.filter((d) => (d.t -= dt) > 0);
      this.hud.setHurtDirs(this._hurtDirs.map((d) => ({ a: Math.atan2(d.x - cx, d.z - cz), k: Math.min(1, d.t / 0.6) })), p.yaw);
      // 照準が相手に重なっていたら、照準を赤く（当たる目安）
      if (this._frame % 2 === 0) this._onTarget = !dead && this.phase === 'play' && this._aimOnTarget(views);
      this.hud.setTarget(this._onTarget);
    }
    const st = this.isHost ? null : this.last;
    const src = this.isHost ? this.sim.s.players : st.players;
    const players = src.map((q, i) => ({ i, name: this.idents[i].name, css: this.mode === MODE.TEAM ? TEAMS[this._team(i)].css : this.idents[i].css, score: q.score, dead: q.dead > 0, rs: q.rs, team: this._team(i), weapon: q.weapon, picked: q.picked }));
    const round = this.isHost ? this.sim.s.round : st.round;
    const myWeapon = this._pickedLocal ?? rec.weapon ?? WEAPON.NORMAL;
    this.hud.setLowHp(!dead && this.phase === 'play' && rec.hp > 0 && rec.hp <= 30); // 体力が少ない
    this.hud.update({
      mode: this.mode,
      boss: bv ? { hp: bv.hp, max: bv.max, fx: bv.fx ?? Math.max(bv.dizzy || 0, bv.stuck || 0) } : null,
      bossWon: this.isHost ? this.sim.s.bossWon : st.bossWon || [],
      pick: { weapon: myWeapon, picked: !!rec.picked || this._pickedLocal != null },
      zoom: this.zoom && this._fov < 40,
      round,
      arenaName: ARENAS[round % ARENAS.length].name,
      nextArena: ARENAS[(round + 1) % ARENAS.length].name,
      phase: this.phase,
      t: this.roundT,
      meIndex: this.me,
      players,
      inSmoke: w ? w.inSmoke(cx, cy + this._eye, cz) : false,
      wind: this._windNow(),
      yaw: this.pilot.yaw,
      me: { hp: rec.hp, dead: rec.dead, item: rec.item, ammo: p.ammo, maxAmmo: WEAPONS[p.weapon].ammo, reloadT: WEAPONS[p.weapon].reload, weapon: p.weapon, reload: p.reload, bombs: this._bombsLeft(rec), mines: this._minesLeft(rec), bombAim: this._bombAim, stam: p.stam ?? PLAYER.STAMINA, sprint: !!p.sprint, sp: p.sp && p.spN > 0 ? p.sp : 0, spN: p.spN, shake: rec.shake, burning: !!rec.burning || rec.burn > 0, noAmmo: noAmmoProof(p.weapon) ? 0 : rec.noAmmo, stuck: rec.stuck, inv: rec.inv, star: rec.inv > 0 ? this._starT[this.me] || 0 : 0 },
    });
    // 3・2・1 の音
    if (this.phase === 'intro') {
      const n = Math.ceil(-this.roundT);
      if (n !== this._cd && n >= 1 && n <= 3) this.ctx.sound.play('beep');
      this._cd = n;
    }
    const locked = document.pointerLockElement === this._cv;
    this.hud.setHint(this.paused || t || this.phase === 'pick' ? '' : locked ? '' : '画面をクリックして操作開始（マウスで狙う・Esc で解除）');
  }

  /** 照準の先（まっすぐ AIM_RANGE まで）に、見えている相手がいるか */
  _aimOnTarget(views) {
    const { o, d } = this._aim();
    let ht = Infinity;
    views.forEach((q, i) => {
      if (!this._foes(this.me, i) || !q || q.dead > 0) return;
      const t = rayCylinder(o, d, q, heightOf(q), PLAYER.HIT_RADIUS);
      if (t >= 0 && t < ht) ht = t;
    });
    const bv = this._bossView;
    if (bv && bv.hp > 0) {
      const t = rayCylinder(o, d, bv, BOSS.HEIGHT, BOSS.HIT_RADIUS);
      if (t >= 0 && t < ht) ht = t;
    }
    if (ht > AIM_RANGE * ((WEAPONS[this.pilot.weapon].zoomFov ?? 99) < 40 ? 2.2 : 1)) return false; // スナイパー・ライフルは遠くまで
    return canSee(this.cw, o[0], o[1], o[2], o[0] + d[0] * ht, o[1] + d[1] * ht, o[2] + d[2] * ht);
  }

  // ---- 結果 ----
  /** 試合の称号（MVP・ヘッドショット王 など）。だれも当てはまらないものは出さない */
  _awards() {
    const ps = this.sim.s.players;
    const nm = (q) => this.idents[q.i].name;
    const top = (f, min = 1) => {
      const q = [...ps].sort((a, b) => f(b) - f(a))[0];
      return q && f(q) >= min ? q : null;
    };
    const out = [];
    const mvp = top((q) => q.score);
    if (mvp) out.push(`MVP: ${nm(mvp)}（${mvp.score}点）`);
    const hs = top((q) => q.hs || 0);
    if (hs) out.push(`ヘッドショット王: ${nm(hs)}（${hs.hs}回）`);
    const far = top((q) => q.longest || 0, 20);
    if (far) out.push(`遠くから当てた: ${nm(far)}（${Math.round(far.longest)}m）`);
    const st = top((q) => q.bestStreak || 0, 3);
    if (st) out.push(`連続撃破: ${nm(st)}（${st.bestStreak}連続）`);
    const acc = top((q) => (q.shots >= 10 ? q.landed / q.shots : 0), 0.01);
    if (acc) out.push(`命中率: ${nm(acc)}（${Math.round((acc.landed / acc.shots) * 100)}%）`);
    const tr = top((q) => q.treats || 0);
    if (tr) out.push(`おやつ大好き: ${nm(tr)}（${tr.treats}個）`);
    const pop = top((q) => q.pops || 0);
    if (pop) out.push(`風船割り名人: ${nm(pop)}（${pop.pops}個）`);
    const tough = top((q) => -q.deaths, -1e9);
    if (tough && ps.length > 1) out.push(`しぶとい: ${nm(tough)}（やられた ${tough.deaths} 回）`);
    return out.join('　/　');
  }

  result() {
    const st = this.sim.standings();
    const ps = this.sim.s.players;
    const humans = ps.filter((q) => !q.bot);
    const top = st[0];
    const rankOf = (q) => 1 + ps.filter((o) => o.score > q.score).length;
    const acc = (q) => (q.shots ? `${Math.round((q.landed / q.shots) * 100)}%` : '-');
    const solo = this.humans === 1;
    const winner = top && !top.bot && (st.length < 2 || st[1].score < top.score) ? this.idents[top.i].slot : null;
    const players = humans.map((q) => {
      const r = rankOf(q);
      return {
        slot: this.idents[q.i].slot,
        headline: r === 1 && (st.length < 2 || st.filter((o) => o.score === q.score).length === 1) ? '優勝！' : `${r}位`,
        detail: `合計 ${q.score} 点（当てた ${q.hits}・倒した ${q.kills}）`,
      };
    });
    const v = (f) => humans.map(f);
    const roundRows = Array.from({ length: ROUND.COUNT }, (_, r) => ({ label: `ROUND ${r + 1}（${ARENAS[r].name}）`, values: v((q) => `${q.rs[r]} 点`) }));
    if (this.mode === MODE.TEAM) {
      // チーム戦: チームの合計点で勝ち負け
      const tot = [0, 1].map((t) => ps.filter((q) => this._team(q.i) === t).reduce((n, q) => n + q.score, 0));
      const win = tot[0] === tot[1] ? -1 : tot[0] > tot[1] ? 0 : 1;
      return {
        gameId: 'gomuBattle',
        winner: null,
        title: win < 0 ? `引き分け！ ${tot[0]} 対 ${tot[1]}` : `${TEAMS[win].name}の勝ち！ ${tot[win]} 対 ${tot[1 - win]}`,
        course: `チーム戦（${ARENAS.map((a) => a.name).join(' → ')}）`,
        players: humans.map((q) => {
          const t = this._team(q.i);
          return { slot: this.idents[q.i].slot, headline: win < 0 ? '引き分け' : t === win ? 'チームの勝ち！' : 'チームの負け', detail: `${TEAMS[t].name}・自分の点 ${q.score}（当てた ${q.hits}・倒した ${q.kills}）` };
        }),
        stats: [
          { label: 'チーム', values: v((q) => TEAMS[this._team(q.i)].name) },
          { label: 'チームの合計', text: `${TEAMS[0].name} ${tot[0]} 点　${TEAMS[1].name} ${tot[1]} 点` },
          ...roundRows,
          { label: '自分の点', values: v((q) => `${q.score} 点`) },
          { label: '倒した数', values: v((q) => `${q.kills} 匹`) },
          { label: '命中率', values: v(acc) },
          { label: '称号', text: this._awards() },
        ],
        points: humans.map((q) => q.score + (win >= 0 && this._team(q.i) === win ? 20 : 0)),
        cpu: [],
        solo,
      };
    }
    if (this.mode === MODE.BOSS) {
      // ボス戦: 猫を倒せたラウンドの数。点は猫に当てたダメージ（とどめはおまけつき）
      const won = this.sim.s.bossWon.filter(Boolean).length;
      return {
        gameId: 'gomuBattle',
        winner: null,
        title: won === ROUND.COUNT ? `${BOSS.NAME}を${ROUND.COUNT}回ともやっつけた！` : won > 0 ? `${BOSS.NAME}を${won}回やっつけた！` : `${BOSS.NAME}に逃げられた…`,
        course: `ボス戦（${ARENAS.map((a) => a.name).join(' → ')}）`,
        players: humans.map((q) => ({ slot: this.idents[q.i].slot, headline: `${won}勝 ${ROUND.COUNT - won}敗`, detail: `猫に当てた ${q.hits} 回（${q.score} 点）・とどめ ${q.kills} 回` })),
        stats: [
          ...Array.from({ length: ROUND.COUNT }, (_, r) => ({ label: `ROUND ${r + 1}（${ARENAS[r].name}）`, text: this.sim.s.bossWon[r] ? 'やっつけた' : '逃げられた' })),
          ...roundRows,
          { label: '合計', values: v((q) => `${q.score} 点`) },
          { label: '猫にやられた', values: v((q) => `${q.deaths} 回`) },
          { label: '命中率', values: v(acc) },
          { label: '称号', text: this._awards() },
        ],
        points: humans.map((q) => q.score + won * 20),
        cpu: [],
        solo,
      };
    }
    return {
      gameId: 'gomuBattle',
      winner,
      title: top ? `${this.idents[top.i].name}の優勝！ ${top.score} 点` : '試合終了',
      course: `${ARENAS.map((a) => a.name).join(' → ')}`,
      players,
      stats: [
        ...roundRows,
        { label: '合計', values: v((q) => `${q.score} 点`) },
        { label: '当てた数', values: v((q) => `${q.hits} 回`) },
        { label: '倒した数', values: v((q) => `${q.kills} 匹`) },
        { label: '倒された数', values: v((q) => `${q.deaths} 回`) },
        { label: '命中率', values: v(acc) },
        { label: '順位', text: st.map((q, k) => `${k + 1}. ${this.idents[q.i].name}（${q.score}点）`).join('　') },
        { label: '称号', text: this._awards() },
      ],
      points: humans.map((q) => q.score),
      cpu: [],
      solo,
    };
  }

  destroy() {
    const cv = this._cv;
    cv?.removeEventListener('pointerdown', this._onDown);
    cv?.removeEventListener('pointermove', this._onButtons);
    cv?.removeEventListener('contextmenu', this._onCtx);
    window.removeEventListener('mouseup', this._onUp);
    document.removeEventListener('mousemove', this._onMove);
    document.removeEventListener('pointerlockchange', this._onLock);
    if (document.pointerLockElement === cv) document.exitPointerLock?.();
    this.hud?.dispose();
    this.world?.dispose();
  }
}
