// 画面の表示（照準・体力・残りの輪ゴム・アイテム・時間・点数・お知らせ）と、タッチ操作（左のスティック・右でなぞって視点・ボタン）
import { iconSvg, iconText } from '../../core/icons.js';
import { h } from '../../core/util.js';
import { ITEM_INFO, GUN, PLAYER, ROUND, WEAPON, WEAPONS, MODE, TEAMS, BOSS, FUN } from './constants.js';

const AMMO_ICON = { [WEAPON.NORMAL]: 'ring', [WEAPON.SNIPER]: 'target', [WEAPON.RIFLE]: 'crosshair' };

export class GomuHud {
  constructor(root, { touch, mode = MODE.FFA }) {
    this.mode = mode;
    this.onPick = null; // (weapon) => 武器を選んだ
    this.root = h('div.gomu-hud');
    root.append(this.root);
    this.cross = h('div.gm-cross', null, h('i'), h('i'), h('i'), h('i'));
    this.round = h('div.gm-round');
    this.timer = h('div.gm-timer');
    this.board = h('div.gm-board');
    this.feed = h('div.gm-feed');
    // 体力（100）: ハートと数と横のバー
    this.hpNum = h('b.gm-hp-num');
    this.hpFill = h('i');
    this.hearts = h('div.gm-hp', null, h('span.gm-hp-ic', { html: iconSvg('heart', 22) }), this.hpNum, h('div.gm-hp-bar', null, this.hpFill));
    // 走るゲージ（減っているときだけ目立つ）
    this.stamFill = h('i');
    this.stam = h('div.gm-stam', { title: '走るゲージ' }, h('span.gm-stam-ic', { html: iconSvg('zap', 14) }), h('div.gm-stam-bar', null, this.stamFill));
    // 残りの爆弾（1 ラウンドに 5 回）
    this.bombs = h('div.gm-bombs');
    this.mines = h('div.gm-bombs.gm-mines');
    this.ammo = h('div.gm-ammo');
    this.reloadBar = h('div.gm-reload', null, h('i'));
    this.special = h('div.gm-special');
    this.itemIcon = h('div.gm-item-ic');
    this.itemName = h('div.gm-item-name');
    this.itemBox = h('div.gm-item', { 'data-ctl': '' }, this.itemIcon, this.itemName, h('div.gm-key', null, touch ? 'タップ' : 'E'));
    this.center = h('div.gm-center');
    this.status = h('div.gm-status');
    this.vignette = h('div.gm-vignette');
    // 体力が少ないとき（ドクドク赤く）・走っているとき（集中線）・暗視ゴーグル（緑の画面）
    this.lowHp = h('div.gm-lowhp');
    this.burnFx = h('div.gm-burnfx'); // 燃えているとき（画面のふちがオレンジにゆらめく）
    this.speed = h('div.gm-speed');
    this.nvFx = h('div.gm-nvfx', null, h('span.gm-nv-tag', null, '暗視'));
    this.nvHint = h('div.gm-nvhint', { hidden: true }, h('span', { html: iconSvg('eye', 16) }), h('span', null, touch ? '暗視ボタン' : 'N キーで暗視ゴーグル'));
    this.smoke = h('div.gm-smoke');
    this.hurtDirs = h('div.gm-hurtdirs');
    // 味方の名札（チーム戦）・ミニマップ・詳しい成績表（Tab）
    this.names = h('div.gm-names');
    this._nameEls = [];
    this.mapCv = h('canvas.gm-minimap', { width: 156, height: 120, 'aria-label': 'ミニマップ' });
    this.scoreboard = h('div.gm-scoreboard', { hidden: true });
    this._hurtEls = [];
    this.hint = h('div.gm-hint');
    // ラストスパート（残り 30 秒）と突風の知らせ
    this.spurt = h('div.gm-spurt', { hidden: true }, 'ラストスパート 点が2倍');
    this.windArrow = h('span.gm-wind-arrow', { html: iconSvg('arrow', 22) });
    this.wind = h('div.gm-wind', { hidden: true }, this.windArrow, h('span', null, '突風'));
    this.table = h('div.gm-table');
    // ボス戦: 猫の体力のバー
    this.bossFill = h('i');
    this.bossNum = h('span.gm-boss-num');
    this.bossBar = h('div.gm-boss', { hidden: true }, h('div.gm-boss-name', null, BOSS.NAME, this.bossNum), h('div.gm-boss-bar', null, this.bossFill));
    // スナイパーでのぞいたときの丸い視界
    this.scope = h('div.gm-scope', { hidden: true });
    // ラウンドの前の武器選び（カードを押すか、1 / 2 / 3 キー）
    const card = (w, ic) =>
      h('button.gm-pick-card', { type: 'button', 'data-ctl': '', 'data-w': String(w), ontap: () => this.onPick?.(w) },
        h('span.gm-pick-ic', { html: iconSvg(ic, 44) }),
        h('b', null, WEAPONS[w].name),
        h('small', null, WEAPONS[w].desc),
        h('kbd', null, String(w + 1)));
    this.pickCards = [card(WEAPON.NORMAL, 'ring'), card(WEAPON.SNIPER, 'target'), card(WEAPON.RIFLE, 'crosshair')];
    this.pickInfo = h('p.gm-pick-info');
    this.pick = h('div.gm-pick', { hidden: true }, h('h2', null, '武器をえらぶ'), h('div.gm-pick-row', null, ...this.pickCards), this.pickInfo);
    this.root.append(this.scope, this.nvFx, this.speed, this.lowHp, this.burnFx, this.smoke, this.vignette, this.nvHint, this.names, this.hurtDirs, this.cross, this.mapCv, this.scoreboard, h('div.gm-top', null, this.round, this.timer), h('div.gm-alerts', null, this.spurt, this.wind), this.board, this.feed, h('div.gm-bl', null, this.hearts, this.stam, this.status), h('div.gm-br', null, this.special, this.mines, this.bombs, this.ammo, this.reloadBar), this.itemBox, this.center, this.table, this.bossBar, this.pick, this.hint);
    this.touch = touch ? new GomuTouch(this.root) : null;
    this.root.classList.add(`mode-${mode}`);
    this.root.classList.toggle('is-touch', !!touch);
    this._feedItems = [];
    this._key = {};
  }

