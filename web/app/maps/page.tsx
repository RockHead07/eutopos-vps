"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Panel } from "@/components/Panel";
import { SortableHead, type SortDirection } from "@/components/SortableHead";
import { StatusBadge } from "@/components/StatusBadge";
import { TableFilterBar } from "@/components/TableFilterBar";
import { DeleteConsentDialog } from "@/components/DeleteConsentDialog";
import { JobFailureDiagnosis } from "@/components/JobFailureDiagnosis";
import { VersionComparisonPanel } from "@/components/VersionComparisonPanel";
import { Thumbnail } from "@/components/Thumbnail";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Icon, VersionBadge } from "@/lib/Icon";
import Link from "@/lib/Link";
import { api, mapsetApi, ApiError, type Job, type Version } from "@/lib/api";
import { PageHead } from "@/lib/PageHead";
import { Rows } from "@/lib/Rows";
import { usePoll } from "@/lib/usePoll";
import { type TranslationKey, useFormatDate, useFormatNumber, useT } from "@/lib/i18n";

function compareWithNullLast(
  valA: string | null | undefined,
  valB: string | null | undefined,
  dir: SortDirection
): number {
  const emptyA = !valA || valA === "-";
  const emptyB = !valB || valB === "-";
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;
  const cmp = valA.localeCompare(valB);
  return dir === "asc" ? cmp : -cmp;
}

