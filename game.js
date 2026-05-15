(() => {
  "use strict";

  const canvas = document.getElementById("canvas");
  const ctx = canvas.getContext("2d");

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const W = canvas.width;
  const H = canvas.height;

  /** @typedef {{ x: number, y: number }} Pt */

  /** @returns {Pt} */
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

  /** @param {number} v @param {number} lo @param {number} hi */
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /**
   * Build a composite polyline follower (closed circuits supported).
   * @param {readonly Pt[]} pts
   * @param {readonly number[]} segLens
   * @returns {(u: number) => { pt: Pt, angle: number }}
   */
  function makeParameterizedPath(pts, segLens) {
    const total = Math.max(segLens.reduce((s, len) => s + len, 0), 1e-6);

    /** @returns {Pt} */
    function pointAlong(distAlong) {
      let d = clamp(distAlong, 0, total);
      for (let i = 0; i < segLens.length; i++) {
        const segLen = segLens[i];
        const tail = i === segLens.length - 1;
        if (tail || d <= segLen) {
          const t = segLen <= 1e-9 ? 1 : clamp(d / segLen, 0, 1);
          return lerp(pts[i], pts[i + 1], t);
        }
        d -= segLen;
      }
      return pts[pts.length - 1];
    }

    /** Match resolution of sampled rail so wagons tilt smoothly along loop */
    const epsAlong = clamp(total * 0.004, 1.05, Math.max(total * 0.02, 2));

    return (u) => {
      const dist = clamp(u, 0, 1) * total;
      const pt = pointAlong(dist);
      const pb = pointAlong(dist - epsAlong);
      const pf = pointAlong(dist + epsAlong);
      let angle = Math.atan2(pf.y - pb.y, pf.x - pb.x);
      if (!Number.isFinite(angle)) angle = 0;
      return { pt, angle };
    };
  }

  /** Polyfill-ish for Safari without native roundRect (must register before draws). */
  if (!CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
      const rr = typeof r === "number" ? r : 0;
      this.moveTo(x + rr, y);
      this.lineTo(x + w - rr, y);
      this.quadraticCurveTo(x + w, y, x + w, y + rr);
      this.lineTo(x + w, y + h - rr);
      this.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
      this.lineTo(x + rr, y + h);
      this.quadraticCurveTo(x, y + h, x, y + h - rr);
      this.lineTo(x, y + rr);
      this.quadraticCurveTo(x, y, x + rr, y);
      this.closePath();
    };
  }

  /** Discrete samples along quadratic Bezier ABC */
  function quadraticSamples(A, B, C, samples) {
    /** @type {Pt[]} */
    const out = [];
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const mt = 1 - t;
      const x = mt * mt * A.x + 2 * mt * t * B.x + t * t * C.x;
      const y = mt * mt * A.y + 2 * mt * t * B.y + t * t * C.y;
      out.push({ x, y });
    }
    return out;
  }

  /** Arc sampled counterclockwise in canvas coords */
  function arcSamples(cx, cy, r, startAngle, sweep, samples) {
    /** @type {Pt[]} */
    const out = [];
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const theta = startAngle + sweep * t;
      out.push({ x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) });
    }
    return out;
  }

  function chainDistance(pts) {
    /** @type {number[]} */
    const lens = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1].x - pts[i].x;
      const dy = pts[i + 1].y - pts[i].y;
      const len = Math.hypot(dx, dy);
      lens.push(len);
      total += len;
    }
    return { lens, total };
  }

  function buildRail() {
    /** @type {Pt[]} */
    let pts = [];
    pts = pts.concat(
      quadraticSamples(
        { x: 40, y: H * 0.68 },
        { x: W * 0.25, y: H * 0.7 },
        { x: W * 0.36, y: H * 0.56 },
        24
      )
    );

    /** Loop — tight vertical-ish circle-ish shape */
    const cx = W * 0.52;
    const cy = H * 0.44;
    const r = Math.min(W, H) * 0.2;
    const entryAng = Math.atan2(H * 0.56 - cy, W * 0.36 - cx);
    const exitAng = entryAng + Math.PI * 1.93;
    const sweep = exitAng - entryAng;
    pts = pts.concat(arcSamples(cx, cy, r, entryAng, sweep, 96));

    pts = pts.concat(
      quadraticSamples(
        { x: cx + r * Math.cos(exitAng), y: cy + r * Math.sin(exitAng) },
        { x: W * 0.74, y: H * 0.7 },
        { x: W - 40, y: H * 0.66 },
        28
      )
    );

    const lapStart = pts[0];
    const lapExit = pts[pts.length - 1];
    const mid = {
      x: (lapExit.x + lapStart.x) / 2,
      y: Math.min(H * 0.94, Math.max(lapExit.y, lapStart.y, H * 0.74) + 110),
    };
    pts = pts.concat(quadraticSamples(lapExit, mid, lapStart, 56).slice(1));

    const { lens } = chainDistance(pts);

    /** @typedef {{ pts: Pt[], lens: number[], sampler: ReturnType<typeof makeParameterizedPath> }} Rail */
    /** @type {Rail} */
    const rail = { pts, lens, sampler: makeParameterizedPath(pts, lens) };
    return rail;
  }

  const rail = buildRail();

  /** @typedef {{ life: number, x: number, y: number, vx: number, vy: number, hue: number, size: number }} Spark */
  /** @type {Spark[]} */
  const sparks = [];

  /** @type {AudioContext|null} */
  let audioCtx = null;

  function ensureAudio() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return audioCtx;
  }

  function playChime(freq) {
    try {
      const ac = ensureAudio();
      if (ac.state === "suspended") ac.resume();
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = "sine";
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.001, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.06, ac.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0008, ac.currentTime + 0.25);
      o.connect(g).connect(ac.destination);
      o.start(ac.currentTime);
      o.stop(ac.currentTime + 0.28);
    } catch {
      /* noop */
    }
  }

  const baseSpeed = prefersReducedMotion ? 0.12 : 0.22;

  /** @typedef {{ progress: number, speedBoost: number, bounce: number, tilt: number, streak: boolean }} Rider */
  const rider = /** @type {Rider} */ ({
    progress: 0,
    speedBoost: 0,
    bounce: 0,
    tilt: 0,
    streak: false,
  });

  function spawnSparkBurst(x, y) {
    const n = prefersReducedMotion ? 6 : 14;
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = prefersReducedMotion ? 1 + Math.random() * 2 : 2 + Math.random() * 5;
      sparks.push({
        life: prefersReducedMotion ? 0.5 : 0.95,
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 1.8,
        hue: 18 + Math.random() * 300,
        size: 4 + Math.random() * 7,
      });
    }
    playChime(520 + Math.random() * 180);
    rider.speedBoost = Math.min(0.58, rider.speedBoost + 0.12);
    rider.bounce = 1;
    rider.streak = true;
    setTimeout(() => {
      rider.streak = false;
    }, 320);
    window.dispatchEvent(new CustomEvent("loopgame:spark", { detail: { x, y } }));
  }

  function drawRails() {
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    ctx.lineWidth = 22;
    ctx.strokeStyle = "rgb(118 142 173 / 0.35)";
    ctx.beginPath();
    ctx.moveTo(rail.pts[0].x, rail.pts[0].y);
    for (let i = 1; i < rail.pts.length; i++) ctx.lineTo(rail.pts[i].x, rail.pts[i].y);
    ctx.stroke();

    ctx.lineWidth = 16;
    const grad = ctx.createLinearGradient(0, H * 0.3, W, H * 0.75);
    grad.addColorStop(0, "#c8f5ff");
    grad.addColorStop(0.48, "#9ee5ff");
    grad.addColorStop(1, "#d5c5ff");
    ctx.strokeStyle = grad;
    ctx.beginPath();
    ctx.moveTo(rail.pts[0].x, rail.pts[0].y);
    for (let i = 1; i < rail.pts.length; i++) ctx.lineTo(rail.pts[i].x, rail.pts[i].y);
    ctx.stroke();

    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgb(255 255 255 / 0.55)";
    ctx.setLineDash([16, 16]);
    ctx.beginPath();
    ctx.moveTo(rail.pts[0].x, rail.pts[0].y);
    for (let i = 1; i < rail.pts.length; i++) ctx.lineTo(rail.pts[i].x, rail.pts[i].y);
    ctx.stroke();
    ctx.restore();
  }

  function drawGrass() {
    ctx.save();
    const g = ctx.createLinearGradient(0, H * 0.82, 0, H);
    g.addColorStop(0, "#9fe8a9");
    g.addColorStop(1, "#7bc77f");
    ctx.fillStyle = g;
    ctx.fillRect(0, H * 0.74, W, H * 0.26);
    ctx.restore();
  }

  function drawWagon(x, y, angleRad, wagBounce, streak) {
    ctx.save();
    ctx.translate(x, y - wagBounce * 14);
    ctx.rotate(angleRad + rider.tilt);

    ctx.scale(1, 1);
    ctx.fillStyle = "rgb(245 239 247 / 0.92)";
    roundRectCentered(ctx, -4, -3, 86, 48, 14);
    ctx.fill();

    const bodyGrad = ctx.createLinearGradient(-40, -30, 50, 30);
    bodyGrad.addColorStop(0, "#ff76b5");
    bodyGrad.addColorStop(1, "#7c64ff");
    ctx.fillStyle = bodyGrad;
    roundRectCentered(ctx, 0, 0, 78, 40, 12);
    ctx.fill();

    ctx.fillStyle = "#fff7e6";
    roundRectCentered(ctx, 18, -6, 30, 20, 8);
    ctx.fill();

    ctx.fillStyle = "#2b2f4a";
    ctx.beginPath();
    ctx.arc(30, -2, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffe566";
    roundRectCentered(ctx, -28, -4, 10, 8, 3);
    ctx.fill();

    const wy = 18;
    [-18, 26].forEach((wx) => {
      ctx.fillStyle = "#2f3144";
      ctx.beginPath();
      ctx.arc(wx, wy, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#d7def2";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(wx, wy, 4.5, 0, Math.PI * 2);
      ctx.stroke();
    });

    ctx.restore();

    if (streak) {
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = "rgb(255 255 255 / 0.9)";
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      const px = x - Math.cos(angleRad) * 26;
      const py = y - Math.sin(angleRad) * 26 - wagBounce * 14;
      ctx.beginPath();
      ctx.moveTo(px - Math.cos(angleRad) * 32, py - Math.sin(angleRad) * 32);
      ctx.lineTo(px - Math.cos(angleRad) * 10, py - Math.sin(angleRad) * 10);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** @param {CanvasRenderingContext2D} ctx2 */
  function roundRectCentered(ctx2, cx, cy, w, h, r) {
    const x = cx - w / 2;
    const y = cy - h / 2;
    const rr = Math.min(r, w / 2, h / 2);
    ctx2.beginPath();
    ctx2.roundRect(x, y, w, h, rr);
  }

  function updateSparks(dt) {
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.life -= dt * 1.05;
      s.x += s.vx;
      s.y += s.vy;
      s.vy += prefersReducedMotion ? 0 : 18 * dt;
      if (s.life <= 0) sparks.splice(i, 1);
    }
  }

  function drawSparks() {
    for (const s of sparks) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, s.life);
      ctx.fillStyle = `hsl(${s.hue}deg 92% 70%)`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /** @typedef {{ cx: number, cy: number, r: number, warm: boolean }[]} Tree */
  /** @type {Tree} */
  const trees = [
    { cx: W * 0.08, cy: H * 0.64, r: 36, warm: false },
    { cx: W * 0.16, cy: H * 0.67, r: 28, warm: true },
    { cx: W * 0.86, cy: H * 0.62, r: 32, warm: false },
    { cx: W * 0.92, cy: H * 0.65, r: 24, warm: true },
  ];

  function drawTrees() {
    for (const tr of trees) {
      ctx.save();
      ctx.fillStyle = "#6b5544";
      ctx.fillRect(tr.cx - 8, tr.cy + 14, 16, 40);
      const g = ctx.createRadialGradient(tr.cx - tr.r * 0.35, tr.cy - tr.r * 0.35, tr.r * 0.1, tr.cx, tr.cy, tr.r);
      const col = tr.warm ? { a: "#9be38a", b: "#4eb36b" } : { a: "#8fe0c5", b: "#3aaf8f" };
      g.addColorStop(0, col.a);
      g.addColorStop(1, col.b);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(tr.cx, tr.cy - 8, tr.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  let lastTs = /** @type {number|null} */ (null);

  /** @type {DOMHighResTimeStamp} */
  function frame(now) {
    const dtMs = lastTs == null ? 16 : now - lastTs;
    lastTs = now;
    const dt = Math.min(48, dtMs) / 1000;

    rider.speedBoost = Math.max(0, rider.speedBoost - dt * (prefersReducedMotion ? 0.35 : 0.52));
    const speedThisFrame = Math.min(prefersReducedMotion ? 0.22 : 0.38, baseSpeed + rider.speedBoost);
    rider.progress = (rider.progress + dt * speedThisFrame) % 1;

    rider.bounce = Math.max(0, rider.bounce - dt * 3.8);
    const wagBounce = Math.sin(now * (prefersReducedMotion ? 0.016 : 0.022)) * 0.06 + rider.bounce * Math.sin(now * 0.05);

    const { pt, angle } = rail.sampler(rider.progress);

    rider.tilt = Math.cos(rider.progress * Math.PI * 2) * 0.035;

    updateSparks(dt);

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "rgb(0 0 0 / 0)";
    ctx.fillRect(0, 0, W, H);

    drawGrass();
    drawTrees();
    drawRails();

    drawWagon(pt.x, pt.y, angle, wagBounce, rider.streak);

    drawSparks();
    ctx.restore();

    window.requestAnimationFrame(frame);
  }

  function tapFromEvent(ev) {
    const rect = canvas.getBoundingClientRect();
    /** @type {number} */
    let cx;
    /** @type {number} */
    let cy;
    const anyEv = /** @type {MouseEvent | TouchEvent} */ (ev);
    if ("touches" in anyEv && anyEv.touches[0]) {
      cx = anyEv.touches[0].clientX;
      cy = anyEv.touches[0].clientY;
      ev.preventDefault();
    } else if ("changedTouches" in anyEv && anyEv.changedTouches[0]) {
      cx = anyEv.changedTouches[0].clientX;
      cy = anyEv.changedTouches[0].clientY;
    } else {
      const me = /** @type {MouseEvent} */ (anyEv);
      cx = me.clientX;
      cy = me.clientY;
    }

    const nx = clamp((cx - rect.left) / rect.width, 0, 1);
    const ny = clamp((cy - rect.top) / rect.height, 0, 1);
    const x = nx * W;
    const y = ny * H;
    const jitter = prefersReducedMotion ? 6 : 16;
    spawnSparkBurst(x + (Math.random() - 0.5) * jitter, y + (Math.random() - 0.5) * jitter);
  }

  canvas.addEventListener("pointerdown", (e) => {
    tapFromEvent(e);
  });

  document.addEventListener(
    "keydown",
    () => {
      const { pt } = rail.sampler(rider.progress);
      spawnSparkBurst(pt.x, pt.y - 10);
    },
    false
  );

  window.requestAnimationFrame(frame);

  canvas.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
    },
    false
  );

  window.loopGameExports = {
    /** @param {number} sx @param {number} sy */
    pulseJoyAtCanvas(sx, sy) {
      spawnSparkBurst(sx, sy);
    },
    pulseJoyOnWagon() {
      const { pt } = rail.sampler(rider.progress);
      spawnSparkBurst(pt.x, pt.y - 10);
    },
  };
})();
