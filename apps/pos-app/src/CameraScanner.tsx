import { useEffect, useRef, useState } from 'react';
import { useI18n, type MessageKey } from './i18n';
import { createReader, readFrame, sendScan } from './camera';

/**
 * Full-screen camera view. Every accepted code goes to the visible view like a hand scan;
 * the camera stays open for the next article (stocktake, labels) until it is closed.
 */
export function CameraScanner({ onClose }: { onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const { t } = useI18n();
  const [status, setStatus] = useState<MessageKey>('Kamera wird gestartet …');
  const [lastCode, setLastCode] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Map<string, number>();

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
          audio: false,
        });
        // Closed while the permission prompt was open: release the camera at once.
        if (stopped || !video.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        video.current.srcObject = stream;
        await video.current.play();
        const reader = await createReader();
        if (stopped) return;
        setStatus('Strichcode ins Bild halten');
        const tick = async () => {
          if (stopped || !video.current) return;
          try {
            if (video.current.readyState >= 2) {
              const codes = await reader.detect(video.current);
              if (stopped) return;
              const accepted = readFrame(
                seen,
                codes.map((c) => c.rawValue),
                performance.now(),
              );
              if (accepted) {
                navigator.vibrate?.(60);
                setLastCode(accepted);
                sendScan(accepted);
              }
            }
          } catch {
            // A single frame that cannot be read: try the next one.
          }
          timer = setTimeout(() => void tick(), 120);
        };
        void tick();
      } catch (failure) {
        // Started but not usable (playback, decoder): release the camera right away.
        stream?.getTracks().forEach((t) => t.stop());
        if (video.current) video.current.srcObject = null;
        const denied = failure instanceof DOMException && failure.name === 'NotAllowedError';
        setStatus(
          denied
            ? 'Kein Zugriff auf die Kamera: in den Browser-Einstellungen erlauben'
            : 'Kamera nicht verfügbar',
        );
      }
    }
    void start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('Mit der Kamera scannen')}
      className="fixed inset-0 z-50 flex flex-col bg-ink text-cream"
    >
      <video ref={video} muted playsInline className="min-h-0 flex-1 object-cover" />
      <div className="space-y-3 p-4">
        <p role="status" aria-live="polite" className="text-center">
          {lastCode ? t('Gescannt: {code}', { code: lastCode }) : t(status)}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="min-h-14 w-full rounded-2xl bg-cream text-lg font-medium text-ink"
        >
          {t('Fertig')}
        </button>
      </div>
    </div>
  );
}