  /** 点数表を次の表示で作り直す（チームの色が変わったとき） */
  resetBoard() {
    this._key.board = null;
    this._key.table = null;
  }

  /** 中身を HTML で（key が変わったときだけ作り直す） */
  _setHtml(el, key, k, make) {
    if (this._key[key] === k) return;
    this._key[key] = k;
    el.innerHTML = make();
  }

  _set(el, key, text) {
    if (this._key[key] === text) return;
    this._key[key] = text;
    el.textContent = text;
  }

  /** 毎フレーム: me = 自分の状態、s = 試合の状態の要約 */
  update(v) {
    // ラウンドと時間
    this._set(this.round, 'round', `ROUND ${v.round + 1}/${ROUND.COUNT}　${v.arenaName}`);
    const left = Math.max(0, Math.ceil(ROUND.TIME - Math.max(0, v.t)));
    // 武器選び
    const picking = v.phase === 'pick';
    this.pick.hidden = !picking;
    if (picking) {
      const rest = Math.max(0, Math.ceil(-ROUND.INTRO - v.t));
      this._set(this.pickInfo, 'pinfo', v.pick.picked ? `ほかの人を待っています…（あと ${rest} 秒）` : `あと ${rest} 秒で始まります`);
      this.pickCards.forEach((c) => c.classList.toggle('on', v.pick.picked && Number(c.dataset.w) === v.pick.weapon));
    }
    // ボスの体力
    this.bossBar.hidden = !v.boss;
    if (v.boss) {
      const pct = Math.max(0, v.boss.hp / v.boss.max);
      this.bossFill.style.transform = `scaleX(${pct})`;
      this._set(this.bossNum, 'bnum', `${Math.ceil(v.boss.hp)} / ${v.boss.max}`);
      this.bossBar.classList.toggle('is-dizzy', v.boss.fx > 0);
    }
    this.scope.hidden = !v.zoom;
    if (this.touch) {
      this.touch.zoomBtn.hidden = WEAPONS[v.me.weapon]?.zoomFov == null;
      this.touch.runBtn.classList.toggle('on', !!this.touch.run);
      this.touch.bombBtn.classList.toggle('empty', !(v.me.bombs > 0));
      this.touch.mineBtn.classList.toggle('empty', !(v.me.mines > 0));
      this.touch.zoomBtn.classList.toggle('on', !!v.zoom);
    }
    this._set(this.timer, 'timer', v.phase === 'play' ? `${left}` : '');
    this.spurt.hidden = !(v.phase === 'play' && left <= FUN.SPURT);
    // 突風: 風が吹いていく向き（自分の向きから見て。上 = 前）
    const wd = v.wind;
    const windOn = v.phase === 'play' && wd && wd.t > 0;
    this.wind.hidden = !windOn;
    if (windOn) this.windArrow.style.transform = `rotate(${(v.yaw - Math.atan2(wd.x, wd.z)).toFixed(3)}rad)`;
    this.timer.classList.toggle('is-low', v.phase === 'play' && left <= 10);
    // 体力
    const hpN = Math.max(0, Math.min(PLAYER.HP, v.me.hp | 0));
    if (this._key.hp !== hpN) {
      this._key.hp = hpN;
      this.hpNum.textContent = String(hpN);
      this.hpFill.style.transform = `scaleX(${hpN / PLAYER.HP})`;
      this.hearts.classList.toggle('is-low', hpN <= 30);
    }
    // 走るゲージ
    const stm = Math.round(Math.max(0, Math.min(PLAYER.STAMINA, v.me.stam ?? PLAYER.STAMINA)));
    if (this._key.stam !== stm) {
      this._key.stam = stm;
      this.stamFill.style.transform = `scaleX(${stm / PLAYER.STAMINA})`;
      this.stam.classList.toggle('is-full', stm >= PLAYER.STAMINA);
      this.stam.classList.toggle('is-low', stm < PLAYER.STAMINA_MIN);
    }
    // 残りの爆弾
    const bn = Math.max(0, v.me.bombs | 0);
    this._setHtml(this.bombs, 'bombs', `${bn}:${v.me.bombAim ? 1 : 0}`, () => `${iconSvg('bomb', 20)}<b>×${bn}</b>${this.touch ? '' : '<kbd>G</kbd>'}`);
    this.bombs.classList.toggle('is-aim', !!v.me.bombAim);
    this.bombs.classList.toggle('is-empty', bn <= 0);
    const mn = Math.max(0, v.me.mines | 0);
    this._setHtml(this.mines, 'mines', `${mn}`, () => `${iconSvg('target', 20)}<span class="gm-mine-l">地雷</span><b>×${mn}</b>${this.touch ? '' : '<kbd>T</kbd>'}`);
    this.mines.classList.toggle('is-empty', mn <= 0);
    // 輪ゴム
    const ammoN = v.me.reload > 0 ? -1 : Math.max(0, v.me.ammo);
    this._setHtml(this.ammo, 'ammo', `${ammoN}:${v.me.weapon}`, () => (ammoN < 0 ? '' : Array.from({ length: v.me.maxAmmo || GUN.AMMO }, (_, k) => `<span class="gm-band${k < ammoN ? ' on' : ''}">${iconSvg(AMMO_ICON[v.me.weapon] || 'ring', (v.me.maxAmmo || GUN.AMMO) > 5 ? 18 : 24)}</span>`).join('')));
    this.reloadBar.hidden = !(v.me.reload > 0);
    if (v.me.reload > 0) this.reloadBar.firstChild.style.width = `${(1 - v.me.reload / (v.me.reloadT || GUN.RELOAD)) * 100}%`;
    this._setHtml(this.special, 'sp', v.me.sp ? `${v.me.sp}:${v.me.spN}` : '', () => (v.me.sp ? `${iconSvg(ITEM_INFO[v.me.sp].icon, 18)} ${ITEM_INFO[v.me.sp].name} ×${v.me.spN}` : ''));
    // アイテム
    const it = v.me.item ? ITEM_INFO[v.me.item] : null;
    this._setHtml(this.itemIcon, 'itic', it ? it.icon : '', () => (it ? iconSvg(it.icon, 34) : ''));
    this._set(this.itemName, 'itn', it ? it.name : 'アイテムなし');
    this.itemBox.classList.toggle('has', !!it);
    // 状態（照準ぶれ・ゴム切れ・ネバネバ）
    const st = [v.me.burning ? 'flame:燃えている' : '', v.me.shake > 0 ? 'spiral:照準ぶれ' : '', v.me.noAmmo > 0 ? 'scissors:ゴム切れ' : '', v.me.stuck > 0 ? 'candy:ネバネバ' : '', v.me.star > 0 ? `star:無敵 ${Math.ceil(v.me.star)}` : v.me.inv > 0 ? 'star:無敵' : ''].filter(Boolean);
    this._setHtml(this.status, 'st', st.join('|'), () => st.map((x) => { const [ic, t] = x.split(':'); return `<span class="gm-st">${iconSvg(ic, 18)}${t}</span>`; }).join(''));
    // 点数表（点の順）
    const rows = [...v.players].sort((a, b) => b.score - a.score || a.i - b.i);
    const bk = rows.map((p) => `${p.i}:${p.score}:${p.dead ? 1 : 0}`).join(',');
    if (this._key.board !== bk) {
      this._key.board = bk;
      // チーム戦: いちばん上にチームの合計
      const tot = [0, 1].map((t) => rows.filter((p) => p.team === t).reduce((n, p) => n + p.score, 0));
      const head = this.mode === MODE.TEAM ? [0, 1].map((t) => h('div.gm-row.gm-team', { style: { '--c': TEAMS[t].css } }, h('b'), h('span', null, TEAMS[t].name), h('em', null, String(tot[t])))) : [];
      this.board.replaceChildren(...head, ...rows.map((p) => h(`div.gm-row${p.i === v.meIndex ? '.me' : ''}${p.dead ? '.dead' : ''}`, { style: { '--c': p.css } }, h('b'), h('span', null, p.name), h('em', null, String(p.score)))));
    }
    // 真ん中の大きな文字
    let center = '';
    if (v.phase === 'intro') center = v.t < -0.05 ? String(Math.ceil(-v.t)) : '';
    else if (v.phase === 'play' && v.t < 0.8) center = 'GO!';
    else if (v.me.dead > 0) center = `やられた！ ${Math.ceil(v.me.dead)}`;
    this._set(this.center, 'center', center);
    this.center.classList.toggle('is-go', center === 'GO!');
    // ラウンドの終わり: そのラウンドの点の表
    const showTable = v.phase === 'end' || v.phase === 'done';
    this.table.hidden = !showTable;
    if (showTable) {
      const tk = `${v.round}:${v.bossWon?.[v.round] ? 1 : 0}:${rows.map((p) => `${p.i}:${p.rs.join('/')}`).join(',')}`;
      if (this._key.table !== tk) {
        this._key.table = tk;
        this.table.replaceChildren(
          h('h3', null, this.mode === MODE.BOSS ? `ROUND ${v.round + 1}: ${v.bossWon?.[v.round] ? `${BOSS.NAME}をやっつけた！` : `${BOSS.NAME}に逃げられた…`}` : `ROUND ${v.round + 1} おわり！`),
          h('table', null,
            h('tr', null, h('th', null, ''), ...Array.from({ length: ROUND.COUNT }, (_, r) => h('th', null, `R${r + 1}`)), h('th', null, '合計')),
            ...rows.map((p) => h(`tr${p.i === v.meIndex ? '.me' : ''}`, null, h('td', { style: { color: p.css } }, p.name), ...p.rs.map((x, r) => h('td', null, r <= v.round ? String(x) : '-')), h('td', null, h('b', null, String(p.score)))))),
          (() => {
            // このラウンドの MVP（いちばん点を取った犬）
            const mvp = [...rows].sort((a, b) => (b.rs[v.round] || 0) - (a.rs[v.round] || 0))[0];
            return mvp && (mvp.rs[v.round] || 0) > 0 ? h('p.gm-mvp', { html: `${iconSvg('trophy', 18)}<span>このラウンドの MVP: <b>${mvp.name}</b>（${mvp.rs[v.round]} 点）</span>` }) : null;
          })(),
          h('p', null, v.round + 1 < ROUND.COUNT ? `次は ${v.nextArena}` : '結果発表！'));
      }
    }
    this.cross.classList.toggle('is-shake', v.me.shake > 0);
    this.burnFx.classList.toggle('on', !!v.me.burning && !v.me.dead);
    this.cross.classList.toggle('is-off', v.me.noAmmo > 0 || v.me.reload > 0);
    this.smoke.classList.toggle('on', !!v.inSmoke);
    // フィードの期限切れ
    const now = performance.now();
    if (this._feedItems.length && this._feedItems[0].until < now) {
      this._feedItems = this._feedItems.filter((x) => x.until >= now);
      this.feed.replaceChildren(...this._feedItems.map((x) => x.el));
    }
  }

