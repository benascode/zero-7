import { useSyncExternalStore } from 'react';

/**
 * A new version of the till waits (vite-plugin-pwa, registerType prompt). It is taken only
 * between sales: in this tab by "Neu laden"; in another tab of the till, whose staff took it,
 * the new service worker is active already and this tab only shows "Neu laden" again.
 */
let activate: (() => Promise<void>) | null = null;
let requestedHere = false;
// The till tells whether it is between sales (no cart, no payment, no dialog).
let idle: () => boolean = () => false;
let activeElsewhere = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Called by the service worker registration when a new version is ready. */
export function updateReady(apply: () => Promise<void>) {
  activate = apply;
  notify();
}

/** Set by the till: true while no sale, payment or dialog is open. */
export function setIdleCheck(check: () => boolean) {
  idle = check;
}

/** The new version controls the page now: reload here only if this tab asked and is still idle. */
export function updateActivated() {
  const asked = requestedHere;
  requestedHere = false; // one request, one activation
  if (asked && idle()) window.location.reload();
  else {
    activeElsewhere = true;
    notify();
  }
}

/** Takes the new version (only called between sales). */
export function applyUpdate() {
  if (activeElsewhere) return window.location.reload();
  requestedHere = true;
  void activate?.();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** True once a new version is ready. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(subscribe, () => activate !== null || activeElsewhere);
}
