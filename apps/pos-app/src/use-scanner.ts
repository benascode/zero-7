import { useEffect, useRef } from 'react';
import { SCAN_EVENT } from './camera';
import { emptyBuffer, feed } from './scanner';

/**
 * Listens globally for hand scanner input and camera reads. No focus or click needed.
 * `enabled = false` turns listening off, e.g. in a hidden view.
 */
export function useScanner(onScan: (code: string) => void, enabled = true) {
  const handler = useRef(onScan);
  handler.current = onScan;

  useEffect(() => {
    if (!enabled) return;
    let buffer = emptyBuffer();
    const onKey = (e: KeyboardEvent) => {
      // Do not capture input in form fields
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const result = feed(buffer, e.key, e.timeStamp);
      buffer = result.buffer;
      if (result.code) {
        e.preventDefault();
        handler.current(result.code);
      }
    };
    const onCamera = (e: Event) => handler.current((e as CustomEvent<string>).detail);
    window.addEventListener('keydown', onKey);
    window.addEventListener(SCAN_EVENT, onCamera);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(SCAN_EVENT, onCamera);
    };
  }, [enabled]);
}
