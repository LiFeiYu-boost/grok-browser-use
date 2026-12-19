(() => {
  const ROOT_ID = "bb-pointer-root";
  const VERSION = "spring-2";
  const POS_KEY = "bb-pointer-pos";

  if (window.__bbPointer && window.__bbPointer.version === VERSION) {
    return;
  }

  const STEP_SEC = 1 / 240;
  const MIN_FRAME_SEC = 1 / 60;
  const MAX_FRAME_SEC = 0.05;
  const SHORT_DISTANCE = 180;
  const TIP_OFFSET_X = 4;
  const TIP_OFFSET_Y = 3;

  const MARKUP = `
    <style>
      :host {
        all: initial;
      }
      .bb-stage {
        position: fixed;
        inset: 0;
        overflow: hidden;
        pointer-events: none;
        contain: layout style;
      }
      .bb-cursor {
        position: absolute;
        left: 0;
        top: 0;
        width: 28px;
        height: 28px;
        transform-origin: ${TIP_OFFSET_X}px ${TIP_OFFSET_Y}px;
        will-change: transform, opacity;
        opacity: 0;
        filter: drop-shadow(0 2px 5px rgba(10, 12, 16, 0.28))
                drop-shadow(0 0.5px 1.5px rgba(10, 12, 16, 0.22));
      }
      .bb-cursor svg {
        display: block;
        width: 28px;
        height: 28px;
        overflow: visible;
      }
      .bb-ripple {
        position: absolute;
        left: 0;
        top: 0;
        width: 28px;
        height: 28px;
        margin-left: -14px;
        margin-top: -14px;
        border-radius: 999px;
        border: 1.5px solid rgba(17, 19, 24, 0.52);
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.82), inset 0 0 0 1px rgba(255, 255, 255, 0.45);
        pointer-events: none;
        opacity: 0;
        transform: translate3d(-9999px, -9999px, 0) scale(0.3);
        will-change: transform, opacity;
      }
      .bb-ripple.active {
        animation: bb-ripple-pop 420ms cubic-bezier(0.18, 0.85, 0.32, 1) forwards;
      }
      @keyframes bb-ripple-pop {
        0% {
          opacity: 0.92;
          transform: translate3d(var(--rx), var(--ry), 0) scale(0.32);
        }
        65% {
          opacity: 0.45;
          transform: translate3d(var(--rx), var(--ry), 0) scale(1.38);
        }
        100% {
          opacity: 0;
          transform: translate3d(var(--rx), var(--ry), 0) scale(1.72);
        }
      }
    </style>
    <div class="bb-stage">
      <div class="bb-ripple" id="bb-ripple"></div>
      <div class="bb-cursor" id="bb-cursor">
        <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none">
          <defs>
            <linearGradient id="bbBody" x1="4" y1="3" x2="21" y2="23" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#2b303a"/>
              <stop offset="52%" stop-color="#14171d"/>
              <stop offset="100%" stop-color="#090b0f"/>
            </linearGradient>
            <linearGradient id="bbEdge" x1="5" y1="4" x2="12" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#f3f5f9" stop-opacity="0.58"/>
              <stop offset="100%" stop-color="#9aa3b2" stop-opacity="0.06"/>
            </linearGradient>
          </defs>
          <path
            d="M4.2 3.2L21.4 13.85C22.25 14.38 22.02 15.66 21.04 15.88L14.2 17.38L10.75 23.45C10.24 24.34 8.9 24.08 8.74 23.06L4.02 4.18C3.86 3.55 4.46 3.04 4.2 3.2Z"
            fill="url(#bbBody)"
            stroke="#ffffff"
            stroke-width="1.65"
            stroke-linejoin="round"
          />
          <path
            d="M5.4 5.2L9.35 20.9L12.1 16.05L5.4 5.2Z"
            fill="url(#bbEdge)"
          />
        </svg>
      </div>
    </div>
  `;

  function clamp(v, lo, hi) {
    return Math.min(Math.max(v, lo), hi);
  }

  function createSpring(value, response, dampingFraction) {
    return {
      value,
      target: value,
      velocity: 0,
      response,
      dampingFraction,
      acc: 0,
    };
  }

  function resetSpring(s, value) {
    s.value = value;
    s.target = value;
    s.velocity = 0;
    s.acc = 0;
  }

  function stepSpring(s, dt) {
    const response = Math.max(0.01, s.response);
    const omega = (Math.PI * 2) / response;
    const stiffness = omega * omega;
    const damping = 2 * s.dampingFraction * omega;
    s.acc += dt;
    while (s.acc >= STEP_SEC) {
      const accel = (s.target - s.value) * stiffness - s.velocity * damping;
      s.velocity += accel * STEP_SEC;
      s.value += s.velocity * STEP_SEC;
      s.acc -= STEP_SEC;
    }
    if (
      Math.abs(s.target - s.value) < 0.08 &&
      Math.abs(s.velocity) < 0.6
    ) {
      s.value = s.target;
      s.velocity = 0;
      return true;
    }
    return false;
  }

  function cubicPoint(p0, p1, p2, p3, t) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
      x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
      y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
    };
  }

  function cubicTangent(p0, p1, p2, p3, t) {
    const u = 1 - t;
    return {
      x:
        3 * u * u * (p1.x - p0.x) +
        6 * u * t * (p2.x - p1.x) +
        3 * t * t * (p3.x - p2.x),
      y:
        3 * u * u * (p1.y - p0.y) +
        6 * u * t * (p2.y - p1.y) +
        3 * t * t * (p3.y - p2.y),
    };
  }

  function buildArcPath(start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dist = Math.hypot(dx, dy);
    const nx = -dy / (dist || 1);
    const ny = dx / (dist || 1);
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const margin = 24;
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;
    const arcMag = clamp(dist * 0.22, 28, 160);

    // Pick the arc side that stays closer to viewport center (avoids clipping).
    const posX = midX + nx * arcMag;
    const posY = midY + ny * arcMag;
    const negX = midX - nx * arcMag;
    const negY = midY - ny * arcMag;
    const posDist = Math.hypot(posX - vw / 2, posY - vh / 2);
    const negDist = Math.hypot(negX - vw / 2, negY - vh / 2);
    const sign = posDist <= negDist ? 1 : -1;

    const c1 = {
      x: clamp(start.x + dx * 0.28 + nx * arcMag * 0.85 * sign, margin, Math.max(margin, vw - margin)),
      y: clamp(start.y + dy * 0.28 + ny * arcMag * 0.85 * sign, margin, Math.max(margin, vh - margin)),
    };
    const c2 = {
      x: clamp(start.x + dx * 0.72 + nx * arcMag * 0.55 * sign, margin, Math.max(margin, vw - margin)),
      y: clamp(start.y + dy * 0.72 + ny * arcMag * 0.55 * sign, margin, Math.max(margin, vh - margin)),
    };
    return { p0: start, p1: c1, p2: c2, p3: end, dist };
  }

  function readPos() {
    try {
      const raw = sessionStorage.getItem(POS_KEY);
      if (raw) {
        const pos = JSON.parse(raw);
        if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) return pos;
      }
    } catch {
      // ignore
    }
    return {
      x: Math.max(48, Math.round((window.innerWidth || 1200) * 0.32)),
      y: Math.max(64, Math.round((window.innerHeight || 800) * 0.28)),
    };
  }

  function writePos(x, y) {
    try {
      sessionStorage.setItem(POS_KEY, JSON.stringify({ x, y }));
    } catch {
      // ignore
    }
  }

  let rootEl = null;
  let cursorEl = null;
  let rippleEl = null;
  let rafId = null;
  let lastTs = 0;
  let screenshotHidden = false;
  let initializedPos = false;

  const initial = readPos();
  const state = {
    x: initial.x,
    y: initial.y,
    targetX: initial.x,
    targetY: initial.y,
    springX: createSpring(initial.x, 0.14, 0.92),
    springY: createSpring(initial.y, 0.14, 0.92),
    progressSpring: createSpring(1, 0.22, 0.9),
    tiltSpring: createSpring(0, 0.14, 0.88),
    scaleSpring: createSpring(1, 0.11, 0.82),
    opacitySpring: createSpring(0, 0.18, 0.92),
    arc: null,
  };

  function ensure() {
    let existing = document.getElementById(ROOT_ID);
    if (existing && existing.dataset.bbVersion === VERSION && cursorEl) {
      applyRootVisibility();
      return existing;
    }
    if (existing) existing.remove();
    const oldLegacy = document.getElementById("gbc-pointer-root");
    if (oldLegacy) oldLegacy.remove();

    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.dataset.bbPointer = "1";
    root.dataset.bbVersion = VERSION;
    root.setAttribute("aria-hidden", "true");
    root.style.cssText =
      "position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important;";
    const shadow = root.attachShadow({ mode: "open" });
    shadow.innerHTML = MARKUP;
    (document.documentElement || document.body).appendChild(root);

    rootEl = root;
    cursorEl = shadow.getElementById("bb-cursor");
    rippleEl = shadow.getElementById("bb-ripple");

    if (!initializedPos) {
      const pos = readPos();
      state.x = pos.x;
      state.y = pos.y;
      state.targetX = pos.x;
      state.targetY = pos.y;
      resetSpring(state.springX, pos.x);
      resetSpring(state.springY, pos.y);
      initializedPos = true;
    }
    applyRootVisibility();
    paint();
    return root;
  }

  function applyRootVisibility() {
    if (!rootEl) return;
    if (screenshotHidden) {
      rootEl.style.setProperty("opacity", "0", "important");
      rootEl.style.setProperty("visibility", "hidden", "important");
    } else {
      rootEl.style.setProperty("opacity", "1", "important");
      rootEl.style.setProperty("visibility", "visible", "important");
    }
  }

  function paint() {
    if (!cursorEl) return;
    const tx = Math.round((state.x - TIP_OFFSET_X) * 100) / 100;
    const ty = Math.round((state.y - TIP_OFFSET_Y) * 100) / 100;
    const tilt = Math.round(state.tiltSpring.value * 100) / 100;
    const scale = Math.round(state.scaleSpring.value * 1000) / 1000;
    const opacity = clamp(state.opacitySpring.value, 0, 1);
    cursorEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) rotate(${tilt}deg) scale(${scale})`;
    cursorEl.style.opacity = String(Math.round(opacity * 1000) / 1000);
  }

  function scheduleFrame() {
    if (rafId != null) return;
    lastTs = performance.now();
    rafId = requestAnimationFrame(tick);
  }

  function tick(ts) {
    rafId = null;
    const dt = clamp((ts - lastTs) / 1000 || MIN_FRAME_SEC, MIN_FRAME_SEC, MAX_FRAME_SEC);
    lastTs = ts;

    let settled = true;

    if (state.arc) {
      const done = stepSpring(state.progressSpring, dt);
      const t = clamp(state.progressSpring.value, 0, 1);
      const pt = cubicPoint(state.arc.p0, state.arc.p1, state.arc.p2, state.arc.p3, t);
      const tan = cubicTangent(state.arc.p0, state.arc.p1, state.arc.p2, state.arc.p3, t);
      const speed = Math.hypot(tan.x, tan.y) * Math.abs(state.progressSpring.velocity);
      // Subtle aerodynamic banking during flight, returns smoothly to 0 on arrival.
      const bank = clamp((tan.x / (Math.hypot(tan.x, tan.y) || 1)) * 12 * Math.sin(t * Math.PI), -14, 14);
      state.tiltSpring.target = done ? 0 : bank;
      state.x = pt.x;
      state.y = pt.y;
      resetSpring(state.springX, pt.x);
      resetSpring(state.springY, pt.y);
      if (done || t >= 0.999) {
        state.x = state.arc.p3.x;
        state.y = state.arc.p3.y;
        resetSpring(state.springX, state.x);
        resetSpring(state.springY, state.y);
        state.arc = null;
        state.tiltSpring.target = 0;
      } else {
        settled = false;
      }
      void speed;
    } else {
      const sxDone = stepSpring(state.springX, dt);
      const syDone = stepSpring(state.springY, dt);
      const vx = state.springX.velocity;
      state.x = state.springX.value;
      state.y = state.springY.value;
      state.tiltSpring.target = sxDone && syDone ? 0 : clamp(vx / 140, -10, 10);
      if (!sxDone || !syDone) settled = false;
    }

    const tiltDone = stepSpring(state.tiltSpring, dt);
    const scaleDone = stepSpring(state.scaleSpring, dt);
    const opDone = stepSpring(state.opacitySpring, dt);
    if (!tiltDone || !scaleDone || !opDone) settled = false;

    paint();
    if (!settled) {
      scheduleFrame();
    }
  }

  function move(x, y) {
    ensure();
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    state.opacitySpring.target = 1;
    state.targetX = nx;
    state.targetY = ny;
    writePos(nx, ny);

    const dist = Math.hypot(nx - state.x, ny - state.y);
    if (dist < 1) {
      state.x = nx;
      state.y = ny;
      state.arc = null;
      resetSpring(state.springX, nx);
      resetSpring(state.springY, ny);
      paint();
      scheduleFrame();
      return;
    }

    if (dist > SHORT_DISTANCE) {
      state.arc = buildArcPath({ x: state.x, y: state.y }, { x: nx, y: ny });
      const response = clamp(0.16 + dist / 4200, 0.17, 0.3);
      state.progressSpring = createSpring(0, response, 0.9);
      state.progressSpring.target = 1;
    } else {
      state.arc = null;
      state.springX.target = nx;
      state.springY.target = ny;
    }
    scheduleFrame();
  }

  function show() {
    ensure();
    state.opacitySpring.target = 1;
    if (state.opacitySpring.value < 0.05) {
      resetSpring(state.opacitySpring, 1);
    }
    paint();
    scheduleFrame();
    return {
      has: true,
      left: `${Math.round(state.targetX)}px`,
      top: `${Math.round(state.targetY)}px`,
    };
  }

  function pulse() {
    ensure();
    state.scaleSpring.value = 0.86;
    state.scaleSpring.velocity = -0.8;
    state.scaleSpring.target = 1;
    if (rippleEl) {
      rippleEl.classList.remove("active");
      rippleEl.style.setProperty("--rx", `${Math.round(state.targetX)}px`);
      rippleEl.style.setProperty("--ry", `${Math.round(state.targetY)}px`);
      void rippleEl.offsetWidth;
      rippleEl.classList.add("active");
    }
    scheduleFrame();
  }

  function setScreenshotHidden(hidden) {
    screenshotHidden = Boolean(hidden);
    if (rootEl) {
      applyRootVisibility();
      void rootEl.offsetHeight;
    }
  }

  async function moveToUid(uid) {
    const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(uid)) : String(uid);
    const el = document.querySelector(`[data-bb-uid="${esc}"]`);
    if (!el) return { ok: false, error: "uid not found: " + uid };
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    move(x, y);
    await new Promise((res) => setTimeout(res, 220));
    return { ok: true, x, y };
  }

  window.__bbPointer = {
    version: VERSION,
    ensure,
    move,
    pulse,
    moveToUid,
    show,
    setScreenshotHidden,
  };

  let allowed = false;
  const boot = () => {
    if (!allowed) return;
    show();
  };
  try {
    chrome.runtime.sendMessage({ type: "bb-should-paint" }, (res) => {
      allowed = Boolean(res && res.paint);
      if (allowed) boot();
    });
  } catch {
    // ignore
  }
  if (document.documentElement) boot();
  else document.addEventListener("DOMContentLoaded", boot, { once: true });
})();