export default function MapsPage() {
  const t = useT();
  const formatDate = useFormatDate();
  const formatNumber = useFormatNumber();
  const [tick, setTick] = useState(0);
  const service = usePoll(api.service, 3000, [tick]);
  const reloading = service.data?.reloading ?? false;
  // Versi baru ditulis aktif setelah selesai dimuat: muat ulang daftar saat status memuat berubah.
  const versions = usePoll(api.versions, 10000, [tick, reloading]);
  const buildings = usePoll(api.buildings, 30000);
  const jobs = usePoll(api.jobs, 10000);
  const { data: me } = usePoll(api.me, 60000);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [localVersions, setLocalVersions] = useState<Version[] | null>(null);

  useEffect(() => {
    if (versions.data) {
      setLocalVersions(versions.data);
    }
  }, [versions.data]);

  const [selectedVersion, setSelectedVersion] = useState<Version | null>(null);
  const [showComparison, setShowComparison] = useState(false);
  const [compareArea, setCompareArea] = useState<string | undefined>(undefined);
  const [compareVersionA, setCompareVersionA] = useState<number | undefined>(undefined);
  const [compareVersionB, setCompareVersionB] = useState<number | undefined>(undefined);
  const [versionToDelete, setVersionToDelete] = useState<Version | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const lastActionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const actionButtonRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  async function handleConfirmDeleteVersion() {
    if (!versionToDelete) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const res = await api.deleteVersion(versionToDelete.id);
      const targetId = versionToDelete.id;
      setVersionToDelete(null);
      setIsDeleting(false);
      if (res.status === "deleted") {
        setLocalVersions((prev) => (prev ? prev.filter((v) => v.id !== targetId) : null));
      } else {
        setLocalVersions((prev) =>
          prev ? prev.map((v) => (v.id === targetId ? { ...v, status: "deleting" } : v)) : null
        );
      }
      setTick((t) => t + 1);
    } catch (e: any) {
      setIsDeleting(false);
      setDeleteError(e.message || t("maps.failedToDelete"));
    }
  }

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [buildingFilter, setBuildingFilter] = useState("all");
  const [areaFilter, setAreaFilter] = useState("all");
  const [sortKey, setSortKey] = useState<string | null>("version");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");

  const statusOptions = useMemo(
    () => [
      { value: "published", label: t("status.published") },
      { value: "candidate", label: t("status.candidate") },
      { value: "ready", label: t("status.ready") },
      { value: "retired", label: t("status.retired") },
      { value: "rejected", label: t("status.rejected") },
    ],
    [t]
  );

  const buildingOptions = useMemo(() => {
    if (!buildings.data) return [];
    return buildings.data.map((b) => ({
      value: String(b.id),
      label: b.name,
    }));
  }, [buildings.data]);

  const areaOptions = useMemo(() => {
    if (!localVersions) return [];
    return Array.from(new Set(localVersions.map((v) => v.area_id))).sort();
  }, [localVersions]);

  const handleSort = (col: string) => {
    if (sortKey !== col) {
      setSortKey(col);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortKey(null);
    }
  };

  const handleReset = () => {
    setSearch("");
    setStatusFilter("all");
    setBuildingFilter("all");
    setAreaFilter("all");
    setSortKey("version");
    setSortDir("desc");
  };

  const filteredAndSortedVersions = useMemo(() => {
    if (!localVersions) return [];
    const q = search.trim().toLowerCase();
    const filtered = localVersions.filter((v) => {
      if (statusFilter !== "all" && v.status !== statusFilter) return false;
      if (buildingFilter !== "all" && String(v.building_id) !== buildingFilter) return false;
      if (areaFilter !== "all" && v.area_id !== areaFilter) return false;
      if (q) {
        const matchVersion = v.version.toString().includes(q);
        const matchArea = v.area_id.toLowerCase().includes(q);
        const matchBuilding = v.building_name ? v.building_name.toLowerCase().includes(q) : false;
        const statusLabel = t(`status.${v.status}` as TranslationKey).toLowerCase();
        const matchStatus = v.status.toLowerCase().includes(q) || statusLabel.includes(q);
        const matchJob = v.job_id ? v.job_id.toString().includes(q) : false;
        const matchPublished = v.published_by ? v.published_by.toLowerCase().includes(q) : false;
        return matchVersion || matchArea || matchBuilding || matchStatus || matchJob || matchPublished;
      }
      return true;
    });

    if (!sortKey) return filtered;

    return filtered.slice().sort((a, b) => {
      let cmp = 0;
      if (sortKey === "version") cmp = a.version - b.version;
      else if (sortKey === "area_id") cmp = a.area_id.localeCompare(b.area_id);
      else if (sortKey === "status") cmp = a.status.localeCompare(b.status);
      else if (sortKey === "job_id") cmp = (a.job_id ?? 0) - (b.job_id ?? 0);
      else if (sortKey === "published_by") cmp = (a.published_by ?? "").localeCompare(b.published_by ?? "");
      else if (sortKey === "recorded_at") {
        const jobA = a.job_id != null ? jobs.data?.find((j) => j.id === a.job_id) : undefined;
        const jobB = b.job_id != null ? jobs.data?.find((j) => j.id === b.job_id) : undefined;
        const recA = jobA?.videos?.find((v) => v.role === "peta" && v.recorded_at)?.recorded_at ?? null;
        const recB = jobB?.videos?.find((v) => v.role === "peta" && v.recorded_at)?.recorded_at ?? null;
        return compareWithNullLast(recA, recB, sortDir);
      } else if (sortKey === "created_at") {
        return compareWithNullLast(a.created_at, b.created_at, sortDir);
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [localVersions, jobs.data, search, statusFilter, buildingFilter, areaFilter, sortKey, sortDir]);

  async function publish(id: number, version: number) {
    if (!window.confirm(t("maps.publishConfirm", { version }))) return;
    setError(null);
    setMessage(null);
    try {
      const r = await api.publish(id);
      if (r.reload === "other_area") {
        setMessage(t("maps.publishOtherArea", { version }));
      }
      setTick(tick + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function rebuildSplat(id: number, version: number) {
    if (!window.confirm(t("splat.rebuildConfirm", { version }))) return;
    setError(null);
    setMessage(null);
    try {
      await api.rebuildSplat(id);
      setMessage(t("splat.rebuildQueued", { version }));
      setSelectedVersion((prev) =>
        prev && prev.id === id ? { ...prev, splat_status: "queued" } : prev
      );
      setLocalVersions((prev) =>
        prev ? prev.map((v) => (v.id === id ? { ...v, splat_status: "queued" } : v)) : null
      );
      setTick((t) => t + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function rebuildMesh(id: number, version: number) {
    if (!window.confirm(t("mesh.rebuildConfirm", { version }))) return;
    setError(null);
    setMessage(null);
    try {
      await api.rebuildMesh(id);
      setMessage(t("mesh.rebuildQueued", { version }));
      const optimistic = (v: Version): Version => ({
        ...v,
        mesh_status: "queued",
        mesh_stage: null,
        mesh_error: null,
        mesh_stale: false,
        mesh_waiting_alignment: false,
      });
      setSelectedVersion((prev) => (prev && prev.id === id ? optimistic(prev) : prev));
      setLocalVersions((prev) =>
        prev ? prev.map((v) => (v.id === id ? optimistic(v) : v)) : null
      );
      setTick((t) => t + 1);
    } catch (e) {
      const err = e as Error;
      const code = e instanceof ApiError ? e.code : undefined;
      const codeMap: Record<string, TranslationKey> = {
        mesh_version_inactive: "mesh.error.versionInactive",
        mesh_no_frames: "mesh.error.noFrames",
        mesh_not_aligned: "mesh.error.notAligned",
        mesh_busy: "mesh.error.busy",
      };
      setError(code && codeMap[code] ? t(codeMap[code]) : err.message);
    }
  }

  const s = service.data;
  const group = usePoll(() => mapsetApi.areaMapSet(s!.area_id!), 30000, [s?.area_id],
    { enabled: !!s?.area_id, resetOnDepsChange: true });
  const member = group.data;
  return (
    <>
      <PageHead crumbs={[{ label: t("nav.mapVersions") }]} title={t("maps.pageTitle")}>
        {t("maps.pageDesc")}
      </PageHead>
      <section className="stats">
        <Panel>
          <span className="stat-label">{t("maps.servingArea")}</span>
          <span className="stat-value">{s ? (s.area_id ?? t("overview.none")) : <span className="skeleton row" />}</span>
          {s?.area_id && !group.loading && <Link href={member?.managed
            ? `/mapset/?id=${member.id}${member.floor_id ? "&floor=" + member.floor_id : ""}`
            : `/area/?id=${encodeURIComponent(s.area_id)}`}>{t("maps.editRoomsRoutes")}</Link>}
        </Panel>
        <Panel>
          <span className="stat-label">{t("maps.activeVersion")}</span>
          <span className="stat-value">{s ? (s.map_version ?? "-") : <span className="skeleton row" />}</span>
          {s && <span>{reloading ? <StatusBadge status="running">{t("maps.loadingNewVersion")}</StatusBadge> : <StatusBadge status="done">{t("maps.ready")}</StatusBadge>}</span>}
        </Panel>
      </section>
      {s?.reload_error && <p className="error"><Icon name="error-map" /> {s.reload_error}</p>}
      {message && <p className="notice">{message}</p>}
      {(error || versions.error || service.error) && (
        <p className="error">{error ?? versions.error ?? service.error}</p>
      )}
      <Panel>
        <div className="flex items-center justify-between mb-2">
          <h2>{t("maps.allVersions")}</h2>
          {localVersions && localVersions.length >= 2 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowComparison(!showComparison)}
              className="h-7 rounded-full text-xs font-medium cursor-pointer"
            >
              {showComparison ? t("maps.hideComparison") : t("maps.compareVersions")}
            </Button>
          )}
        </div>
        {showComparison && localVersions && (
          <div className="mb-4">
            <VersionComparisonPanel
              versions={localVersions}
              jobs={jobs.data ?? []}
              initialArea={compareArea ?? (areaFilter !== "all" ? areaFilter : undefined)}
              initialVersionIdA={compareVersionA}
              initialVersionIdB={compareVersionB}
              onClose={() => setShowComparison(false)}
            />
          </div>
        )}
        {!localVersions && !versions.error && <Rows />}
        {localVersions && localVersions.length === 0 && (
          <div className="empty"><p>{t("maps.empty")}</p></div>
        )}
        {localVersions && localVersions.length > 0 && (
          <>
            <TableFilterBar
              search={search}
              onSearchChange={setSearch}
              searchPlaceholder={t("maps.searchPlaceholder")}
              statusFilter={statusFilter}
              onStatusChange={setStatusFilter}
              statusOptions={statusOptions}
              buildingFilter={buildingFilter}
              onBuildingChange={setBuildingFilter}
              buildingOptions={buildingOptions}
              areaFilter={areaFilter}
              onAreaChange={setAreaFilter}
              areaOptions={areaOptions}
              totalCount={localVersions.length}
              filteredCount={filteredAndSortedVersions.length}
              onReset={handleReset}
            />
            {filteredAndSortedVersions.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                <p>{t("maps.noMatch")}</p>
                <Button variant="link" size="sm" onClick={handleReset} className="text-xs text-forest mt-1">
                  {t("maps.clearFilters")}
                </Button>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16 max-sm:hidden"><span className="sr-only">{t("table.previewSr")}</span></TableHead>
                    <SortableHead column="area_id" label={t("maps.colBuildingArea")} activeKey={sortKey} direction={sortDir} onSort={handleSort} />
                    <SortableHead column="version" label={t("maps.colVersion")} activeKey={sortKey} direction={sortDir} onSort={handleSort} />
                    <SortableHead column="status" label={t("jobs.colStatus")} activeKey={sortKey} direction={sortDir} onSort={handleSort} />
                    <SortableHead column="job_id" label={t("maps.colJob")} activeKey={sortKey} direction={sortDir} onSort={handleSort} className="max-[959px]:hidden" />
                    <SortableHead column="published_by" label={t("maps.colPublishedBy")} activeKey={sortKey} direction={sortDir} onSort={handleSort} className="max-[959px]:hidden" />
                    <SortableHead column="recorded_at" label={t("jobs.colRecorded")} activeKey={sortKey} direction={sortDir} onSort={handleSort} className="max-[959px]:hidden" />
                    <SortableHead column="created_at" label={t("maps.colCreated")} activeKey={sortKey} direction={sortDir} onSort={handleSort} className="max-[959px]:hidden" />
                    <TableHead className="text-left sticky right-12 bg-card border-l border-line/70 z-20 max-sm:hidden">{t("jobs.colAction")}</TableHead>
                    <TableHead className="w-12 min-w-12 text-right sticky right-0 bg-card z-20"><span className="sr-only">{t("table.actionsSr")}</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredAndSortedVersions.map((v) => {
                    const sourceJob =
                      v.job_id != null ? jobs.data?.find((j) => j.id === v.job_id) : undefined;
                    const isJobDeleting = sourceJob?.status === "deleting";
                    const isDeletingStatus = v.status === "deleting" || isJobDeleting;
                    const effectiveStatus = isDeletingStatus ? "deleting" : v.status;
                    const isPublished = v.status === "published";
                    const isDeleteDisabled = isPublished || isDeletingStatus;
                    const deleteDisabledReason = isPublished
                      ? t("maps.reasonPublished")
                      : isDeletingStatus
                      ? t("maps.reasonJobDeleting")
                      : "";
                    const petaVideo = sourceJob?.videos?.find((v) => v.role === "peta" && v.recorded_at);
                    const recordedAt = petaVideo?.recorded_at ?? null;

                    return (
                      <TableRow key={v.id} className="group">
                        <TableCell className="w-16 p-2 max-sm:hidden">
                          <Thumbnail
                            jobId={v.job_id}
                            hasPreview={sourceJob?.has_preview}
                            alt={t("maps.previewAlt", { version: v.version })}
                            onClick={() => setSelectedVersion(v)}
                          />
                        </TableCell>
                        <TableCell className="text-left max-sm:whitespace-normal max-sm:break-words">
                          {v.building_name ? `${v.building_name} / ${v.area_id}` : v.area_id}
                        </TableCell>
                        <TableCell className="text-left">{v.version}</TableCell>
                        <TableCell className="text-left">
                          <div className="flex flex-col gap-1 items-start">
                            {effectiveStatus === "published" ? (
                              v.navigation_ready ? (
                                <StatusBadge status="published">{t("maps.statusNavReady")}</StatusBadge>
                              ) : (
                                <StatusBadge status="queued">{t("maps.statusNavNotReady")}</StatusBadge>
                              )
                            ) : (
                              <VersionBadge status={effectiveStatus} />
                            )}
                            {v.splat_status &&
                              (v.splat_status === "queued" ||
                                v.splat_status === "running" ||
                                v.splat_status === "failed") && (
                                <StatusBadge status={v.splat_status}>
                                  {t(`splat.status.${v.splat_status}` as TranslationKey)}
                                </StatusBadge>
                              )}
                            {v.mesh_status === "queued" && (
                              <StatusBadge status="queued">{t("mesh.status.queued")}</StatusBadge>
                            )}
                            {v.mesh_status === "running" && (
                              <StatusBadge status="running">
                                {v.mesh_stage
                                  ? t("mesh.status.runningStage", { stage: v.mesh_stage })
                                  : t("mesh.status.running")}
                              </StatusBadge>
                            )}
                            {v.mesh_status === "failed" && (
                              <StatusBadge status="failed">{t("mesh.status.failed")}</StatusBadge>
                            )}
                            {v.mesh_status === "done" && v.mesh_stale && (
                              <StatusBadge status="queued">{t("mesh.status.stale")}</StatusBadge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-left max-[959px]:hidden">
                          {v.job_id ? <Link href={`/job/?id=${v.job_id}`}>{v.job_id}</Link> : "-"}
                        </TableCell>
                        <TableCell className="text-left text-muted-foreground max-[959px]:hidden">
                          {v.published_by ?? "-"}
                        </TableCell>
                        <TableCell
                          className="text-left text-muted-foreground whitespace-nowrap max-[959px]:hidden"
                          title={recordedAt || undefined}
                        >
                          {formatDate(recordedAt)}
                        </TableCell>
                        <TableCell
                          className="text-left text-muted-foreground whitespace-nowrap max-[959px]:hidden"
                          title={v.created_at || undefined}
                        >
                          {formatDate(v.created_at)}
                        </TableCell>
                        <TableCell className="text-left sticky right-12 bg-card group-hover:bg-muted/50 border-l border-line/70 z-10 max-sm:hidden">
                          {v.status !== "published" ? (
                            <Button
                              variant="outline"
                              className="rounded-full"
                              onClick={() => publish(v.id, v.version)}
                              disabled={reloading}
                            >
                              {v.status === "retired" ? (
                                <>
                                  <Icon name="restore" /> {t("maps.restore")}
                                </>
                              ) : (
                                <>
                                  <Icon name="publish" /> {t("maps.publish")}
                                </>
                              )}
                            </Button>
                          ) : (
                            "-"
                          )}
                        </TableCell>
                        <TableCell className="w-12 min-w-12 text-right sticky right-0 bg-card group-hover:bg-muted/50 z-10">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                ref={(el) => {
                                  actionButtonRefs.current[v.id] = el;
                                }}
                                variant="ghost"
                                size="icon-sm"
                                className="rounded-full cursor-pointer"
                                aria-label={t("maps.actionsForVersion", { version: v.version })}
                              >
                                <MoreHorizontal className="size-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => setSelectedVersion(v)}>
                                {t("maps.propertiesMenu")}
                              </DropdownMenuItem>
                              {v.has_report && (
                                <DropdownMenuItem asChild>
                                  <a href={`/api/versions/${v.id}/report`} target="_blank" rel="noreferrer">
                                    {t("maps.inspect3DReport")}
                                  </a>
                                </DropdownMenuItem>
                              )}
                              {v.has_splat && (
                                <DropdownMenuItem asChild>
                                  <Link href={`/splat/?version=${v.id}`}>
                                    <Icon name="view-3d" /> {t("splat.view3d")}
                                  </Link>
                                </DropdownMenuItem>
                              )}
                              {me?.is_admin && v.job_id ? (
                                <DropdownMenuItem
                                  onClick={() => rebuildSplat(v.id, v.version)}
                                  disabled={
                                    v.splat_status === "queued" || v.splat_status === "running"
                                  }
                                >
                                  {t("splat.rebuild")}
                                </DropdownMenuItem>
                              ) : null}
                              {me?.is_admin && v.job_id ? (
                                <DropdownMenuItem
                                  onClick={() => rebuildMesh(v.id, v.version)}
                                  disabled={
                                    v.mesh_status === "queued" || v.mesh_status === "running"
                                  }
                                >
                                  {t("mesh.rebuild")}
                                </DropdownMenuItem>
                              ) : null}
                              <DropdownMenuItem
                                onClick={() => {
                                  setCompareArea(v.area_id);
                                  setCompareVersionA(v.id);
                                  setShowComparison(true);
                                }}
                              >
                                {t("maps.compareVersion")}
                              </DropdownMenuItem>
                              {v.job_id ? (
                                <DropdownMenuItem asChild>
                                  <Link href={`/job/?id=${v.job_id}`}>{t("maps.viewJob")}</Link>
                                </DropdownMenuItem>
                              ) : null}
                              {v.status !== "published" ? (
                                <DropdownMenuItem
                                  onClick={() => publish(v.id, v.version)}
                                  disabled={reloading}
                                >
                                  {v.status === "retired" ? t("maps.restore") : t("maps.publish")}
                                </DropdownMenuItem>
                              ) : null}
                              {me?.is_admin && (
                                <>
                                  <DropdownMenuSeparator />
                                  {isDeleteDisabled ? (
                                    <DropdownMenuItem
                                      disabled
                                      className="flex flex-col items-start gap-0.5 opacity-50 cursor-not-allowed"
                                    >
                                      <span className="text-destructive font-medium">{t("maps.delete")}</span>
                                      <span className="text-[11px] text-muted-foreground font-normal">
                                        {deleteDisabledReason}
                                      </span>
                                    </DropdownMenuItem>
                                  ) : (
                                    <DropdownMenuItem
                                      variant="destructive"
                                      className="cursor-pointer"
                                      onClick={() => {
                                        setDeleteError(null);
                                        lastActionTriggerRef.current =
                                          actionButtonRefs.current[v.id] || null;
                                        setVersionToDelete(v);
                                      }}
                                    >
                                      {t("maps.delete")}
                                    </DropdownMenuItem>
                                  )}
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </Panel>

      {/* Version Properties Sheet */}
      <Sheet open={!!selectedVersion} onOpenChange={(open) => !open && setSelectedVersion(null)}>
        <SheetContent side="right" className="p-0 gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[480px] flex flex-col h-full bg-card">
          {selectedVersion && (() => {
            const sourceJob = selectedVersion.job_id != null ? jobs.data?.find((j) => j.id === selectedVersion.job_id) : undefined;
            const petaVideo = sourceJob?.videos?.find((v) => v.role === "peta" && v.recorded_at);
            const recordedAt = petaVideo?.recorded_at ?? null;

            return (
              <>
                {/* Header */}
                <div className="px-6 pt-6 pb-4 border-b pr-14">
                  <div className="flex items-center gap-2.5">
                    <SheetTitle className="text-base font-semibold text-foreground">
                      {t("maps.sheetTitle", { version: selectedVersion.version })}
                    </SheetTitle>
                    {selectedVersion.status === "published" ? (
                      selectedVersion.navigation_ready ? (
                        <StatusBadge status="published">{t("maps.statusNavReady")}</StatusBadge>
                      ) : (
                        <StatusBadge status="queued">{t("maps.statusNavNotReady")}</StatusBadge>
                      )
                    ) : (
                      <VersionBadge status={selectedVersion.status} />
                    )}
                  </div>
                  <SheetDescription className="sr-only">{t("maps.properties", { version: selectedVersion.version })}</SheetDescription>
                  <p className="mt-1 text-xs text-muted-foreground truncate" title={selectedVersion.area_id}>
                    {selectedVersion.area_id}
                  </p>
                </div>

                {/* Scrollable Body */}
                <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
                  {/* Preview Card */}
                  {sourceJob?.has_preview ? (
                    <div className="overflow-hidden rounded-xl border border-line/70 bg-card aspect-video">
                      <img
                        src={`/api/jobs/${sourceJob.id}/preview`}
                        alt={t("jobs.previewAlt")}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  ) : (
                    <div className="rounded-xl border border-line/70 bg-card aspect-video flex items-center justify-center text-xs text-muted-foreground">
                      {t("jobs.noPreview")}
                    </div>
                  )}

                  {/* Version Card */}
                  <div className="rounded-xl border border-line/70 bg-card p-4">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-3">
                      {t("maps.colVersion")}
                    </div>
                    <dl className="grid grid-cols-[116px_1fr] gap-x-4 gap-y-2.5 text-sm">
                      <dt className="text-muted-foreground">ID</dt>
                      <dd className="font-mono text-foreground min-w-0 break-words tabular-nums">
                        {selectedVersion.id}
                      </dd>

                      <dt className="text-muted-foreground">{t("maps.colBuilding")}</dt>
                      <dd className="text-foreground min-w-0 break-words">
                        {selectedVersion.building_name || "-"}
                      </dd>

                      <dt className="text-muted-foreground">{t("jobs.colArea")}</dt>
                      <dd className="text-foreground min-w-0 break-words">
                        {selectedVersion.area_id}
                      </dd>

                      <dt className="text-muted-foreground">{t("maps.colVersion")}</dt>
                      <dd className="text-foreground font-semibold min-w-0 break-words tabular-nums">
                        {selectedVersion.version}
                      </dd>

                      <dt className="text-muted-foreground">{t("jobs.colStatus")}</dt>
                      <dd>
                        {selectedVersion.status === "published" ? (
                          selectedVersion.navigation_ready ? (
                            <StatusBadge status="published">{t("maps.statusNavReady")}</StatusBadge>
                          ) : (
                            <StatusBadge status="queued">{t("maps.statusNavNotReady")}</StatusBadge>
                          )
                        ) : (
                          <VersionBadge status={selectedVersion.status} />
                        )}
                      </dd>

                      <dt className="text-muted-foreground">{t("maps.colCreated")}</dt>
                      <dd className="text-foreground min-w-0 break-words tabular-nums" title={selectedVersion.created_at || undefined}>
                        {formatDate(selectedVersion.created_at)}
                      </dd>

                      <dt className="text-muted-foreground">{t("maps.colPublishedBy")}</dt>
                      <dd className="text-foreground min-w-0 break-words">
                        {selectedVersion.published_by ?? "-"}
                      </dd>
                      {selectedVersion.splat_summary && (
                        <>
                          <dt className="text-muted-foreground">{t("maps.splatGaussians")}</dt>
                          <dd className="text-foreground min-w-0 break-words tabular-nums">
                            {formatNumber(selectedVersion.splat_summary.gaussians)}
                          </dd>
                          <dt className="text-muted-foreground">{t("maps.splatQuality")}</dt>
                          <dd className="text-foreground min-w-0 break-words tabular-nums">
                            {formatNumber(selectedVersion.splat_summary.psnr, 3)} / {formatNumber(selectedVersion.splat_summary.ssim, 3)} / {formatNumber(selectedVersion.splat_summary.lpips, 3)}
                          </dd>
                          <dt className="text-muted-foreground">{t("maps.splatTrainTime")}</dt>
                          <dd className="text-foreground tabular-nums">
                            {selectedVersion.splat_summary.train_seconds == null
                              ? "-"
                              : Math.round(selectedVersion.splat_summary.train_seconds / 60)}
                          </dd>
                          <dt className="text-muted-foreground">{t("maps.splatBuiltAt")}</dt>
                          <dd className="text-foreground min-w-0 break-words tabular-nums">
                            {selectedVersion.splat_summary.built_at == null
                              ? "-"
                              : formatDate(selectedVersion.splat_summary.built_at)}
                          </dd>
                        </>
                      )}
                    </dl>
                  </div>

                  {/* Source Job Card */}
                  <div className="rounded-xl border border-line/70 bg-card p-4">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-3">
                      {t("maps.sourceJob")}
                    </div>
                    {selectedVersion.job_id != null ? (
                      <dl className="grid grid-cols-[116px_1fr] gap-x-4 gap-y-2.5 text-sm">
                        <dt className="text-muted-foreground">{t("maps.colJob")}</dt>
                        <dd>
                          <Link
                            href={`/job/?id=${selectedVersion.job_id}`}
                            className="text-forest font-medium hover:underline"
                          >
                            {t("job.crumbJob", { id: selectedVersion.job_id })}
                          </Link>
                        </dd>

                        <dt className="text-muted-foreground">{t("jobs.colRecorded")}</dt>
                        <dd className="text-foreground min-w-0 break-words tabular-nums" title={recordedAt || undefined}>
                          {formatDate(recordedAt)}
                        </dd>

                        <dt className="text-muted-foreground">{t("jobs.colUploaded")}</dt>
                        <dd className="text-foreground min-w-0 break-words tabular-nums" title={sourceJob?.created_at || undefined}>
                          {formatDate(sourceJob?.created_at)}
                        </dd>

                        <dt className="text-muted-foreground">{t("maps.hasReport")}</dt>
                        <dd>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                              selectedVersion.has_report
                                ? "bg-forest/10 text-forest"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {selectedVersion.has_report ? t("maps.yes") : t("maps.no")}
                          </span>
                        </dd>

                        <dt className="text-muted-foreground">{t("splat.statusLabel")}</dt>
                        <dd>
                          {selectedVersion.splat_status &&
                          (selectedVersion.splat_status === "queued" ||
                            selectedVersion.splat_status === "running" ||
                            selectedVersion.splat_status === "failed") ? (
                            <StatusBadge status={selectedVersion.splat_status}>
                              {t(`splat.status.${selectedVersion.splat_status}` as TranslationKey)}
                            </StatusBadge>
                          ) : (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                                selectedVersion.has_splat
                                  ? "bg-forest/10 text-forest"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {selectedVersion.has_splat ? t("maps.yes") : t("maps.no")}
                            </span>
                          )}
                        </dd>

                        <dt className="text-muted-foreground">{t("mesh.statusLabel")}</dt>
                        <dd className="flex flex-col gap-1 items-start">
                          {selectedVersion.mesh_status === "queued" ? (
                            <StatusBadge status="queued">{t("mesh.status.queued")}</StatusBadge>
                          ) : selectedVersion.mesh_status === "running" ? (
                            <StatusBadge status="running">
                              {selectedVersion.mesh_stage
                                ? t("mesh.status.runningStage", { stage: selectedVersion.mesh_stage })
                                : t("mesh.status.running")}
                            </StatusBadge>
                          ) : selectedVersion.mesh_status === "failed" ? (
                            <StatusBadge status="failed">{t("mesh.status.failed")}</StatusBadge>
                          ) : selectedVersion.mesh_status === "done" && selectedVersion.mesh_stale ? (
                            <StatusBadge status="queued">{t("mesh.status.stale")}</StatusBadge>
                          ) : selectedVersion.mesh_status === "done" ? (
                            <StatusBadge status="done">{t("mesh.status.done")}</StatusBadge>
                          ) : selectedVersion.mesh_waiting_alignment ? (
                            <StatusBadge status="queued">{t("mesh.status.waitingAlignment")}</StatusBadge>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-muted text-muted-foreground">
                              {t("maps.no")}
                            </span>
                          )}
                          {selectedVersion.mesh_stage && (
                            <span className="text-xs text-muted-foreground font-mono">
                              {t("mesh.detail.stage", { stage: selectedVersion.mesh_stage })}
                            </span>
                          )}
                          {selectedVersion.mesh_finished_at && (
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {t("mesh.detail.finishedAt", {
                                date: formatDate(selectedVersion.mesh_finished_at),
                              })}
                            </span>
                          )}
                          {selectedVersion.mesh_status === "done" && selectedVersion.mesh_stale && (
                            <span className="text-xs text-muted-foreground">
                              {t("mesh.detail.staleHint")}
                            </span>
                          )}
                          {selectedVersion.mesh_status == null && selectedVersion.mesh_waiting_alignment && (
                            <span className="text-xs text-muted-foreground">
                              {t("mesh.detail.waitingAlignmentHint")}
                            </span>
                          )}
                        </dd>
                      </dl>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        {t("maps.cliSource")}
                      </p>
                    )}
                  </div>

                  {selectedVersion.splat_status === "failed" && selectedVersion.splat_error && (
                    <JobFailureDiagnosis
                      error={selectedVersion.splat_error}
                      stage={selectedVersion.splat_stage}
                    />
                  )}
                  {selectedVersion.mesh_status === "failed" && selectedVersion.mesh_error && (
                    <JobFailureDiagnosis
                      error={selectedVersion.mesh_error}
                      stage={selectedVersion.mesh_stage}
                    />
                  )}
                </div>

                {/* Footer */}
                <div className="border-t px-6 py-4 flex flex-wrap gap-2 mt-auto">
                  {selectedVersion.has_report && (
                    <Button asChild variant="outline" className="rounded-full">
                      <a href={`/api/versions/${selectedVersion.id}/report`} target="_blank" rel="noreferrer">
                        <Icon name="view-3d" /> {t("maps.inspect3DReport")}
                      </a>
                    </Button>
                  )}
                  {selectedVersion.has_splat && (
                    <Button asChild variant="outline" className="rounded-full">
                      <Link href={`/splat/?version=${selectedVersion.id}`}>
                        <Icon name="view-3d" /> {t("splat.view3d")}
                      </Link>
                    </Button>
                  )}
                  {me?.is_admin && selectedVersion.job_id ? (
                    <Button
                      variant="outline"
                      className="rounded-full cursor-pointer"
                      onClick={() =>
                        rebuildSplat(selectedVersion.id, selectedVersion.version)
                      }
                      disabled={
                        selectedVersion.splat_status === "queued" ||
                        selectedVersion.splat_status === "running"
                      }
                    >
                      {t("splat.rebuild")}
                    </Button>
                  ) : null}
                  {me?.is_admin && selectedVersion.job_id ? (
                    <Button
                      variant="outline"
                      className="rounded-full cursor-pointer"
                      onClick={() =>
                        rebuildMesh(selectedVersion.id, selectedVersion.version)
                      }
                      disabled={
                        selectedVersion.mesh_status === "queued" ||
                        selectedVersion.mesh_status === "running"
                      }
                    >
                      {t("mesh.rebuild")}
                    </Button>
                  ) : null}
                  <Button
                    variant="outline"
                    className="rounded-full cursor-pointer"
                    onClick={() => {
                      setCompareArea(selectedVersion.area_id);
                      setCompareVersionA(selectedVersion.id);
                      setShowComparison(true);
                      setSelectedVersion(null);
                    }}
                  >
                    {t("maps.compare")}
                  </Button>
                  {selectedVersion.job_id ? (
                    <Button asChild variant="outline" className="rounded-full">
                      <Link href={`/job/?id=${selectedVersion.job_id}`}>{t("maps.viewJob")}</Link>
                    </Button>
                  ) : null}
                  {selectedVersion.status !== "published" ? (
                    <Button
                      variant="outline"
                      className="rounded-full"
                      onClick={() => publish(selectedVersion.id, selectedVersion.version)}
                      disabled={reloading}
                    >
                      {selectedVersion.status === "retired" ? (
                        <>
                          <Icon name="restore" /> {t("maps.restore")}
                        </>
                      ) : (
                        <>
                          <Icon name="publish" /> {t("maps.publish")}
                        </>
                      )}
                    </Button>
                  ) : null}
                  {me?.is_admin && (
                    <Button
                      variant="outline"
                      className="rounded-full text-destructive border-destructive/30 hover:bg-destructive/10 hover:text-destructive hover:border-destructive cursor-pointer"
                      disabled={
                        selectedVersion.status === "published" ||
                        selectedVersion.status === "deleting" ||
                        (selectedVersion.job_id != null &&
                          jobs.data?.find((j) => j.id === selectedVersion.job_id)?.status ===
                            "deleting")
                      }
                      onClick={() => {
                        const v = selectedVersion;
                        setSelectedVersion(null);
                        setTimeout(() => setVersionToDelete(v), 100);
                      }}
                    >
                      {t("maps.delete")}
                    </Button>
                  )}
                </div>
              </>
            );
          })()}
        </SheetContent>
      </Sheet>

      {/* Delete Confirmation Dialog */}
      <DeleteConsentDialog
        open={!!versionToDelete}
        onOpenChange={(open) => !open && setVersionToDelete(null)}
        target={
          versionToDelete
            ? {
                type: "version",
                id: versionToDelete.id,
                version: versionToDelete.version,
                area_id: versionToDelete.area_id,
                has_job: versionToDelete.job_id != null,
              }
            : null
        }
        onConfirm={handleConfirmDeleteVersion}
        isDeleting={isDeleting}
        error={deleteError}
        triggerRef={lastActionTriggerRef}
      />
    </>
  );
}