  /** 倒した・アイテムを使った などのお知らせ（右上に数秒） */
  pushFeed(text, cls = '') {
    const el = h(`div.gm-feed-item${cls ? `.${cls}` : ''}`, null, iconText(text, 18));
    this._feedItems.push({ el, until: performance.now() + 4000 });
    if (this._feedItems.length > 5) this._feedItems.shift();
    this.feed.replaceChildren(...this._feedItems.map((x) => x.el));
  }

  /** 当てた（照準に印） */
  /** 味方の名札（画面の座標。null なら隠す）: { x, y, text, hp, css } */
  setNames(list) {
    while (this._nameEls.length < list.length) {
      const el = h('div.gm-name', null, h('span'), h('i.gm-name-hp', null, h('b')));
      this.names.append(el);
      this._nameEls.push(el);
    }
    this._nameEls.forEach((el, i) => {
      const n = list[i];
      el.hidden = !n;
      if (!n) return;
      if (el.dataset.k !== n.text) {
        el.dataset.k = n.text;
        el.firstChild.textContent = n.text;
      }
      el.lastChild.firstChild.style.transform = `scaleX(${Math.max(0, Math.min(1, n.hp / PLAYER.HP))})`;
      el.style.transform = `translate(${n.x.toFixed(0)}px, ${n.y.toFixed(0)}px) translate(-50%, -100%)`;
      el.style.setProperty('--c', n.css);
      el.style.opacity = n.alpha.toFixed(2);
    });
  }

