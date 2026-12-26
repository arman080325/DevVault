/**
 * The vault: a tunnel of chambers, each closed by an iris door, traced in one
 * fragment shader. The form is not drawn here. The scene moves the form's own
 * element so that it always sits on the surface of the nearest door.
 *
 * Nothing is drawn while nothing moves, and without WebGL the same steps run
 * as plain fades (see `data-flat` in the stylesheet).
 */

const FOCAL = 1.5;
const REST = 2; // How far the camera waits in front of a door
const CHAMBER = 4.8; // From one door to the next
const PULSES = 4;
const MAX_PIXELS = 3_200_000;

const VERTEX = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAGMENT = `
precision highp float;
uniform vec2 uRes, uHalf, uPointer;
uniform vec3 uCam;
uniform float uCut, uInset, uHair, uReach, uOpen, uExit, uTheme, uProgress, uBusy, uAlarm, uTime, uSamples;
uniform vec4 uPulse;

const float F = ${FOCAL.toFixed(2)};
const float L = ${CHAMBER.toFixed(2)};
const float WALL = 0.36;
const float DEPTH = 0.13;
const float TAU = 6.2831853;

float hash(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }

/* Distance to the outline of the emblem's chamfered square */
float outline(vec2 q) {
  q = abs(q);
  return max(max(q.x - uHalf.x, q.y - uHalf.y), (q.x + q.y - uHalf.x - uHalf.y + uCut) * 0.7071);
}

/* Where a ray leaves a chamfered tube, which side it hits, and how near a corner */
float tube(vec2 o, vec2 d, float grow, out vec2 n, out float corner) {
  float best = 1e4, next = 1e4;
  n = vec2(0.0, 1.0);
  float slant = (uHalf.x + uHalf.y - uCut) * 0.7071 + grow;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * TAU / 8.0;
    vec2 m = vec2(cos(a), sin(a));
    float h = slant;
    if (i == 0 || i == 4) h = uHalf.x + grow;
    if (i == 2 || i == 6) h = uHalf.y + grow;
    float along = dot(d, m);
    if (along > 1e-5) {
      float t = (h - dot(o, m)) / along;
      if (t < best) { next = best; best = t; n = m; }
      else if (t < next) next = t;
    }
  }
  corner = (next - best) / best;
  return best;
}

vec4 trace(vec2 screen) {
  vec3 wallTone = mix(vec3(0.70, 0.315, 0.225), vec3(0.26, 0.155, 0.118), uTheme);
  vec3 frameTone = mix(vec3(0.47, 0.19, 0.13), vec3(0.105, 0.072, 0.058), uTheme);
  vec3 doorTone = mix(vec3(1.0, 0.988, 0.965), vec3(0.137, 0.118, 0.10), uTheme);
  vec3 seamTone = mix(vec3(0.42, 0.30, 0.22), vec3(0.0), uTheme);
  vec3 deepTone = mix(vec3(0.97, 0.76, 0.58), vec3(0.62, 0.24, 0.14), uTheme);
  vec3 lampTone = mix(vec3(1.0, 0.90, 0.76), vec3(0.96, 0.56, 0.40), uTheme);
  vec3 signal = mix(vec3(0.725, 0.31, 0.216), vec3(0.93, 0.55, 0.43), uTheme);
  vec3 wrong = mix(vec3(0.78, 0.08, 0.05), vec3(1.0, 0.36, 0.30), uTheme);
  signal = mix(signal, wrong, uAlarm);

  vec2 d = screen / F;
  vec3 o = uCam;

  vec2 side, inner, slim;
  float corner, c1, c2;
  float t = tube(o.xy, d, WALL, side, corner);
  float tInner = tube(o.xy, d, 0.0, inner, c1);
  float tSlim = tube(o.xy, d, WALL * 0.72, slim, c2);
  vec3 n = vec3(-side, 0.0);
  float kind = 0.0;

  /* Frames: a deep one around every door and slim ribs in between */
  float gap = L / 3.0;
  float first = floor(o.z / gap);
  for (int i = 0; i < 8; i++) {
    float index = first + float(i);
    bool major = mod(index + 0.5, 3.0) < 1.0;
    float z = index * gap - o.z;
    float deep = major ? DEPTH : DEPTH * 0.4;
    float face = z - deep;
    if (face > 0.0 && face < t && outline(o.xy + d * face) > (major ? 0.0 : WALL * 0.72)) {
      t = face; n = vec3(0.0, 0.0, -1.0); kind = 1.0;
    }
    float ti = major ? tInner : tSlim;
    if (ti < t && ti > face && ti < z + deep) {
      t = ti; n = vec3(-(major ? inner : slim), 0.0); kind = 1.0;
    }
  }

  /* Doors: the nearest may be opening, the one behind it is shut */
  float nearest = ceil(o.z / L - 1e-4);
  vec3 color = vec3(0.0);
  bool door = false;
  for (int j = 0; j < 2; j++) {
    float z = (nearest + float(j)) * L;
    float td = z - o.z;
    if (door || td <= 0.0 || td > t || z > uExit + 0.01) continue;
    vec2 q = o.xy + d * td;
    float rim = outline(q);
    if (rim > 0.0) continue;
    float open = j == 0 ? uOpen : 0.0;
    float hole = open * uReach;
    float twist = open * 1.25 + 0.2;
    float own = -1.0, seam = 1.0, blade = 0.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * TAU / 8.0 + twist;
      float s = dot(q, vec2(cos(a), sin(a))) - hole;
      float after = dot(q, vec2(cos(a + TAU / 8.0), sin(a + TAU / 8.0))) - hole;
      if (s > 0.0 && after <= 0.0) { own = s; seam = -after; blade = a; }
    }
    if (own < 0.0) continue;

    door = true;
    t = td;
    float moving = smoothstep(0.0, 0.08, open);
    float radius = length(q / uHalf);
    /* Blades catch the light a little differently. Quiet behind the form, clear at the rim. */
    float facet = cos(blade - atan(uPointer.y + 0.6, uPointer.x + 0.2));
    float quiet = mix(smoothstep(0.45, 1.1, radius), 1.0, moving);
    color = doorTone * (1.0 + facet * mix(0.016, 0.055, quiet));
    color = mix(color, seamTone, exp(-seam * 160.0) * mix(0.05, 0.5, quiet));
    color = mix(color, seamTone, exp(-seam * 16.0) * mix(0.012, 0.13, quiet));
    color = mix(color, lampTone, exp(-own * 22.0) * moving * 0.8);
    float sheen = exp(-dot(q - uPointer * uHalf, q - uPointer * uHalf) * 1.4);
    color += sheen * mix(0.0, 0.035, uTheme) * lampTone;
    color = mix(color, seamTone, smoothstep(-0.035, 0.0, rim) * 0.35);

    /* The light that runs around the door as the form fills in */
    float track = abs(rim + uInset) / uHair;
    float turn = fract(atan(q.x, q.y) / TAU);
    float lit = 1.0 - smoothstep(uProgress - 0.012, uProgress, turn);
    lit *= mix(smoothstep(0.0, 0.012, turn), 1.0, smoothstep(0.985, 1.0, uProgress));
    float comet = pow(fract(turn - uTime * 0.75), 5.0) * uBusy;
    float on = max(max(lit, comet), uAlarm) * (j == 0 ? 1.0 : 0.0);
    color = mix(color, seamTone, (1.0 - smoothstep(0.5, 1.5, track)) * 0.16);
    color = mix(color, signal, (1.0 - smoothstep(1.0, 2.0, track)) * on);
    color = mix(color, signal, exp(-track * 0.11) * 0.28 * on);

    /* Each keystroke sends a ring outwards */
    for (int i = 0; i < ${PULSES}; i++) {
      float age = i == 0 ? uPulse.x : i == 1 ? uPulse.y : i == 2 ? uPulse.z : uPulse.w;
      float ring = (radius - age * 1.9) * 9.0;
      color = mix(color, signal, exp(-ring * ring) * exp(-age * 3.2) * 0.16 * step(age, 1.5));
    }
  }

  float far = o.z + t;
  if (far > uExit + 0.002) return vec4(0.0);

  if (!door) {
    vec3 at = vec3(o.xy + d * t, far);
    vec3 lamp = vec3(o.xy + uPointer * vec2(0.9, 0.6), o.z + 0.5);
    vec3 toLamp = lamp - at;
    float reach = length(toLamp);
    toLamp /= reach;
    float diffuse = max(dot(n, toLamp), 0.0);
    vec3 eye = normalize(o - at);
    float shine = pow(max(dot(n, normalize(toLamp + eye)), 0.0), 26.0);
    vec3 tone = kind > 0.5 ? frameTone : wallTone;

    /* Brushed along the length of the vault */
    float across = dot(at.xy, vec2(-side.y, side.x));
    if (kind < 0.5) tone *= 0.975 + 0.05 * hash(vec2(floor(across * 120.0), floor(at.z * 0.8)));

    float light = 0.50 + 1.05 * diffuse / (0.7 + reach * reach * 0.22);
    light = min(light, 1.12);
    float ribs = abs(fract(at.z / gap + 0.5) - 0.5) * gap;
    if (kind < 0.5) light *= mix(0.55, 1.0, smoothstep(0.02, 0.42, ribs));
    light *= mix(0.72, 1.0, smoothstep(0.0, 0.18, corner));
    if (kind > 0.5 && n.z < -0.5) light *= mix(1.35, 0.85, smoothstep(0.0, WALL, outline(at.xy)));
    color = tone * light + lampTone * shine * (kind > 0.5 ? 0.22 : 0.12);

    /* Lamps set into the corners. They streak past as you fly. */
    if (kind < 0.5) {
      float bar = 1.0 - smoothstep(0.36, 0.40, abs(fract(at.z / 0.8) - 0.5));
      float strip = corner * length(at.xy);
      color = mix(color, lampTone, (1.0 - smoothstep(0.012, 0.022, strip)) * bar);
      color += lampTone * exp(-strip * 13.0) * 0.16 * (0.4 + 0.6 * bar);
    }

    float front = nearest * L - at.z;
    for (int i = 0; i < ${PULSES}; i++) {
      float age = i == 0 ? uPulse.x : i == 1 ? uPulse.y : i == 2 ? uPulse.z : uPulse.w;
      float ring = (front - age * 3.4) * 5.0;
      color += lampTone * exp(-ring * ring) * exp(-age * 2.4) * 0.20 * step(age, 1.5);
    }
    color = mix(color, wrong, uAlarm * 0.35);
    color = mix(color, deepTone, 1.0 - exp(-max(t - 2.6, 0.0) * 0.16));
  } else {
    color = mix(color, deepTone, 1.0 - exp(-max(t - 2.6, 0.0) * 0.16));
  }
  return vec4(color, 1.0);
}

void main() {
  vec2 half_ = uRes * 0.5;
  vec4 sum = vec4(0.0);
  if (uSamples > 1.5) {
    for (int i = 0; i < 4; i++) {
      float f = float(i);
      vec2 jitter = vec2(mod(f, 2.0) * 0.5 - 0.25 + (f > 1.5 ? 0.12 : -0.12), (f > 1.5 ? 0.25 : -0.25) + (mod(f, 2.0) > 0.5 ? -0.12 : 0.12));
      sum += trace((gl_FragCoord.xy + jitter - half_) / half_.y);
    }
    sum *= 0.25;
  } else {
    sum = trace((gl_FragCoord.xy - half_) / half_.y);
  }
  float grain = (hash(gl_FragCoord.xy) - 0.5) * 0.014;
  gl_FragColor = vec4(sum.rgb + grain * sum.a, sum.a);
}
`;

