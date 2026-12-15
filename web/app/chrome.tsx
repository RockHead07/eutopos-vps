"use client";

// Pisahkan chrome dashboard admin dari rute pengunjung (/nav/) agar menu dan polling akun tidak dirender.
import { usePathname } from "next/navigation";
import Link from "@/lib/Link";
import { Icon } from "@/lib/Icon";
import { isVisitorPath } from "@/lib/navcore/support";
import { MobileNav, Nav } from "./nav";
import { Rail } from "./rail";
import { AccountMenu } from "./account";
import { Notifications } from "./notifications";

export function AppChrome({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (isVisitorPath(path)) return <>{children}</>;

  return (
    <>
      <Rail />
      <header className="topbar">
        <Link href="/" className="brand"><Icon name="logo" />eutopos</Link>
        <Nav />
        <div className="ml-auto flex items-center gap-2">
          <Notifications />
          <AccountMenu />
        </div>
      </header>
      <main>{children}</main>
      <MobileNav />
    </>
  );
}
