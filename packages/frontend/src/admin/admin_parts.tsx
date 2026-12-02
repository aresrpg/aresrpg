// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The admin page's shared pieces: its panel box, its copy reader and one labelled figure.

export const PANEL = 'border border-border bg-surface/96 shadow-[0_18px_50px_rgba(0,0,0,0.24)]'
export const text = (copy: Readonly<Record<string, string>>, key: string, fallback: string): string =>
  copy[key] || fallback

export const Stat = ({ label, value }: Readonly<{ label: string; value: string }>) => (
  <div className="min-w-0 border-r border-border px-3 last:border-r-0">
    <span className="block truncate text-[11px] text-faint">{label}</span>
    <strong className="mt-1 block truncate text-[14px] font-medium text-text tabular-nums">{value}</strong>
  </div>
)
