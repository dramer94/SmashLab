"use client"

import { useState } from "react"
import Link from "next/link"
import { Zap, Menu, X } from "lucide-react"
import { cn } from "@/lib/utils"

const navLinks = [
  { href: "/players", label: "Players" },
  { href: "/countries", label: "Countries" },
  { href: "/tournaments", label: "Tournaments" },
  { href: "/stats", label: "Records" },
  { href: "/generations", label: "Generations" },
  { href: "/head-to-head", label: "H2H" },
  { href: "/olympics", label: "Olympics" },
  { href: "/team-cups", label: "Team Cups" },
]

export function Nav() {
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <nav className="sticky top-0 z-50 w-full border-b border-[var(--border)] bg-[var(--background)]/80 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 group">
          <Zap className="h-6 w-6 text-[var(--primary)] transition-colors group-hover:text-[var(--accent)]" />
          <span className="text-xl font-bold text-[var(--foreground)]">
            Smash<span className="text-[var(--primary)]">Lab</span>
          </span>
        </Link>

        {/* Desktop links */}
        <div className="hidden lg:flex lg:items-center lg:gap-1">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-md px-3 py-2 text-sm font-medium text-[var(--foreground-muted)] transition-colors hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
            >
              {link.label}
            </Link>
          ))}
        </div>

        {/* Mobile toggle */}
        <button
          type="button"
          className="inline-flex items-center justify-center rounded-md p-2 text-[var(--foreground-muted)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] lg:hidden"
          onClick={() => setMobileOpen(!mobileOpen)}
          aria-label="Toggle navigation menu"
          aria-expanded={mobileOpen}
          aria-controls="smashlab-mobile-nav"
        >
          {mobileOpen ? (
            <X className="h-6 w-6" />
          ) : (
            <Menu className="h-6 w-6" />
          )}
        </button>
      </div>

      {/* Mobile menu */}
      <div
        id="smashlab-mobile-nav"
        aria-hidden={!mobileOpen}
        inert={!mobileOpen}
        className={cn(
          "transition-all duration-200 ease-in-out lg:hidden",
          mobileOpen ? "max-h-[70dvh] overflow-y-auto" : "max-h-0 overflow-hidden"
        )}
      >
        <div className="space-y-1 px-4 pb-4">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="block rounded-md px-3 py-2 text-base font-medium text-[var(--foreground-muted)] transition-colors hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
              onClick={() => setMobileOpen(false)}
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>
    </nav>
  )
}