const UNIFORMS = [
  "uRes",
  "uHalf",
  "uPointer",
  "uCam",
  "uCut",
  "uInset",
  "uHair",
  "uReach",
  "uOpen",
  "uExit",
  "uTheme",
  "uProgress",
  "uBusy",
  "uAlarm",
  "uTime",
  "uSamples",
  "uPulse",
] as const;
type Uniform = (typeof UNIFORMS)[number];

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (from: number, to: number, value: number) => {
  const x = clamp((value - from) / (to - from));
  return x * x * (3 - 2 * x);
};
const isAbortError = (err: unknown): boolean =>
  (err instanceof Error || (typeof err === "object" && err !== null)) &&
  (err as { name?: unknown }).name === "AbortError";

const inOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

interface Elements {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  panel: HTMLElement;
}

interface Flight {
  door: number;
  from: number;
  to: number;
  ms: number;
  started: number;
  crossed: boolean;
  onCross?: () => void;
  done: () => void;
}

export class VaultScene {
  private gl: WebGLRenderingContext | null = null;
  private at = {} as Record<Uniform, WebGLUniformLocation | null>;
  private frame = 0;
  private last = 0;
  private flight: Flight | null = null;
  private door = 0;
  private open = 1;
  private cam = 0;
  private exit = 0;
  private pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  private value = { theme: 0, progress: 0, busy: 0, alarm: 0 };
  private goal = { theme: 0, progress: 0, busy: 0, alarm: 0 };
  private pulses = Array<number>(PULSES).fill(9);
  private nextPulse = 0;
  private size = {
    w: 1,
    h: 1,
    halfX: 1,
    halfY: 1,
    cut: 0.2,
    inset: 0.05,
    hair: 0.004,
    reach: 2,
    gutter: 0,
    doorPx: 0,
    tall: false,
  };
  private quality = 1;
  private slow = 0;
  private readonly started = performance.now();
  private readonly resizer: ResizeObserver;
  private readonly stop = new AbortController();