  /**
   * ミニマップ（上から見た会場。上 = 自分の向き）。m = { arena, me: { x, z, yaw }, allies: [{ x, z, css }], drop, treats: [[x, z]], tramps, balloons, pings: [{ x, z, css }], boss }
   */
  drawMinimap(m) {
    const cv = this.mapCv;
    const x = cv.getContext('2d');
    const W = cv.width;
    const H = cv.height;
    const S = 1.7; // 1 m = 1.7 ピクセル（自分のまわり 横 ±46 m）
    x.clearRect(0, 0, W, H);
    x.save();
    x.beginPath();
    x.roundRect(0, 0, W, H, 12);
    x.clip();
    x.fillStyle = 'rgba(30, 40, 30, 0.55)';
    x.fillRect(0, 0, W, H);
    x.translate(W / 2, H / 2);
    x.rotate(m.me.yaw + Math.PI); // 自分の向きが上
    x.scale(S, S);
    x.translate(-m.me.x, -m.me.z);
    const a = m.arena;
    x.fillStyle = 'rgba(255,255,255,0.08)';
    x.fillRect(-a.W / 2, -a.D / 2, a.W, a.D);
    x.strokeStyle = 'rgba(255,255,255,0.5)';
    x.lineWidth = 1.2 / S;
    x.strokeRect(-a.W / 2, -a.D / 2, a.W, a.D);
    x.fillStyle = 'rgba(255,255,255,0.28)';
    for (const b of a.boxes) if (b.y0 < 1.6 && b.k !== 'tramp') x.fillRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0);
    const dot = (px, pz, r, col) => {
      x.fillStyle = col;
      x.beginPath();
      x.arc(px, pz, r / S, 0, Math.PI * 2);
      x.fill();
    };
    for (const t of m.tramps) dot((t.x0 + t.x1) / 2, (t.z0 + t.z1) / 2, 3, '#2f80ed');
    for (const [tx, tz] of m.treats) dot(tx, tz, 2.4, '#5bd16a');
    for (const [bx, bz] of m.balloons) dot(bx, bz, 2.2, '#ff4d6d');
    if (m.drop) dot(m.drop.x, m.drop.z, 4, '#ffd23f');
    if (m.boss) dot(m.boss.x, m.boss.z, 6, '#e85d04');
    for (const p of m.pings) dot(p.x, p.z, 3.2, p.css);
    for (const p of m.allies) dot(p.x, p.z, 3.4, p.css);
    x.restore();
    // 自分（真ん中の三角。上が前）
    x.fillStyle = '#ffffff';
    x.beginPath();
    x.moveTo(W / 2, H / 2 - 7);
    x.lineTo(W / 2 - 5, H / 2 + 5);
    x.lineTo(W / 2 + 5, H / 2 + 5);
    x.closePath();
    x.fill();
  }

  /** 詳しい成績表（Tab を押している間）。rows = [{ name, css, score, kills, deaths, acc, hs, me }] */
  setScoreboard(on, rows) {
    this.scoreboard.hidden = !on;
    if (!on) return;
    const k = rows.map((r) => `${r.name}:${r.score}:${r.kills}:${r.deaths}:${r.acc}:${r.hs}`).join('|');
    if (this._key.sb === k) return;
    this._key.sb = k;
    this.scoreboard.replaceChildren(
      h('h3', null, '成績'),
      h('table', null,
        h('tr', null, ...['', '点', '倒した', 'やられた', '命中率', '頭'].map((t) => h('th', null, t))),
        ...rows.map((r) => h(`tr${r.me ? '.me' : ''}`, null, h('td', { style: { color: r.css } }, r.name), h('td', null, h('b', null, String(r.score))), h('td', null, String(r.kills)), h('td', null, String(r.deaths)), h('td', null, `${r.acc}%`), h('td', null, String(r.hs))))),
    );
  }

  /**
   * 与えたダメージの数: 照準の右上にぽんと出て、左上の自分の点数へ飛んでいく（着いたら点数がはねる）。
   * 続けて当てたときは、いくつも飛ぶ（多すぎるときは古いものから消す）
   */
  dmgPop(n, head = false) {
    if (!(n > 0)) return;
    const el = h(`div.gm-dmgfly${head ? '.is-head' : ''}`, null, head ? `ヘッドショット ${n}` : String(n));
    const flies = (this._flies ||= []);
    if (flies.length >= 12) flies.shift().remove();
    flies.push(el);
    this.root.append(el);
    const done = () => {
      el.remove();
      const k = flies.indexOf(el);
      if (k >= 0) flies.splice(k, 1);
    };
    const r = this.root.getBoundingClientRect();
    const sx = r.width / 2 + 22;
    const sy = r.height / 2 - 40;
    el.style.left = `${sx}px`;
    el.style.top = `${sy}px`;
    if (typeof el.animate !== 'function') {
      setTimeout(done, 900);
      return;
    }
    // 行き先: 左上の点数表の自分の点（表が見えないときは左上のすみ）
    const tgt = this.board.querySelector('.gm-row.me em');
    const b = tgt?.getBoundingClientRect();
    const tx = b && b.width ? b.left - r.left + b.width / 2 : 28;
    const ty = b && b.width ? b.top - r.top + b.height / 2 : 24;
    const dx = tx - sx;
    const dy = ty - sy;
    const jx = (Math.random() - 0.5) * 18; // 続けて出ても重ならないように、少し左右へ
    const T = (x, y, s) => `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${s})`;
    const a = el.animate(
      [
        { transform: T(0, 8, 1.35), opacity: 1 },
        { transform: T(jx, -16, 1.1), opacity: 1, offset: 0.3, easing: 'cubic-bezier(0.55, 0, 0.85, 0.35)' },
        { transform: T(dx * 0.45 + jx, dy * 0.55 - 30, 0.85), opacity: 1, offset: 0.62, easing: 'cubic-bezier(0.3, 0.6, 0.7, 1)' },
        { transform: T(dx, dy, 0.5), opacity: 0.95, offset: 0.94 },
        { transform: T(dx, dy, 0.4), opacity: 0 },
      ],
      { duration: 950, fill: 'forwards' },
    );
    a.onfinish = () => {
      done();
      // 着いた: 自分の点数をはねさせる（表が作り直されていても、今の自分の行を探す）
      const row = this.board.querySelector('.gm-row.me');
      if (!row) return;
      row.classList.remove('gm-bump');
      void row.offsetWidth;
      row.classList.add('gm-bump');
    };
    a.oncancel = done;
  }

  hitMarker(kill = false) {
    this.cross.classList.remove('is-hit', 'is-kill');
    void this.cross.offsetWidth;
    this.cross.classList.add(kill ? 'is-kill' : 'is-hit');
  }

  /** 当てられた（画面のふちが赤く） */
  /** 体力が少ない（30 以下）とき、画面のふちが赤くドクドクする */
  setLowHp(on) {
    if (this._key.low === on) return;
    this._key.low = on;
    this.lowHp.classList.toggle('on', on);
  }

  /** 走っている・加速パネルのとき、画面のふちに集中線（v: 0〜1） */
  speedLines(v) {
    const k = Math.round(Math.max(0, Math.min(1, v)) * 10) / 10;
    if (this._key.spd === k) return;
    this._key.spd = k;
    this.speed.style.opacity = String(k * 0.85);
  }

  /** 暗視ゴーグル（緑の画面・走査線）。night: 夜なら使い方を出す */
  setNightVision(on, night) {
    this.nvFx.classList.toggle('on', !!on);
    this.nvHint.hidden = !night || !!on;
    this.touch?.nvBtn?.classList.toggle('on', !!on);
  }

  hurt() {
    this.vignette.classList.remove('on');
    void this.vignette.offsetWidth;
    this.vignette.classList.add('on');
  }

  /** 照準が相手に重なっている（赤く） */
  setTarget(on) {
    if (this._key.tgt === on) return;
    this._key.tgt = on;
    this.cross.classList.toggle('is-on', on);
  }

  setHint(text) {
    this._set(this.hint, 'hint', text || '');
    this.hint.hidden = !text;
  }

  /**
   * 当てられた向きの印（照準のまわりの赤い弧）。list = [{ a: 撃ってきた場所の向き（世界）, k: 濃さ 0〜1 }]、yaw = いまの向き
   * 前 = (sin yaw, cos yaw)、右 = (-cos yaw, sin yaw) なので、画面の時計回りの角度は yaw - a
   */
  setHurtDirs(list, yaw) {
    while (this._hurtEls.length < list.length) {
      const el = h('div.gm-hurtdir');
      el.innerHTML = '<svg viewBox="0 0 260 260" aria-hidden="true"><path d="M81.4 25.8 A115 115 0 0 1 178.6 25.8"/><path class="tip" d="M118 14 L130 2 L142 14 Z"/></svg>';
      this.hurtDirs.append(el);
      this._hurtEls.push(el);
    }
    this._hurtEls.forEach((el, i) => {
      const d = list[i];
      el.hidden = !d;
      if (!d) return;
      el.style.transform = `rotate(${(yaw - d.a).toFixed(3)}rad)`;
      el.style.opacity = d.k.toFixed(2);
    });
  }

  dispose() {
    this.touch?.dispose();
    this.root.remove();
  }
}

