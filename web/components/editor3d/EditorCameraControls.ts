import * as pc from "playcanvas";
import { EditorCameraInput, type CameraFrame } from "../../lib/editorCamera/input.ts";

type Button = 0 | 1 | 2;
const BUTTON_MASK = [1, 4, 2] as const;

function isEditable(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("input, textarea, select, [contenteditable]");
}

/** Pasang input editor ke controller kamera PlayCanvas. */
export class EditorCameraControls extends pc.Script {
  static scriptName = "editorCameraControls";

  rotateSpeed = 0.2;

  private readonly input = new EditorCameraInput();
  private readonly pose = new pc.Pose();
  private readonly targetPose = new pc.Pose();
  private readonly orbit = new pc.OrbitController();
  private readonly fly = new pc.FlyController();
  private readonly focus = new pc.FocusController();
  private readonly deltas = new pc.InputFrame({ move: [0, 0, 0], rotate: [0, 0, 0] });
  private readonly zoomLimits = new pc.Vec2(0.4, 180);
  private readonly point = new pc.Vec3();
  private readonly panEnd = new pc.Vec3();
  private gesture: { pointer: number; button: Button } | null = null;
  private wasFlying = false;
  private framed = false;
  private focusing = false;
  private orbitDistance = 1;
  private top = false;

  private get canvas(): HTMLCanvasElement {
    return this.app.graphicsDevice.canvas as HTMLCanvasElement;
  }

  get flying(): boolean { return this.input.flying; }
  get focusPoint(): pc.Vec3 { return this.pose.getFocus(this.point); }
  get topView(): boolean { return this.top; }
  set topView(value: boolean) {
    if (value === this.top) return;
    this.cancelGesture();
    this.top = value;
    this.input.setTopView(value);
  }

  get pitchRange(): pc.Vec2 { return this.fly.pitchRange; }
  set pitchRange(range: pc.Vec2) {
    this.fly.pitchRange = range;
    this.orbit.pitchRange = range;
  }

  get zoomRange(): pc.Vec2 { return this.zoomLimits; }
  set zoomRange(range: pc.Vec2) {
    this.zoomLimits.copy(range);
    this.orbit.zoomRange = this.zoomLimits;
  }