  constructor(
    private readonly el: Elements,
    private readonly reduced: boolean,
  ) {
    this.value.theme = this.goal.theme = document.documentElement.classList.contains("dark") ? 1 : 0;
    this.connect();
    this.resizer = new ResizeObserver((changes) => {
      const resized = changes.some((change) => change.target === el.root);
      if (resized || this.isTall() !== this.size.tall) this.resize();
    });
    this.resizer.observe(el.root);
    this.resizer.observe(el.panel);
    this.resize();

    const { signal } = this.stop;
    el.canvas.addEventListener("webglcontextlost", () => this.goFlat(), { signal });
    window.addEventListener(
      "pointermove",
      (event) => {
        if (this.reduced || event.pointerType !== "mouse") return;
        this.pointer.tx = (event.clientX / window.innerWidth) * 2 - 1;
        this.pointer.ty = 1 - (event.clientY / window.innerHeight) * 2;
        this.wake();
      },
      { signal },
    );
  }

  get isFlat(): boolean {
    return !this.gl;
  }

  /** The door closes over whatever is on the page. */
  enter(): Promise<void> {
    this.exit = 0;
    return this.fly(0, 1, 0, 900);
  }

  /** On to the next chamber. `onCross` runs as the camera passes the doorway. */
  forward(onCross: () => void): Promise<void> {
    this.exit = Infinity;
    return this.fly(this.door, 0, 1, 1150, onCross).then(() => {
      this.door += 1;
      this.open = 0;
      this.rest();
    });
  }

