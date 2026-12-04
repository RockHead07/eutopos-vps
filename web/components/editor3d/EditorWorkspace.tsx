"use client";

import {
  createContext, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type ReactNode, type Ref,
} from "react";
import { Group, Panel, Separator, useDefaultLayout, useGroupRef, usePanelRef, type PanelSize } from "react-resizable-panels";
import { Button } from "@/components/ui/button";
import { fitsEditor } from "@/lib/editorUi";
import { useT } from "@/lib/i18n";
import "./editor.css";

const panels = ["left", "right", "bottom"] as const;
export type WorkspacePanel = (typeof panels)[number];
export type WorkspaceHandle = {
  collapse(panel: WorkspacePanel): void;
  expand(panel: WorkspacePanel): void;
};

type PanelControls = {
  collapsed: Record<WorkspacePanel, boolean>;
  toggle(panel: WorkspacePanel): void;
  open(panel: WorkspacePanel): void;
};
const PanelContext = createContext<PanelControls | null>(null);
export function useWorkspacePanels() { return useContext(PanelContext); }

const defaultPanelSize = { left: 220, right: 270, bottom: 150 };
// Sisakan baris tab supaya jumlah masalah masih terlihat saat panel bawah ciut.
const collapsedPanelSize = { left: 0, right: 0, bottom: 22 };

const panelLabel = {
  left: "editor3d.ui.hierarchy",
  right: "editor3d.ui.inspector",
  bottom: "editor3d.ui.bottom",
} as const;

const storage = {
  getItem(key: string) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  },
  setItem(key: string, value: string) {
    try { window.localStorage.setItem(key, value); } catch { /* Pertahankan layout sesi ini. */ }
  },
};

function subscribeWidth(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

export function EditorFrame({ children }: { children: ReactNode }) {
  const t = useT();
  const frame = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = frame.current;
    const chrome = root?.closest("main")?.parentElement?.querySelectorAll<HTMLElement>(
      ":scope > .rail, :scope > .topbar, :scope > .mobile-nav",
    );
    const previous = Array.from(chrome ?? [], (element) => ({ element, inert: element.inert }));
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    for (const { element } of previous) element.inert = true;
    if (root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
    return () => {
      for (const { element, inert } of previous) element.inert = inert;
      document.body.style.overflow = overflow;
    };
  }, []);
  return <section ref={frame} tabIndex={-1} className="editor3d" aria-label={t("editor3d.ui.workspace")}>{children}</section>;
}

export function EditorWidthGate({ children, onBack }: { children: ReactNode; onBack(): void }) {
  const t = useT();
  const fits = useSyncExternalStore<boolean | null>(
    subscribeWidth, () => fitsEditor(window.innerWidth), () => null,
  );
  if (fits) return children;
  return (
    <EditorFrame>
      <div className="editor-empty" role="status">
        <p>{t(fits === null ? "generic.loading" : "editor3d.ui.minWidth")}</p>
        <Button type="button" size="sm" variant="outline" onClick={onBack}>{t("editor3d.ui.back")}</Button>
      </div>
    </EditorFrame>
  );
}

type WorkspaceProps = Record<"top" | "left" | "viewport" | "right" | "bottom" | "status", ReactNode> & {
  onBack(): void;
  ref?: Ref<WorkspaceHandle>;
};