  initialize(): void {
    this.pose.set(this.entity.getPosition(), this.entity.getEulerAngles(), this.orbitDistance);
    this.orbit.zoomRange = this.zoomLimits;
    this.orbit.rotateDamping = 0;
    this.orbit.moveDamping = 0;
    this.fly.rotateDamping = 0;
    this.fly.moveDamping = 0;
    this.orbit.attach(this.pose, false);

    const listeners = new AbortController();
    const { signal } = listeners;
    const capture = { capture: true, signal };
    this.canvas.addEventListener("pointerdown", this.onPointerDown, capture);
    this.canvas.addEventListener("pointermove", this.onPointerMove, capture);
    this.canvas.addEventListener("pointerup", this.onPointerUp, capture);
    this.canvas.addEventListener("pointercancel", this.onPointerCancel, { signal });
    this.canvas.addEventListener("lostpointercapture", this.onPointerCancel, { signal });
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false, signal });
    this.canvas.addEventListener("contextmenu", (event) => event.preventDefault(), { signal });
    window.addEventListener("mouseup", this.onMouseUp, capture);
    window.addEventListener("keydown", this.onKeyDown, capture);
    window.addEventListener("keyup", this.onKeyUp, capture);
    window.addEventListener("blur", this.cancelGesture, { signal });
    window.addEventListener("focusin", (event) => {
      if (isEditable(event.target)) this.cancelGesture();
    }, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.cancelGesture();
    }, { signal });
    this.on("destroy", () => {
      listeners.abort();
      this.cancelGesture();
      this.fly.destroy();
      this.orbit.destroy();
      this.focus.destroy();
    });
  }

  reset(focus: pc.Vec3, position: pc.Vec3): void {
    this.cancelGesture();
    this.targetPose.look(position, focus);
    this.focus.attach(this.pose, false);
    this.focus.attach(this.targetPose, this.framed);
    this.focusing = this.framed;
    if (!this.framed) {
      this.applyPose(this.focus.update(this.deltas, 0));
      this.orbit.attach(this.pose, false);
      this.framed = true;
    }
  }

  update(dt: number): void {
    const frame = this.input.frame(dt);
    if (frame.speedChanged) this.fire("speed", frame.speed);

    if (this.flying) {
      this.updateFly(frame, dt);
      return;
    }

    if (this.focusing) {
      if (frame.mode === "idle" && frame.zoom === 0) {
        this.applyPose(this.focus.update(this.deltas, dt));
        if (!this.focus.complete()) return;
      }
      this.focusing = false;
      this.orbit.attach(this.pose, false);
    }
    this.updateOrbit(frame, dt);
  }

  private updateFly(frame: CameraFrame, dt: number): void {
    const [x, y, z] = frame.move;
    // FlyController menerima sumbu lokal. Proyeksikan kenaikan dunia ke basis kamera.
    this.deltas.deltas.move.append([
      x + y * this.entity.right.y,
      y * this.entity.up.y,
      z + y * this.entity.forward.y,
    ]);
    this.addRotation(frame);
    this.applyPose(this.fly.update(this.deltas, dt));
  }

  private updateOrbit(frame: CameraFrame, dt: number): void {
    const [dx, dy] = frame.pan;
    let x = 0;
    let y = 0;
    const camera = this.entity.camera!;
    const { width, height } = this.app.graphicsDevice.clientRect;
    if ((dx || dy) && width > 0 && height > 0) {
      // Ambil selisih dua titik di kedalaman fokus, lalu bawa kembali ke sumbu kamera.
      const cx = width / 2;
      const cy = height / 2;
      camera.screenToWorld(cx, cy, this.pose.distance, this.point);
      camera.screenToWorld(cx - dx, cy - dy, this.pose.distance, this.panEnd).sub(this.point);
      x = this.panEnd.dot(this.entity.right);
      y = this.panEnd.dot(this.entity.up);
    }
    const zoom = Math.exp(-pc.math.clamp(frame.zoom, -2000, 2000) * 0.002) - 1;
    this.deltas.deltas.move.append([x, y, zoom]);
    this.addRotation(frame);
    this.applyPose(this.orbit.update(this.deltas, dt));
  }

  private addRotation(frame: CameraFrame): void {
    const [x, y] = frame.rotate;
    this.deltas.deltas.rotate.append([x * this.rotateSpeed, y * this.rotateSpeed, 0]);
  }

  private applyPose(pose: pc.Pose): void {
    this.pose.copy(pose);
    this.entity.setPosition(pose.position);
    this.entity.setEulerAngles(pose.angles);
  }

  private syncFlying(): void {
    const flying = this.flying;
    if (flying === this.wasFlying) return;
    this.wasFlying = flying;
    if (flying) {
      this.focusing = false;
      this.orbitDistance = this.pose.distance;
      this.fly.attach(this.pose, false);
    } else {
      // Pertahankan jarak orbit, dengan titik fokus baru di depan kamera.
      this.pose.distance = this.orbitDistance;
      this.orbit.attach(this.pose, false);
    }
    this.fire("flying", flying);
  }

  private onPointerDown = (event: PointerEvent): void => {
    const { pointerId, button, altKey } = event;
    if (this.gesture || event.pointerType !== "mouse") return;
    if (button !== 1 && button !== 2 && !(button === 0 && altKey)) return;
    this.gesture = { pointer: pointerId, button };
    this.input.pointerDown(button, altKey);
    this.canvas.setPointerCapture(pointerId);
    event.preventDefault();
    // Gestur kamera tidak diteruskan ke picking atau gizmo.
    event.stopImmediatePropagation();
    this.syncFlying();
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.gesture?.pointer !== event.pointerId) return;
    event.stopImmediatePropagation();
    if ((event.buttons & BUTTON_MASK[this.gesture.button]) === 0) {
      this.endGesture();
      return;
    }
    this.input.pointerMove(event.movementX, event.movementY);
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (this.gesture?.pointer !== event.pointerId) return;
    event.stopImmediatePropagation();
    this.endGesture();
  };

  private onMouseUp = (event: MouseEvent): void => {
    // Pointerup baru dipancarkan saat tombol mouse terakhir dilepas.
    if (event.button === this.gesture?.button) this.endGesture();
  };

  private onPointerCancel = (event: PointerEvent): void => {
    if (this.gesture?.pointer === event.pointerId) this.cancelGesture();
  };

  private releaseCapture(): Button | undefined {
    const gesture = this.gesture;
    this.gesture = null;
    if (!gesture) return;
    if (this.canvas.hasPointerCapture(gesture.pointer)) this.canvas.releasePointerCapture(gesture.pointer);
    return gesture.button;
  }

  private endGesture(): void {
    const button = this.releaseCapture();
    if (button !== undefined) this.input.pointerUp(button);
    this.syncFlying();
  }

  private cancelGesture = (): void => {
    this.releaseCapture();
    this.input.blur();
    this.syncFlying();
  };

  private onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.input.wheel(event.deltaY);
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (isEditable(event.target)) return;
    // Klik kanan di mode atas dan dolly juga memegang kendali atas pintasan.
    if (this.gesture?.button === 2 && !this.flying) event.stopImmediatePropagation();
    if (!event.ctrlKey && !event.metaKey && !event.altKey) this.input.key(event.code, true);
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    if (!isEditable(event.target)) this.input.key(event.code, false);
  };
}
