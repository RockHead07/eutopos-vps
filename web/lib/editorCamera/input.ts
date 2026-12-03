export type CameraMode = "idle" | "fly" | "look" | "orbit" | "pan" | "dolly";
type MouseButton = 0 | 1 | 2;
type Delta = [number, number];

export type CameraFrame = {
  mode: CameraMode;
  move: [number, number, number];
  rotate: Delta;
  pan: Delta;
  zoom: number;
  speed: number;
  speedChanged: boolean;
};

const MIN_SPEED = 0.5;
const MAX_SPEED = 20;
const SPEED_STEP = 1.2;
const MOVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ShiftLeft", "ShiftRight"]);
const clampSpeed = (value: number) => Math.max(MIN_SPEED, Math.min(MAX_SPEED, value));

/** Terjemahkan input menjadi delta satu frame, tanpa bergantung DOM atau PlayCanvas. */
export class EditorCameraInput {
  private button: MouseButton | null = null;
  private alt = false;
  private top = false;
  private keys = new Set<string>();
  private mouse: Delta = [0, 0];
  private zoom = 0;
  private currentSpeed: number;
  private speedChanged = false;

  constructor(options?: { speed?: number }) {
    this.currentSpeed = clampSpeed(options?.speed ?? 3);
  }

  get flying(): boolean {
    return this.button === 2 && !this.alt && !this.top;
  }

  get suppressShortcuts(): boolean {
    return this.flying;
  }

  get speed(): number {
    return this.currentSpeed;
  }

  private get mode(): CameraMode {
    if (this.button === 1 || (this.button === 2 && this.top)) return "pan";
    if (this.button === 2) return this.alt ? "dolly" : "look";
    if (this.button === 0 && this.alt && !this.top) return "orbit";
    return "idle";
  }

  pointerDown(button: MouseButton, alt: boolean): void {
    if (button === 0 && !alt) return;
    this.button = button;
    this.alt = alt;
    this.mouse = [0, 0];
  }

  pointerUp(button: MouseButton): void {
    if (button !== this.button) return;
    this.button = null;
    this.mouse = [0, 0];
    if (button === 2) this.keys.clear();
  }

  pointerMove(dx: number, dy: number): void {
    if (this.mode === "idle") return;
    this.mouse[0] += dx;
    this.mouse[1] += dy;
  }

  wheel(deltaY: number): void {
    if (!this.flying) {
      this.zoom -= deltaY;
      return;
    }
    const speed = clampSpeed(this.currentSpeed * SPEED_STEP ** -Math.sign(deltaY));
    this.speedChanged ||= this.currentSpeed !== speed;
    this.currentSpeed = speed;
  }

  key(code: string, down: boolean): void {
    if (!MOVE_KEYS.has(code)) return;
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  blur(): void {
    this.button = null;
    this.alt = false;
    this.keys.clear();
    this.mouse = [0, 0];
    this.zoom = 0;
    this.speedChanged = false;
  }

  setTopView(top: boolean): void {
    if (top !== this.top) this.blur();
    this.top = top;
  }

  frame(dtSeconds: number): CameraFrame {
    const mode = this.mode;
    const move: CameraFrame["move"] = [0, 0, 0];
    if (this.flying && dtSeconds > 0) {
      const axis = (positive: string, negative: string) =>
        Number(this.keys.has(positive)) - Number(this.keys.has(negative));
      const x = axis("KeyD", "KeyA");
      const y = axis("KeyE", "KeyQ");
      const z = axis("KeyW", "KeyS");
      const length = Math.hypot(x, y, z);
      if (length > 0) {
        const boost = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 3 : 1;
        const distance = this.currentSpeed * boost * dtSeconds / length;
        move[0] = x * distance;
        move[1] = y * distance;
        move[2] = z * distance;
      }
    }

    const result: CameraFrame = {
      mode: mode === "look" && move.some((value) => value !== 0) ? "fly" : mode,
      move,
      rotate: mode === "look" || mode === "orbit" ? this.mouse : [0, 0],
      pan: mode === "pan" ? this.mouse : [0, 0],
      zoom: this.zoom - (mode === "dolly" ? this.mouse[1] : 0),
      speed: this.currentSpeed,
      speedChanged: this.speedChanged,
    };
    this.mouse = [0, 0];
    this.zoom = 0;
    this.speedChanged = false;
    return result;
  }
}
