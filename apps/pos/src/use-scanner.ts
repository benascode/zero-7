import { useEffect, useRef } from 'react';
import { emptyBuffer, feed } from './scanner';

/**
 * Lauscht global auf Handscanner-Eingaben. Kein Fokus und kein Klick nötig.
 * `enabled = false` schaltet das Lauschen ab, z. B. in einer ausgeblendeten Ansicht.
 */
export function useScanner(onScan: (code: string) => void, enabled = true) {
  const handler = useRef(onScan);
  handler.current = onScan;

  useEffect(() => {
    if (!enabled) return;
    let buffer = emptyBuffer();
    const onKey = (e: KeyboardEvent) => {
      // Eingaben in Formularfeldern nicht abfangen
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const result = feed(buffer, e.key, e.timeStamp);
      buffer = result.buffer;
      if (result.code) {
        e.preventDefault();
        handler.current(result.code);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