/**
 * タッチ操作: 左下のスティックで移動、右側をなぞって視点、ボタン（発射・ジャンプ・ダッシュ・伏せ・アイテム）
 * 複数の指を同時に使える（指ごとに Pointer Events で追う）
 */
/** 指を捕まえる（指がもう離れているなどで失敗しても、操作は続ける） */
function capture(el, id) {
  try {
    el.setPointerCapture?.(id);
  } catch {
    // 捕まえられなくても、その要素の上での操作は届く
  }
}

export class GomuTouch {
  constructor(root) {
    this.mx = 0; // 右へ -1..1
    this.mz = 0; // 前へ -1..1
    this.lookDX = 0; // たまった視点の動き（ピクセル）
    this.lookDY = 0;
    this.fire = false;
    this.jump = false;
    this.dash = false;
    this.crouch = false;
    this.item = false;
    this.knob = h('div.gt-knob');
    this.stick = h('div.gt-stick', null, this.knob);
    // 左下の広い範囲のどこを触っても、スティックを動かせる（丸は左下に止まったまま）
    this.zone = h('div.gt-zone', { 'data-ctl': '' }, this.stick);
    this.look = h('div.gt-look', { 'data-ctl': '' });
    const btn = (cls, text) => h(`div.gt-btn.${cls}`, { 'data-ctl': '' }, text);
    this.fireBtn = btn('gt-fire', '発射');
    this.jumpBtn = btn('gt-jump', 'ジャンプ');
    this.dashBtn = btn('gt-dash', '走る');
    this.runBtn = this.dashBtn;
    this.run = false; // 走る（押すたびに切り替え。ゲージが空になると止まる）
    this.bomb = false; // 爆弾ボタンを押している間（離すと投げる）
    this.bombBtn = btn('gt-bomb', '爆弾');
    this.mine = false; // 地雷（押した瞬間）
    this.mineBtn = btn('gt-mine', '地雷');
    this.bark = false; // 遠吠え（押した瞬間）
    this.barkBtn = btn('gt-bark', 'ワン');
    this.crouchBtn = btn('gt-crouch', '伏せ');
    this.zoomBtn = btn('gt-zoom', 'のぞく');
    this.nv = false; // 暗視ゴーグル（押した瞬間）
    this.nvBtn = btn('gt-nv', '暗視');
    this.onZoom = null;
    this.el = h('div.gomu-touch', null, this.look, this.zone, this.fireBtn, this.jumpBtn, this.dashBtn, this.bombBtn, this.mineBtn, this.barkBtn, this.nvBtn, this.crouchBtn, this.zoomBtn);
    root.append(this.el);
    // 長押しで出るメニュー・文字の選択を止める（出ると押している指が取り消され、マシンガンが止まる）
    for (const ev of ['contextmenu', 'selectstart', 'dragstart']) this.el.addEventListener(ev, (e) => e.preventDefault());
    this._bindStick();
    this._bindLook(this.look);
    // 発射ボタンは押している間ずっと撃つ。押したまま指を動かすと視点も動く
    this._hold(this.fireBtn, (on) => (this.fire = on), true);
    this._press(this.jumpBtn, () => (this.jump = true));
    this._press(this.dashBtn, () => this.setRun(!this.run));
    this._hold(this.bombBtn, (on) => (this.bomb = on), true);
    this._press(this.barkBtn, () => (this.bark = true));
    this._press(this.mineBtn, () => (this.mine = true));
    this._press(this.nvBtn, () => (this.nv = true));
    this._press(this.zoomBtn, () => this.onZoom?.());
    this._press(this.crouchBtn, () => {
      this.crouch = !this.crouch;
      this.crouchBtn.classList.toggle('on', this.crouch);
    });
  }

