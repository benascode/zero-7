import type { ReactNode } from 'react';
import type { Category } from '@/lib/catalog';

/**
 * Own drawings per article type, shown while a product has no photo yet. Inline SVG in the
 * shop's colours (no asset request, no third-party artwork).
 */
export function Illustration({
  category,
  className = '',
}: {
  category: Category | null;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 160 200"
      aria-hidden
      focusable="false"
      className={`fill-none stroke-ink [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:3] ${className}`}
    >
      {DRAWINGS[category ?? 'other']}
    </svg>
  );
}

const DRAWINGS: Record<Category | 'other', ReactNode> = {
  // Bodysuit with snaps
  baby: (
    <>
      <path
        className="fill-sage"
        d="M62 52 L48 58 L36 80 L50 88 L58 78 L58 126 Q58 140 70 144 L74 158 L86 158 L90 144 Q102 140 102 126 L102 78 L110 88 L124 80 L112 58 L98 52 Q80 68 62 52 Z"
      />
      <circle className="fill-cream" cx="76" cy="151" r="2.5" />
      <circle className="fill-cream" cx="84" cy="151" r="2.5" />
      <path d="M70 100 Q80 108 90 100" />
    </>
  ),
  // Striped T-shirt
  kids: (
    <>
      <path
        className="fill-accent"
        d="M60 50 L36 62 L44 86 L56 80 L56 150 L104 150 L104 80 L116 86 L124 62 L100 50 Q80 66 60 50 Z"
      />
      <path className="stroke-cream" d="M57 100 H103 M57 118 H103" />
    </>
  ),
  // Sneaker, side view
  shoes: (
    <>
      <path
        className="fill-accent"
        d="M32 136 L32 104 Q32 94 42 94 L64 94 L86 116 L118 122 Q130 124 130 134 L130 136 Z"
      />
      <rect className="fill-cream" x="28" y="136" width="106" height="12" rx="6" />
      <path className="stroke-cream" d="M60 104 L52 112 M68 110 L60 118 M76 116 L68 124" />
    </>
  ),
  // Stacked wooden blocks
  toys: (
    <>
      <rect className="fill-accent" x="38" y="112" width="38" height="38" rx="4" />
      <rect className="fill-sage" x="84" y="112" width="38" height="38" rx="4" />
      <rect className="fill-cream" x="61" y="68" width="38" height="38" rx="4" />
      <circle cx="57" cy="131" r="8" />
      <path d="M93 142 L103 122 L113 142 Z" />
      <path d="M72 79 H88 V95 H72 Z" />
    </>
  ),
  // Pram with hood
  strollers: (
    <>
      <path className="fill-sage" d="M40 92 L120 92 Q120 132 80 132 Q40 132 40 92 Z" />
      <path className="fill-accent" d="M40 92 A40 40 0 0 1 80 52 L80 92 Z" />
      <path d="M120 92 L136 62 L148 62 M62 132 L56 146 M98 132 L104 146" />
      <circle className="fill-cream" cx="56" cy="152" r="10" />
      <circle className="fill-cream" cx="104" cy="152" r="10" />
    </>
  ),
  // Hanger: anything else
  other: (
    <>
      <path d="M72 70 A8 8 0 1 1 82 78 L82 86 L130 122 Q134 128 126 128 L34 128 Q26 128 30 122 L78 86" />
      <path className="stroke-sage" d="M44 140 H116" />
    </>
  ),
};