  back(onCross: () => void): Promise<void> {
    this.exit = Infinity;
    this.door -= 1;
    return this.fly(this.door, 1, 0, 1000, onCross);
  }

  /** The nearest door opens onto the page underneath and the camera flies out into it. */
  leave(quick = false): Promise<void> {
    this.exit = this.door * CHAMBER;
    return this.fly(this.door, 0, 1, quick ? 750 : 1300);
  }

  /** New words on the same door. */
  async swap(change: () => void): Promise<void> {
    this.pulse();
    const { panel } = this.el;
    if (!panel.animate || this.reduced) {
      change();
      return;
    }
    let applied = false;
    const applyOnce = () => {
      if (applied) return;
      applied = true;
      change();
    };
    const fadeOut = panel.animate({ opacity: [1, 0] }, { duration: 110, fill: "forwards" });
    try {
      await fadeOut.finished;
    } catch (err) {
      if (!isAbortError(err)) {
        throw err;
      }
      applyOnce();
      panel.style.opacity = "1";
      return;
    }
    applyOnce();
    panel.getAnimations?.().forEach((animation) => animation.cancel());
    if (this.isFlat) {
      panel.style.opacity = "1";
      return;
    }
    const fadeIn = panel.animate({ opacity: [0, 1] }, { duration: 260, easing: "ease-out" });
    fadeIn.finished?.catch?.((err) => {
      if (!isAbortError(err)) {
        throw err;
      }
    });
  }