  _bindStick() {
    const el = this.zone;
    const st = this.stick;
    let id = null;
    let cx = 0;
    let cy = 0;
    const R = 50;
    const DEAD = 0.12; // 真ん中の少しの揺れは止まっている扱い
    // スティックの丸は動かさない（左下の決まった場所）。左下の範囲のどこを触っても、丸の真ん中からの向きで進む
    const move = (e) => {
      let dx = e.clientX - cx;
      let dy = e.clientY - cy;
      const l = Math.hypot(dx, dy);
      if (l > R) {
        dx = (dx / l) * R;
        dy = (dy / l) * R;
      }
      const m = Math.hypot(dx, dy) / R;
      const k = m < DEAD ? 0 : (m - DEAD) / (1 - DEAD) / (m || 1);
      this.mx = (dx / R) * k;
      this.mz = (-dy / R) * k;
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (id != null) return;
      id = e.pointerId;
      try {
        el.setPointerCapture?.(id);
      } catch {
        // 指を捕まえられなくても動かせる
      }
      const r = st.getBoundingClientRect();
      cx = r.left + r.width / 2;
      cy = r.top + r.height / 2;
      st.classList.add('on');
      move(e);
    });
    el.addEventListener('pointermove', (e) => e.pointerId === id && move(e));
    const end = (e) => {
      if (e && e.pointerId !== id) return;
      id = null;
      this.mx = this.mz = 0;
      this.knob.style.transform = '';
      st.classList.remove('on');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  }