export function EditorWorkspace({ top, left, viewport, right, bottom, status, onBack, ref }: WorkspaceProps) {
  const t = useT();
  const cols = useDefaultLayout({ id: "eutopos.editor3d.cols", storage, onlySaveAfterUserInteractions: true });
  const rows = useDefaultLayout({ id: "eutopos.editor3d.rows", storage, onlySaveAfterUserInteractions: true });
  const colGroup = useGroupRef();
  const rowGroup = useGroupRef();
  const leftPanel = usePanelRef();
  const rightPanel = usePanelRef();
  const bottomPanel = usePanelRef();
  const refs = { left: leftPanel, right: rightPanel, bottom: bottomPanel };
  const [collapsed, setCollapsed] = useState({ left: false, right: false, bottom: false });
  const lastOpen = useRef<Partial<Record<WorkspacePanel, number>>>({});

  function sizeKey(panel: WorkspacePanel) {
    return `eutopos.editor3d.openSize.${panel}`;
  }

  function rememberSize(panel: WorkspacePanel, size: number) {
    if (!Number.isFinite(size) || size <= collapsedPanelSize[panel] + 0.5) return;
    lastOpen.current[panel] = size;
    storage.setItem(sizeKey(panel), String(size));
  }

  function expand(panel: WorkspacePanel) {
    const handle = refs[panel].current;
    if (!handle?.isCollapsed()) return;
    const previous = lastOpen.current[panel] ?? Number(storage.getItem(sizeKey(panel)));
    const target = Number.isFinite(previous) && previous > collapsedPanelSize[panel] + 0.5
      ? previous : defaultPanelSize[panel];
    handle.resize(target);
    // Pustaka dapat menolak ukuran lama bila ruang yang tersisa lebih sempit.
    if (handle.isCollapsed()) handle.expand();
  }

  function collapse(panel: WorkspacePanel) {
    const handle = refs[panel].current;
    if (!handle || handle.isCollapsed()) return;
    rememberSize(panel, handle.getSize().inPixels);
    handle.collapse();
  }

  useImperativeHandle(ref, () => ({ collapse, expand }));

  function track(panel: WorkspacePanel, size: PanelSize, previous?: PanelSize) {
    const closed = size.inPixels <= collapsedPanelSize[panel] + 0.5;
    if (closed && previous) rememberSize(panel, previous.inPixels);
    setCollapsed((old) => old[panel] === closed ? old : { ...old, [panel]: closed });
  }

  function setPanelOpen(panel: WorkspacePanel, open: boolean) {
    const handle = refs[panel].current;
    if (!handle) return;
    const wasCollapsed = handle.isCollapsed();
    if (open) expand(panel);
    else collapse(panel);
    // Pustaka menganggap API imperatif bukan interaksi pengguna, jadi simpan khusus klik ini.
    if (handle.isCollapsed() === wasCollapsed) return;
    const group = panel === "bottom" ? rowGroup.current : colGroup.current;
    const layout = group?.getLayout();
    if (layout) (panel === "bottom" ? rows : cols).onLayoutChanged(layout, { isUserInteraction: true });
  }

  return (
    <EditorFrame>
      <PanelContext.Provider value={{ collapsed,
        toggle: (panel) => setPanelOpen(panel, refs[panel].current?.isCollapsed() ?? false),
        open: (panel) => setPanelOpen(panel, true),
      }}>
        <header className="editor-top">
          {top ?? <Button size="sm" variant="outline" onClick={onBack}>{t("editor3d.ui.back")}</Button>}
        </header>
        <Group className="editor-rows" orientation="vertical" id="editor-rows" groupRef={rowGroup}
          defaultLayout={rows.defaultLayout} onLayoutChanged={rows.onLayoutChanged}>
          <Panel id="upper" minSize={120}>
            <Group className="editor-cols" orientation="horizontal" id="editor-cols" groupRef={colGroup}
              defaultLayout={cols.defaultLayout} onLayoutChanged={cols.onLayoutChanged}>
              <Panel id="left" defaultSize={defaultPanelSize.left} minSize={180} maxSize={360} collapsible collapsedSize={0}
                groupResizeBehavior="preserve-pixel-size" panelRef={leftPanel} onResize={(size, _id, previous) => track("left", size, previous)}
                className="editor-side" inert={collapsed.left}>{left}</Panel>
              <Separator className="editor-separator" aria-label={t("editor3d.ui.resizePanel", { name: t(panelLabel.left) })} />
              <Panel id="viewport" minSize={320} className="editor-viewport">{viewport}</Panel>
              <Separator className="editor-separator" aria-label={t("editor3d.ui.resizePanel", { name: t(panelLabel.right) })} />
              <Panel id="right" defaultSize={defaultPanelSize.right} minSize={220} maxSize={420} collapsible collapsedSize={0}
                groupResizeBehavior="preserve-pixel-size" panelRef={rightPanel} onResize={(size, _id, previous) => track("right", size, previous)}
                className="editor-side" inert={collapsed.right}>{right}</Panel>
            </Group>
          </Panel>
          <Separator className="editor-separator" aria-label={t("editor3d.ui.resizePanel", { name: t(panelLabel.bottom) })} />
          <Panel id="bottom" defaultSize={defaultPanelSize.bottom} minSize={100} maxSize={400}
            collapsible collapsedSize={collapsedPanelSize.bottom}
            groupResizeBehavior="preserve-pixel-size" panelRef={bottomPanel} onResize={(size, _id, previous) => track("bottom", size, previous)}
            className="editor-bottom">{bottom}</Panel>
        </Group>
        <footer className="editor-status" aria-label={t("editor3d.ui.status")}>{status}</footer>
      </PanelContext.Provider>
    </EditorFrame>
  );
}
