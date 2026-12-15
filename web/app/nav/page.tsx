"use client";

// Navigasi AR untuk uji fungsional (kerangka): daftar tujuan polos dari /navgraph area aktif, lalu sesi WebXR.
// Halaman dan API berada di origin yang sama, jadi sesi Cloudflare Access browser ikut terbawa (tanpa token di sini).
// Tidak masuk menu dashboard; dibuka lewat tautan langsung /nav/. ?preview=1 menambah pratinjau 3D tanpa AR (desktop)
// untuk memeriksa pin, chevron, dan minimap dengan peta dan rute asli; previewFrom=<nama POI> memilih titik kamera.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { UnsupportedDeviceScreen } from "@/components/nav/UnsupportedDeviceScreen";
import { useT } from "@/lib/i18n";
import type { NavGraph, NavSession, NavState, NavTarget } from "@/lib/navar/session";
import { type ArSupport, checkWebXrArSupport } from "@/lib/navcore/support";
import { NavLogPanel } from "./log-panel";

type Loaded = { graph: NavGraph; targets: NavTarget[] } | "error" | null;

function targetsOf(graph: NavGraph): NavTarget[] {
  const raw = (graph.walkable as { targets?: unknown } | undefined)?.targets;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is NavTarget => typeof t?.name === "string" && t.name.length > 0 &&
      Number.isFinite(t?.x) && Number.isFinite(t?.y))
    .map((t) => ({ id: t.id, name: t.name, x: t.x, y: t.y }))
    .sort((a, b) => a.name.localeCompare(b.name, "id"));
}

export default function NavPage() {
  const t = useT();
  const [arSupport, setArSupport] = useState<ArSupport>("checking");
  const [retrying, setRetrying] = useState(false);
  const [retryAttempted, setRetryAttempted] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>(null);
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
    fetch("/navgraph")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((graph: NavGraph) => {
        if (!cancelled) setLoaded({ graph, targets: targetsOf(graph) });
      })
      .catch(() => {
        if (!cancelled) setLoaded("error");
      });
    return () => {
      cancelled = true;
    };
  }, [arSupport]);

  // Satu sesi PlayCanvas per tujuan. Modul AR dimuat dinamis supaya build statis tidak menyentuh WebGL atau WebXR.
  useEffect(() => {
    if (!target || !loaded || loaded === "error") return;
    const canvas = canvasRef.current, overlay = overlayRef.current;
    if (!canvas || !overlay) return;
    let cancelled = false;
    void import("@/lib/navar/session").then(({ createNavSession }) => {
      if (cancelled) return;
      sessionRef.current = createNavSession({
        canvas, overlay, navgraph: loaded.graph, target, onState: setNav, minimap: minimapRef.current,
      });
    });
    return () => {
      cancelled = true;
      sessionRef.current?.destroy();
      sessionRef.current = null;
      setNav(null);
    };
  }, [target, loaded]);

  const inAr = nav?.phase === "starting" || nav?.phase === "active";
  const previewFrom = loaded && loaded !== "error" && target
    ? loaded.targets.find((item) => item.name === previewFromName && item.name !== target.name)
      ?? loaded.targets.find((item) => item.name !== target.name) ?? null
    : null;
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
      <canvas key={target?.name ?? "none"} ref={canvasRef} aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full" />
      <div ref={overlayRef} className={inAr ? "fixed inset-0 z-50 p-3 pointer-events-none" : "hidden"}>
        {/* Minimap selalu ada di DOM supaya sesi bisa menggambar padanya sejak dibuat. */}
        <canvas ref={minimapRef} aria-hidden="true"
          className="pointer-events-none absolute bottom-3 right-3 h-32 w-32 rounded-md [image-rendering:pixelated]" />
        {inAr && target && (
          <div className="pointer-events-auto max-w-sm rounded-lg bg-black/75 p-3 text-sm text-white">
            <button type="button" onClick={tapTitle} className="text-left text-base font-semibold">
              {t("arNav.to", { name: target.name })}
            </button>
            <div className="mt-1 text-lg tabular-nums" role="status">
              {nav?.arrived ? t("arNav.arrived")
                : nav?.distanceM != null ? t("arNav.distance", { m: nav.distanceM.toFixed(0) }) : ""}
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
                {loaded && loaded !== "error" && (
                  <select aria-label={t("arNav.debugPoint")} value={truthPoint || target.name}
                    onChange={(event) => setTruthPoint(event.target.value)} className="rounded bg-black/60 px-2 py-1 text-xs">
                    {loaded.targets.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
                  </select>
                )}
                <Button size="sm" variant="secondary"
                  onClick={() => setDebugMessage(sessionRef.current?.markGroundTruth(truthPoint || target.name) ?? "")}>
                  {t("arNav.debugGroundTruth")}
                </Button>
                {debugMessage && <p className="w-full text-xs opacity-90">{debugMessage}</p>}
              </div>
            )}
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => sessionRef.current?.end()}>{t("arNav.end")}</Button>
              <Button size="sm" variant="secondary" onClick={() => sessionRef.current?.downloadLog()}>
                {t("arNav.downloadLog")}
              </Button>
              {logToggle}
            </div>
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

        {loaded === null && <p className="mt-4 text-sm">{t("arNav.loading")}</p>}
        {loaded === "error" && <p className="mt-4 text-sm text-destructive">{t("arNav.loadError")}</p>}
        {loaded && loaded !== "error" && loaded.targets.length === 0 && (
          <p className="mt-4 text-sm">{t("arNav.noTargets")}</p>
        )}
        {loaded && loaded !== "error" && loaded.targets.length > 0 && (
          <ul className="mt-4 divide-y rounded-md border">
            {loaded.targets.map((item) => (
              <li key={`${item.id ?? ""}-${item.name}`}>
                <button type="button" onClick={() => setTarget(item)} aria-pressed={target?.name === item.name}
                  className={`w-full px-3 py-3 text-left ${target?.name === item.name ? "bg-accent font-semibold" : ""}`}>
                  {item.name}
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={nav?.phase !== "ready"} onClick={() => sessionRef.current?.start()}>{t("arNav.start")}</Button>
          {previewEnabled && previewFrom && nav && (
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