  /** なぞった分だけ視点を動かす（指ごとに、前の位置との差）。ほとんど動かさずに短く触れたら「タップ」= 1 発撃つ */
  _bindLook(el) {
    const last = new Map();
    const start = new Map();
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      capture(el, e.pointerId);
      last.set(e.pointerId, [e.clientX, e.clientY]);
      start.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 });
    });
    el.addEventListener('pointermove', (e) => {
      const p = last.get(e.pointerId);
      if (!p) return;
      this.lookDX += e.clientX - p[0];
      this.lookDY += e.clientY - p[1];
      last.set(e.pointerId, [e.clientX, e.clientY]);
      const s = start.get(e.pointerId);
      if (s) s.moved = Math.max(s.moved, Math.hypot(e.clientX - s.x, e.clientY - s.y));
    });
    const end = (e) => {
      last.delete(e.pointerId);
      const s = start.get(e.pointerId);
      start.delete(e.pointerId);
      if (e.type === 'pointerup' && s && s.moved < 14 && performance.now() - s.t < 350) this.tap = true;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  _hold(el, set, look = false) {
    const last = new Map();
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      capture(el, e.pointerId);
      set(true);
      el.classList.add('down');
      last.set(e.pointerId, [e.clientX, e.clientY]);
    });
    el.addEventListener('pointermove', (e) => {
      const p = last.get(e.pointerId);
      if (!p || !look) return;
      this.lookDX += e.clientX - p[0];
      this.lookDY += e.clientY - p[1];
      last.set(e.pointerId, [e.clientX, e.clientY]);
    });
    // 指が本当に触れている数（タッチのイベントで数える）。ブラウザの都合で押している途中に pointercancel が来ても、
    // 指がまだ触れていれば押したままにする（長押しでマシンガンを撃ち続けられるように）
    let touching = 0;
    el.addEventListener('touchstart', (e) => (touching = e.targetTouches.length), { passive: true });
    const touchEnd = (e) => {
      touching = e.targetTouches.length;
      if (touching === 0 && !last.size) {
        set(false);
        el.classList.remove('down');
      }
    };
    el.addEventListener('touchend', touchEnd);
    el.addEventListener('touchcancel', touchEnd);
    const up = (e) => {
      if (e.type === 'pointercancel' && touching > 0) {
        last.delete(e.pointerId);
        return; // 指はまだ触れている（離したときに touchend で止める）
      }
      last.delete(e.pointerId);
      if (last.size) return;
      set(false);
      el.classList.remove('down');
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  _press(el, fn) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      fn();
      el.classList.add('down');
      setTimeout(() => el.classList.remove('down'), 120);
    });
  }

  /** 押した瞬間のもの（ジャンプ・ダッシュ・アイテム）を 1 回だけ取り出す */
  /** 走る（タッチ）の切り替え */
  setRun(on) {
    this.run = !!on;
    this.runBtn.classList.toggle('on', this.run);
  }

  take() {
    const r = { jump: this.jump, dash: this.dash, item: this.item, bark: this.bark, nv: this.nv, mine: this.mine };
    this.jump = this.dash = this.item = this.bark = this.nv = this.mine = false;
    return r;
  }

  /** 画面をタップした（1 回だけ取り出す） */
  takeTap() {
    const r = this.tap;
    this.tap = false;
    return !!r;
  }

  takeLook() {
    const r = [this.lookDX, this.lookDY];
    this.lookDX = this.lookDY = 0;
    return r;
  }

  dispose() {
    this.el.remove();
  }
}