  setProgress(progress: number): void {
    this.goal.progress = progress;
    this.wake();
  }

  setBusy(busy: boolean): void {
    this.goal.busy = busy && !this.reduced ? 1 : 0;
    this.wake();
  }

  setDark(dark: boolean): void {
    this.goal.theme = dark ? 1 : 0;
    this.wake();
  }

  pulse(): void {
    if (this.reduced) return;
    this.pulses[this.nextPulse] = 0;
    this.nextPulse = (this.nextPulse + 1) % PULSES;
    this.wake();
  }

  refuse(): void {
    this.value.alarm = 1;
    this.wake();
    if (this.reduced || !this.el.panel.animate) return;
    this.el.panel.animate(
      { translate: ["0px", "-9px", "8px", "-6px", "4px", "0px"] },
      { duration: 420, easing: "ease-out" },
    );
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.stop.abort();
    this.resizer.disconnect();
    this.flight = null;
    const { gl, el } = this;
    this.gl = null;
    // Hand the graphics memory back, unless React is mounting the same canvas again (Strict Mode)
    window.setTimeout(() => {
      if (!el.canvas.isConnected) gl?.getExtension("WEBGL_lose_context")?.loseContext();
    });
  }

  private connect(): void {
    const gl = this.el.canvas.getContext("webgl", {
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
    });
    const program = gl?.createProgram();
    if (!gl || !program) return this.goFlat();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) return this.goFlat();
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return this.goFlat();
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(gl.getAttribLocation(program, "p"));
    gl.vertexAttribPointer(gl.getAttribLocation(program, "p"), 2, gl.FLOAT, false, 0, 0);
    for (const name of UNIFORMS) this.at[name] = gl.getUniformLocation(program, name);
    this.gl = gl;
  }

  private goFlat(): void {
    this.gl = null;
    this.el.root.dataset.flat = "true";
    this.el.panel.style.transform = "";
    this.el.panel.style.opacity = "";
    this.el.panel.getAnimations?.().forEach((anim) => anim.cancel());
  }

  /** Whether the form is too long to sit inside the door's outline, as on a short phone. */
  private isTall(): boolean {
    const { root, panel } = this.el;
    return panel.offsetHeight > Math.min(root.clientHeight - (root.clientWidth < 700 ? 30 : 60), 780);
  }

  private resize(): void {
    const { root, canvas } = this.el;
    const w = root.clientWidth || 1;
    const h = root.clientHeight || 1;
    const phone = w < 700;
    const doorW = Math.min(w - (phone ? 14 : 64), 740);
    // A long form scrolls, so its door runs past the top and bottom of the screen
    const tall = this.isTall();
    const doorH = tall ? h + 260 : Math.min(h - (phone ? 14 : 48), 800);
    const unit = REST / FOCAL / (h / 2); // World units per pixel at the door
    const halfX = (doorW / 2) * unit;
    const halfY = (doorH / 2) * unit;
    const cut = Math.min(halfX, halfY) * (phone ? 0.2 : 0.42);
    this.size = {
      w,
      h,
      halfX,
      halfY,
      cut,
      inset: (phone ? 9 : 24) * unit,
      hair: unit,
      reach: Math.hypot(halfX, halfY) * 1.1,
      gutter: (w - doorW) / 2,
      doorPx: doorW / 2,
      tall,
    };
    root.style.setProperty("--door-w", `${doorW}px`);
    root.style.setProperty("--door-h", `${doorH}px`);
    const sharpest = Math.sqrt(MAX_PIXELS / (w * h));
    const ratio = Math.min(window.devicePixelRatio || 1, 2, sharpest) * this.quality;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    this.gl?.viewport(0, 0, canvas.width, canvas.height);
    this.draw();
  }

  private fly(door: number, from: number, to: number, ms: number, onCross?: () => void): Promise<void> {
    this.flight?.done();
    this.door = door;
    return new Promise((done) => {
      const time = this.reduced || this.isFlat ? 320 : ms;
      this.flight = { door, from, to, ms: time, started: performance.now(), crossed: false, onCross, done };
      if (this.reduced || this.isFlat) this.fade(0, this.flight);
      else this.pose(from);
      this.draw();
      this.wake();
    });
  }

  /** u = 0 is waiting in front of the shut door, u = 1 is the same place one chamber on. */
  private pose(u: number): void {
    const leaving = this.exit === this.door * CHAMBER;
    const plane = this.door * CHAMBER;
    this.open = inOut(clamp(u / 0.52));
    const travelled = inOut(clamp((u - 0.1) / 0.9));
    this.cam = plane - REST + travelled * (leaving ? REST + 0.02 : CHAMBER);
  }

  private rest(): void {
    this.cam = this.door * CHAMBER - REST;
  }

  private wake(): void {
    if (!this.frame) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    const step = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    let moving = false;

    const { flight } = this;
    if (flight) {
      const x = clamp((now - flight.started) / flight.ms);
      // The first door closes over the page straight away and slows as it settles
      const eased = this.exit === 0 && flight.to === 0 ? 1 - Math.pow(1 - x, 1.9) : x;
      const u = flight.from + (flight.to - flight.from) * eased;
      if (this.reduced || this.isFlat) this.fade(x, flight);
      else this.pose(u);
      const plane = flight.door * CHAMBER;
      const passed =
        this.reduced || this.isFlat ? x > 0.5 : flight.to > flight.from ? this.cam > plane : this.cam < plane;
      if (passed && !flight.crossed) {
        flight.crossed = true;
        flight.onCross?.();
      }
      if (x === 1) {
        this.flight = null;
        flight.done();
      }
      moving = true;
      this.watchSpeed(step);
    }

    for (const name of ["theme", "progress", "busy", "alarm"] as const) {
      const speed = name === "alarm" ? 3.2 : name === "theme" ? 6 : 9;
      const gap = this.goal[name] - this.value[name];
      this.value[name] += gap * (1 - Math.exp(-step * speed));
      if (Math.abs(gap) > 0.002) moving = true;
      else this.value[name] = this.goal[name];
    }
    const { pointer } = this;
    pointer.x += (pointer.tx - pointer.x) * (1 - Math.exp(-step * 5));
    pointer.y += (pointer.ty - pointer.y) * (1 - Math.exp(-step * 5));
    if (Math.abs(pointer.tx - pointer.x) + Math.abs(pointer.ty - pointer.y) > 0.002) moving = true;
    this.pulses = this.pulses.map((age) => (age < 1.5 ? age + step : 9));
    if (this.pulses.some((age) => age < 1.5) || this.goal.busy) moving = true;

    this.draw();
    if (moving || this.flight) this.wake();
  };

  /** Drops detail on a device that can't keep up, long before it looks like stutter. */
  private watchSpeed(step: number): void {
    this.slow = step > 0.026 ? this.slow + 1 : Math.max(0, this.slow - 1);
    if (this.slow > 7 && this.quality > 0.5) {
      this.slow = 0;
      this.quality = Math.max(0.5, this.quality - 0.25);
      this.resize();
    }
  }

  /** The calm version of every move: fade out, change, fade in. */
  private fade(x: number, flight: Flight): void {
    const leaving = this.exit === this.door * CHAMBER;
    const u = flight.from + (flight.to - flight.from) * x;
    this.open = 0;
    this.cam = flight.door * CHAMBER - REST;
    this.el.root.style.opacity = String(leaving ? 1 - u : 1);
    this.el.panel.style.opacity = String(leaving ? 1 : Math.abs(x * 2 - 1));
  }

  private draw(): void {
    const { size, pointer } = this;
    const camX = pointer.x * 0.045;
    const camY = pointer.y * 0.035;
    const nearest = Math.ceil(this.cam / CHAMBER - 1e-4);
    const distance = nearest * CHAMBER - this.cam;
    const open = nearest === this.door ? this.open : 0;

    if (!this.reduced && !this.isFlat) {
      // The form rides on the surface of the door
      const scale = REST / Math.max(distance, 0.05);
      const pixels = ((size.h / 2) * FOCAL) / Math.max(distance, 0.05);
      const { style } = this.el.panel;
      style.transform = `translate3d(${(-camX * pixels).toFixed(2)}px, ${(camY * pixels).toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      style.opacity = String(clamp(1 - open * 9) * (1 - smooth(REST * 1.25, CHAMBER * 0.9, distance)));
      this.placeFinds(camX, camY);
    }

    const { gl, at, value } = this;
    if (!gl) return;
    gl.uniform2f(at.uRes, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform2f(at.uHalf, size.halfX, size.halfY);
    gl.uniform2f(at.uPointer, pointer.x, pointer.y);
    gl.uniform3f(at.uCam, camX, camY, this.cam);
    gl.uniform1f(at.uCut, size.cut);
    gl.uniform1f(at.uInset, size.inset);
    gl.uniform1f(at.uHair, size.hair);
    gl.uniform1f(at.uReach, size.reach);
    gl.uniform1f(at.uOpen, open);
    gl.uniform1f(at.uExit, Number.isFinite(this.exit) ? this.exit : 1e5);
    gl.uniform1f(at.uTheme, value.theme);
    gl.uniform1f(at.uProgress, value.progress);
    gl.uniform1f(at.uBusy, value.busy);
    gl.uniform1f(at.uAlarm, value.alarm);
    gl.uniform1f(at.uTime, ((performance.now() - this.started) / 1000) % 1000);
    gl.uniform1f(
      at.uSamples,
      !this.flight && (window.devicePixelRatio || 1) < 1.5 && this.quality === 1 ? 4 : 1,
    );
    const [a = 9, b = 9, c = 9, d = 9] = this.pulses;
    gl.uniform4f(at.uPulse, a, b, c, d);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Saved links float in each chamber and pass the camera on the way through. */
  private placeFinds(camX: number, camY: number): void {
    const { size } = this;
    this.el.root.querySelectorAll<HTMLElement>("[data-find]").forEach((find) => {
      const door = Number(find.dataset.door);
      const depth = Number(find.dataset.depth);
      const distance = door * CHAMBER - depth - this.cam;
      const shown =
        size.gutter > 200 &&
        distance > 0.25 &&
        distance < CHAMBER &&
        door * CHAMBER - depth < this.exit + 0.01;
      find.style.visibility = shown ? "visible" : "hidden";
      if (!shown) return;
      const home = REST - depth; // Its distance once the camera is waiting
      const reach = size.doorPx + size.gutter * 0.5;
      const pixels = ((size.h / 2) * FOCAL) / distance;
      const x = (Number(find.dataset.side) * reach * home) / distance - camX * pixels;
      const y = (Number(find.dataset.rise) * size.h * 0.5 * home) / distance + camY * pixels;
      find.style.transform = `translate(-50%, -50%) translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${(home / distance).toFixed(3)})`;
      // Gone before it could cover the view
      find.style.opacity = String((1 - smooth(2.2, CHAMBER * 0.95, distance)) * smooth(0.25, 0.6, distance));
    });
  }
}
