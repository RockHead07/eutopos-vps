"use client";

// Navigasi AR untuk uji fungsional (kerangka): daftar tujuan dari MapSet atau /navgraph, lalu sesi WebXR.
// Halaman dan API berada di origin yang sama, jadi sesi Cloudflare Access browser ikut terbawa (tanpa token di sini).
// Tidak masuk menu dashboard; dibuka lewat tautan langsung /nav/. ?preview=1 menambah pratinjau 3D tanpa AR (desktop)
// untuk memeriksa pin, chevron, dan minimap dengan peta dan rute asli; previewFrom=<nama POI> memilih titik kamera.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { UnsupportedDeviceScreen } from "@/components/nav/UnsupportedDeviceScreen";
import { useT } from "@/lib/i18n";
import type { NavSession, NavState } from "@/lib/navar/session";
import { loadNavModel, type NavModel, type NavTarget } from "@/lib/navcore/navModel";
import { type ArSupport, checkWebXrArSupport } from "@/lib/navcore/support";
import { NavLogPanel } from "./log-panel";

export default function NavPage() {
  const t = useT();
  const [arSupport, setArSupport] = useState<ArSupport>("checking");
  const [retrying, setRetrying] = useState(false);
  const [retryAttempted, setRetryAttempted] = useState(false);
  const [loaded, setLoaded] = useState<NavModel | null>(null);
  const [loadError, setLoadError] = useState<"arNav.mapLoading" | "arNav.loadError" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [floorId, setFloorId] = useState<string | null>(null);
  const floorRef = useRef<string | null>(null);
  const hasFloor = floorId !== null;
  const [target, setTarget] = useState<NavTarget | null>(null);
  const [nav, setNav] = useState<NavState | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const [previewEnabled, setPreviewEnabled] = useState(false);
  const [previewFromName, setPreviewFromName] = useState<string | null>(null);
  // Panel log ala terminal: ?log=1 membukanya sejak awal, selain itu lewat tombol Log.
  const [showLog, setShowLog] = useState(false);
  // Panel debug seperti DebugPanel.cs native: ketuk judul HUD 5 kali.
  const taps = useRef({ count: 0, lastMs: 0 });
  const [debugOpen, setDebugOpen] = useState(false);
  const [debug, setDebug] = useState({ occlusion: true, depthView: false, occluderView: false });
  const [truthPoint, setTruthPoint] = useState("");
  const [debugMessage, setDebugMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    const query = new URLSearchParams(window.location.search);
    const preview = query.get("preview") === "1";
    setPreviewEnabled(preview);
    setPreviewFromName(query.get("previewFrom"));
    setShowLog(query.get("log") === "1");
    setDebug((current) => ({ ...current, occluderView: query.get("occluder") === "debug" }));

    if (preview) {
      setArSupport("supported");
    } else {
      const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
      void checkWebXrArSupport(xr).then((result) => {
        if (!cancelled) setArSupport(result);
      });
    }
    return () => {
      cancelled = true;
    };
  }, []);
  const sessionRef = useRef<NavSession | null>(null);

  useEffect(() => {
    if (arSupport !== "supported") return;
    let cancelled = false;
    const query = new URLSearchParams(window.location.search);
    void loadNavModel(fetch, query.get("mapset") === "off")
      .then(model => {
        if (cancelled) return;
        const initial = model.floors.length === 1 ? model.floors[0].floorId : null;
        floorRef.current = initial;
        setFloorId(initial);
        setLoaded(model);
      })
      .catch((error: Error) => {
        if (!cancelled) setLoadError(error.message === "http_503" ? "arNav.mapLoading" : "arNav.loadError");
      });
    return () => {
      cancelled = true;
    };
  }, [arSupport, attempt]);

  // Ganti lantai tanpa menghancurkan sesi WebXR. Impor dinamis membaca pilihan terakhir.
  function chooseFloor(id: string) {
    floorRef.current = id;
    setFloorId(id);
    setTruthPoint("");
    setDebugMessage("");
    sessionRef.current?.setFloor(id);
  }

  // Satu sesi PlayCanvas per tujuan. Modul AR dimuat dinamis supaya build statis tidak menyentuh WebGL atau WebXR.
  useEffect(() => {
    if (!target || !loaded || !hasFloor) return;
    const canvas = canvasRef.current, overlay = overlayRef.current;
    if (!canvas || !overlay) return;
    let cancelled = false;
    void import("@/lib/navar/session").then(({ createNavSession }) => {
      if (cancelled || floorRef.current === null) return;
      sessionRef.current = createNavSession({
        canvas, overlay, model: loaded, floorId: floorRef.current, target, onState: setNav, minimap: minimapRef.current,
      });
    });
    return () => {
      cancelled = true;
      sessionRef.current?.destroy();
      sessionRef.current = null;
      setNav(null);
    };
  }, [target, loaded, hasFloor]);

  // Sinkronkan lantai bila sesi memindahkannya otomatis di ujung tangga.
  useEffect(() => {
    if (nav?.floorId && nav.floorId !== floorRef.current) {
      floorRef.current = nav.floorId;
      setFloorId(nav.floorId);
      setTruthPoint("");
      setDebugMessage("");
    }
  }, [nav?.floorId]);

  const inAr = nav?.phase === "starting" || nav?.phase === "active";
  const floors = loaded?.floors ?? [];
  const multiple = floors.length > 1;
  const activeFloorId = nav?.floorId ?? floorId;
  const active = floors.find(f => f.floorId === activeFloorId);
  const destination = floors.find(f => f.floorId === target?.floorId);
  const suggested = floors.find(f => f.floorId === nav?.suggestedFloorId);
  const truth = active?.targets.find(t => t.key === truthPoint)
    ?? (target && target.floorId === activeFloorId ? target : active?.targets[0]);
  const transfer = nav?.transfer;
  const other = floors.find(f => f.floorId === transfer?.toFloorId);
  const onStairs = transfer?.stage === "arrows";
  const previewFrom = active?.targets.find(item => item.name === previewFromName && item.key !== target?.key)
    ?? active?.targets.find(item => item.key !== target?.key);
  const phaseText = !target ? t("arNav.chooseTarget")
    : !nav || nav.phase === "checking" ? t("arNav.checking")
    : nav.phase === "unsupported" ? t("arNav.unsupported")
    : nav.note;
  const logVersion = nav?.logEntries ?? 0;
  const logEntries = logVersion > 0 ? sessionRef.current?.readLog() ?? [] : [];
  const tapTitle = () => {
    const now = performance.now();
    const tap = taps.current;
    tap.count = now - tap.lastMs > 1500 ? 1 : tap.count + 1;
    tap.lastMs = now;
    if (tap.count >= 5) {
      tap.count = 0;
      setDebugOpen((open) => !open);
    }
  };
  const toggleDebug = (key: keyof typeof debug) => {
    const next = { ...debug, [key]: !debug[key] };
    setDebug(next);
    const session = sessionRef.current;
    if (key === "occlusion") session?.setDepthOcclusion(next.occlusion);
    if (key === "depthView") session?.setDepthView(next.depthView);
    if (key === "occluderView") session?.setOccluderView(next.occluderView);
  };
  const logToggle = (
    <Button size="sm" variant="secondary" aria-pressed={showLog} onClick={() => setShowLog((open) => !open)}>
      {showLog ? t("arNav.hideLog") : t("arNav.showLog")}
    </Button>
  );

  const recheckSupport = async () => {
    if (retrying) return;
    setRetrying(true);
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    const result = await checkWebXrArSupport(xr);
    setRetrying(false);
    if (result === "supported") {
      setArSupport("supported");
    } else {
      setRetryAttempted(true);
    }
  };

  if (arSupport === "checking") {
    return (
      <div role="main" className="dark flex min-h-dvh w-full items-center justify-center bg-background p-6 text-foreground">
        <p className="text-sm text-muted-foreground" role="status">{t("arNav.checking")}</p>
      </div>
    );
  }

  if (arSupport === "unsupported") {
    return (
      <div role="main" className="dark min-h-dvh w-full bg-background text-foreground">
        <UnsupportedDeviceScreen
          checking={retrying}
          retryAttempted={retryAttempted}
          onRetry={() => void recheckSupport()}
        />
      </div>
    );
  }

  return (
    <div role="main" className="dark min-h-dvh w-full bg-background text-foreground">
      {/* Kanvas baru per tujuan: PlayCanvas yang dihancurkan tidak memakai ulang konteks WebGL lamanya. */}
      <canvas key={target?.key ?? "none"} ref={canvasRef} aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full" />
      <div ref={overlayRef} className={inAr ? "fixed inset-0 z-50 p-3 pointer-events-none" : "hidden"}>
        {/* Minimap selalu ada di DOM supaya sesi bisa menggambar padanya sejak dibuat. */}
        <canvas ref={minimapRef} aria-hidden="true"
          className="pointer-events-none absolute bottom-3 right-3 h-32 w-32 rounded-md [image-rendering:pixelated]" />
        {inAr && target && (
          <div className="pointer-events-auto max-w-sm rounded-lg bg-black/75 p-3 text-sm text-white">
            {onStairs && active && other ? (
              <div className="flex flex-wrap gap-2">
                <Button className="h-auto min-h-11 whitespace-normal" onClick={() => chooseFloor(other.floorId)}>
                  {t("arNav.imOnFloor", { floor: other.label })}
                </Button>
                <Button className="h-auto min-h-11 whitespace-normal" variant="secondary" onClick={() => sessionRef.current?.stayOnFloor()}>
                  {t("arNav.stillOnFloor", { floor: active.label })}
                </Button>
                {floors.filter(f => f !== active && f !== other).map(f => (
                  <Button key={f.floorId} className="h-auto min-h-11 max-w-full whitespace-normal" variant="secondary"
                    onClick={() => chooseFloor(f.floorId)}>
                    {t("arNav.imOnFloor", { floor: f.label })}
                  </Button>
                ))}
              </div>
            ) : <>
              <button type="button" onClick={tapTitle} className="text-left text-base font-semibold">
                {t("arNav.to", { name: target.label })}
              </button>
              {multiple && active && destination && (
                <div className="mt-2 space-y-2">
                  <p>{t("arNav.youAreOn", { floor: active.label })}</p>
                  {nav?.waitingForFloor && <p role="status">{t("arNav.goToFloor", { floor: destination.label })}</p>}
                  {transfer && other && transfer.stage === "ask" && <>
                    <p role="status" className="font-semibold">{t("arNav.stairsAsk")}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button className="h-auto min-h-11 whitespace-normal" onClick={() => sessionRef.current?.rideWithArrows()}>
                        {t("arNav.withArrows")}
                      </Button>
                      <Button className="h-auto min-h-11 whitespace-normal" variant="secondary" onClick={() => sessionRef.current?.rideWithoutArrows()}>
                        {t("arNav.withoutArrows")}
                      </Button>
                    </div>
                  </>}
                  {transfer && other && transfer.stage === "lost" && <>
                    <p role="status" className="font-semibold">{t("arNav.stairsLost", { floor: other.label })}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button className="h-auto min-h-11 whitespace-normal" onClick={() => chooseFloor(other.floorId)}>
                        {t("arNav.imOnFloor", { floor: other.label })}
                      </Button>
                      <Button className="h-auto min-h-11 whitespace-normal" variant="secondary" onClick={() => sessionRef.current?.stayOnFloor()}>
                        {t("arNav.stillOnFloor", { floor: active.label })}
                      </Button>
                    </div>
                  </>}
                  {transfer && other && transfer.stage === "text" && <>
                    <p role="status" className="font-semibold">{transfer.kind === "elevator"
                      ? t("arNav.takeLift", { name: transfer.name, floor: other.label })
                      : t(transfer.up ? "arNav.goUp" : "arNav.goDown", { floor: other.label })}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button className="h-auto min-h-11 whitespace-normal" onClick={() => chooseFloor(other.floorId)}>
                        {t("arNav.imOnFloor", { floor: other.label })}
                      </Button>
                      <Button className="h-auto min-h-11 whitespace-normal" variant="secondary" onClick={() => sessionRef.current?.stayOnFloor()}>
                        {t("arNav.stillOnFloor", { floor: active.label })}
                      </Button>
                    </div>
                  </>}
                  {!transfer && nav?.via && <p>{t("arNav.viaStairs", { name: nav.via.name })}</p>}
                  {suggested && <>
                    <p role="status">{t("arNav.otherFloor", { floor: suggested.label })}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button className="h-auto min-h-11 max-w-full whitespace-normal" onClick={() => chooseFloor(suggested.floorId)}>
                        {t("arNav.yesOnFloor", { floor: suggested.label })}
                      </Button>
                      <Button className="h-auto min-h-11 max-w-full whitespace-normal" variant="secondary" onClick={() => sessionRef.current?.keepFloor()}>
                        {t("arNav.noOnFloor", { floor: active.label })}
                      </Button>
                    </div>
                  </>}
                  <div className="flex flex-wrap gap-2">
                    {floors.filter(f => f !== active && f !== suggested && f !== other).map(f => (
                      <Button key={f.floorId} className="h-auto min-h-11 max-w-full whitespace-normal"
                        variant={nav?.waitingForFloor && f === destination ? "default" : "secondary"}
                        onClick={() => chooseFloor(f.floorId)}>
                        {t("arNav.imOnFloor", { floor: f.label })}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <div className="mt-1 text-lg tabular-nums" role="status">
                {nav?.arrived ? t("arNav.arrived")
                  : nav?.distanceM != null ? t("arNav.distance", { m: nav.distanceM.toFixed(nav.via ? 1 : 0) }) : ""}
              </div>
              <p className="mt-1 opacity-90">{nav?.note}</p>
              <p className="mt-1 text-xs opacity-70 tabular-nums">
                {nav?.inliers ? t("arNav.inliers", { n: nav.inliers }) : ""}
                {nav?.fps != null ? `  ${t("arNav.fps", { n: nav.fps.toFixed(0) })}` : ""}
              </p>
              <p className="text-xs opacity-70 tabular-nums">
                {t("arNav.occlusionStatus", { status: nav?.occlusion ?? "-", n: nav?.occluderTriangles ?? "-" })}
              </p>
              {debugOpen && (
                <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-white/20 pt-2">
                  <Button size="sm" variant="secondary" aria-pressed={debug.occlusion} onClick={() => toggleDebug("occlusion")}>
                    {t("arNav.debugOcclusion")}
                  </Button>
                  <Button size="sm" variant="secondary" aria-pressed={debug.depthView} onClick={() => toggleDebug("depthView")}>
                    {t("arNav.debugDepthView")}
                  </Button>
                  <Button size="sm" variant="secondary" aria-pressed={debug.occluderView} onClick={() => toggleDebug("occluderView")}>
                    {t("arNav.debugOccluderView")}
                  </Button>
                  {active && truth && (
                    <select aria-label={t("arNav.debugPoint")} value={truth.key}
                      onChange={(event) => setTruthPoint(event.target.value)} className="rounded bg-black/60 px-2 py-1 text-xs">
                      {active.targets.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
                    </select>
                  )}
                  <Button size="sm" variant="secondary" disabled={!truth}
                    onClick={() => truth && setDebugMessage(sessionRef.current?.markGroundTruth(truth) ?? "")}>
                    {t("arNav.debugGroundTruth")}
                  </Button>
                  {debugMessage && <p className="w-full text-xs opacity-90">{debugMessage}</p>}
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {previewEnabled && !nav?.waitingForFloor && !nav?.arrived && !transfer &&
                  <Button size="sm" onClick={() => sessionRef.current?.walk()}>{t("arNav.previewWalk")}</Button>}
                <Button size="sm" variant="secondary" onClick={() => sessionRef.current?.end()}>{t("arNav.end")}</Button>
                <Button size="sm" variant="secondary" onClick={() => sessionRef.current?.downloadLog()}>
                  {t("arNav.downloadLog")}
                </Button>
                {logToggle}
              </div>
            </>}
          </div>
        )}
        {/* Di atas kamera, menyisakan pojok kanan bawah untuk minimap; bisa digulir dengan jari. */}
        {inAr && showLog && (
          <NavLogPanel entries={logEntries} version={logVersion} title={t("arNav.logTitle")}
            className="pointer-events-auto absolute bottom-3 left-3 right-[9.5rem] max-h-[38vh]" />
        )}
      </div>

      <div className={inAr ? "hidden" : "mx-auto max-w-md p-4"}>
        <h1 className="text-xl font-semibold">{t("arNav.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("arNav.subtitle")}</p>

        {!loaded && !loadError && <p className="mt-4 text-sm">{t("arNav.loading")}</p>}
        {loadError && (
          <div className="mt-4 space-y-2">
            <p className="text-sm text-destructive" role="alert">{t(loadError)}</p>
            <Button variant="outline" onClick={() => { setLoadError(null); setAttempt(n => n + 1); }}>
              {t("arNav.retry")}
            </Button>
          </div>
        )}
        {multiple && (
          <fieldset className="mt-4">
            <legend className="text-sm font-medium">{t("arNav.whereAreYou")}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {floors.map(f => (
                <Button key={f.floorId} className="h-auto min-h-11 max-w-full whitespace-normal" aria-pressed={f === active}
                  variant={f === active ? "default" : "outline"} onClick={() => chooseFloor(f.floorId)}>
                  {f.label}
                </Button>
              ))}
            </div>
          </fieldset>
        )}
        {loaded && !floors.length && <p className="mt-4 text-sm">{t("arNav.noTargets")}</p>}
        {floors.map(f => (
          <div key={f.floorId} className="mt-4">
            {multiple && <h2 className="mb-2 text-sm font-semibold">{f.label}</h2>}
            {f.targets.length === 0 ? <p className="text-sm">{t("arNav.noTargets")}</p> : (
              <ul className="divide-y rounded-md border">
                {f.targets.map(item => (
                  <li key={item.key}>
                    <button type="button" onClick={() => setTarget(item)} aria-pressed={target?.key === item.key}
                      className={`w-full px-3 py-3 text-left ${target?.key === item.key ? "bg-accent font-semibold" : ""}`}>
                      {item.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}

        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={nav?.phase !== "ready"} onClick={() => sessionRef.current?.start()}>{t("arNav.start")}</Button>
          {previewEnabled && previewFrom && nav && !nav.waitingForFloor && (
            <Button variant="outline" onClick={() => sessionRef.current?.preview(previewFrom)}>{t("arNav.preview")}</Button>
          )}
          {nav && nav.logEntries > 0 && (
            <Button variant="outline" onClick={() => sessionRef.current?.downloadLog()}>{t("arNav.downloadLog")}</Button>
          )}
          {nav && nav.logEntries > 0 && logToggle}
        </div>
        <p className="mt-3 text-sm" role="status">{phaseText}</p>
        {!inAr && showLog && logVersion > 0 && (
          <NavLogPanel entries={logEntries} version={logVersion} title={t("arNav.logTitle")} className="mt-3 max-h-[60vh]" />
        )}
      </div>
    </div>
  );
}
