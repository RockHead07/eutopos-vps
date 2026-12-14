"use client";

// Layar 7: informasi tenang untuk browser/perangkat yang belum mendukung WebXR AR.
import { CheckCircle2, RefreshCw, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/lib/Icon";
import { useT } from "@/lib/i18n";

type UnsupportedDeviceScreenProps = {
  checking: boolean;
  retryAttempted: boolean;
  onRetry: () => void;
};

export function UnsupportedDeviceScreen({
  checking,
  retryAttempted,
  onRetry,
}: UnsupportedDeviceScreenProps) {
  const t = useT();

  return (
    <div
      className="flex min-h-dvh w-full flex-col bg-background text-foreground"
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))",
        paddingLeft: "max(1.25rem, env(safe-area-inset-left))",
        paddingRight: "max(1.25rem, env(safe-area-inset-right))",
      }}
    >
      <header className="mx-auto flex w-full max-w-md items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-mist text-xl text-forest ring-1 ring-input/40">
          <Icon name="logo" />
        </span>
        <span className="text-lg font-bold tracking-tight text-foreground">eutopos</span>
      </header>

      <section className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center py-8">
        <div className="w-full rounded-3xl border border-border bg-card p-6 text-center shadow-sm sm:p-7">
          <div
            aria-hidden="true"
            className="mx-auto mb-5 flex size-14 items-center justify-center rounded-full bg-[var(--bad-bg)] text-[var(--bad-fg)] ring-1 ring-[var(--bad-fg)]/25"
          >
            <span className="relative flex items-center justify-center">
              <Smartphone className="size-6" strokeWidth={1.9} />
              <span className="absolute h-0.5 w-7 rotate-45 rounded-full bg-[var(--bad-fg)] ring-2 ring-[var(--bad-bg)]" />
            </span>
          </div>

          <h1 className="text-xl font-semibold leading-snug tracking-tight text-foreground sm:text-2xl">
            {t("arNav.fallback.title")}
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            {t("arNav.fallback.body")}
          </p>

          <div className="mt-5 rounded-xl border border-border bg-background/70 p-4 text-left">
            <ul className="space-y-3 text-sm leading-snug text-foreground">
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-forest" aria-hidden="true" />
                <span>{t("arNav.fallback.stepChrome")}</span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-forest" aria-hidden="true" />
                <span>{t("arNav.fallback.stepCamera")}</span>
              </li>
            </ul>
          </div>

          <Button
            type="button"
            disabled={checking}
            onClick={onRetry}
            className="mt-6 h-12 w-full rounded-full bg-primary text-sm font-semibold text-primary-foreground hover:bg-forest-hover"
          >
            <RefreshCw className={`size-4 ${checking ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{t("arNav.fallback.retry")}</span>
          </Button>

          <p className="mt-3 min-h-5 text-xs text-muted-foreground" aria-live="polite">
            {checking ? t("arNav.checking") : retryAttempted ? t("arNav.fallback.stillUnsupported") : ""}
          </p>
        </div>

        <p className="mt-5 text-center text-xs text-muted-foreground">
          {t("arNav.fallback.ios")}
        </p>
      </section>
    </div>
  );
}
