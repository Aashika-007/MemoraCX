import {
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { motion, useReducedMotion, useSpring } from 'framer-motion';

interface TiltGlassCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  className?: string;
  elevated?: boolean;
  maxTilt?: number;
  interactive?: boolean;
}

/**
 * Layered frosted glass panel with:
 * - backdrop-filter blur(18px) & razor-thin 1px specular border
 * - top-edge rim highlight
 * - cursor-tracked border spotlight & subtle glass sheen (CSS vars, zero rerenders)
 * - clamped 3D perspective tilt (GPU-composited transform)
 */
export function TiltGlassCard({
  children,
  className = '',
  elevated = false,
  maxTilt = 4.2,
  interactive = true,
  onClick,
  ...rest
}: TiltGlassCardProps) {
  const prefersReduced = useReducedMotion();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    if (!el || prefersReduced || !interactive) return;
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    el.style.setProperty('--mx', `${px}px`);
    el.style.setProperty('--my', `${py}px`);
    el.style.setProperty('--spot-opacity', '1');

    const nx = (px / Math.max(rect.width, 1) - 0.5) * 2;
    const ny = (py / Math.max(rect.height, 1) - 0.5) * 2;
    const rx = -ny * maxTilt;
    const ry = nx * maxTilt;
    el.style.transform = `perspective(960px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateZ(0)`;
    el.style.setProperty('--px', `${(nx * 5).toFixed(2)}px`);
    el.style.setProperty('--py', `${(ny * 4).toFixed(2)}px`);
  };

  const handlePointerEnter = () => {
    setHovered(true);
  };

  const handlePointerLeave = () => {
    setHovered(false);
    const el = cardRef.current;
    if (!el) return;
    el.style.setProperty('--spot-opacity', '0');
    el.style.transform = 'perspective(960px) rotateX(0deg) rotateY(0deg) translateZ(0)';
    el.style.setProperty('--px', '0px');
    el.style.setProperty('--py', '0px');
  };

  return (
    <div
      ref={cardRef}
      onPointerMove={handlePointerMove}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onClick={onClick}
      className={`${elevated ? 'glass-panel-elevated' : 'glass-panel'} rim-highlight spotlight-border rounded-2xl transition-[transform,box-shadow,border-color] duration-200 ease-out will-change-transform ${className}`}
      style={{
        transform: 'perspective(960px) rotateX(0deg) rotateY(0deg) translateZ(0)',
      }}
      data-hovered={hovered ? 'true' : 'false'}
      {...rest}
    >
      {/* Subtle inner glass sheen */}
      <div className="spotlight-sheen absolute inset-0 rounded-[inherit]" aria-hidden="true" />
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}

/**
 * Inner parallax layer inside a TiltGlassCard for subtle depth separation
 * between icons, labels, and card shell.
 */
export function DepthLayer({
  depth = 1,
  className = '',
  children,
}: {
  depth?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`transition-transform duration-200 ease-out will-change-transform ${className}`}
      style={{
        transform: `translate3d(calc(var(--px, 0px) * ${depth}), calc(var(--py, 0px) * ${depth}), 0)`,
      }}
    >
      {children}
    </div>
  );
}

interface MagneticButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  variant?: 'chrome' | 'glass' | 'ghost';
  strength?: number;
}

/**
 * Tactile magnetic button that subtly gravitates toward the pointer and
 * springs back on release. Falls back cleanly under prefers-reduced-motion.
 */
export function MagneticButton({
  children,
  className = '',
  variant = 'chrome',
  strength = 6,
  ...props
}: MagneticButtonProps) {
  const prefersReduced = useReducedMotion();
  const ref = useRef<HTMLButtonElement | null>(null);
  const x = useSpring(0, { stiffness: 320, damping: 24, mass: 0.4 });
  const y = useSpring(0, { stiffness: 320, damping: 24, mass: 0.4 });

  const handleMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (prefersReduced || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const dx = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    const dy = (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    x.set(Math.max(-1, Math.min(1, dx)) * strength);
    y.set(Math.max(-1, Math.min(1, dy)) * (strength * 0.75));
  };

  const handleLeave = () => {
    x.set(0);
    y.set(0);
  };

  const variantClasses =
    variant === 'chrome'
      ? 'chrome-surface hover:brightness-105'
      : variant === 'glass'
        ? 'glass-panel text-[#e8edf5] hover:border-white/20 hover:bg-white/[0.06]'
        : 'text-[#a3b0c4] hover:text-white hover:bg-white/[0.05]';

  return (
    <motion.button
      ref={ref}
      style={prefersReduced ? undefined : { x, y }}
      whileTap={prefersReduced ? undefined : { scale: 0.975 }}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
      className={`chrome-focus inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-xl px-4 py-2 text-sm font-medium transition-colors duration-150 ${variantClasses} ${className}`}
      {...(props as Record<string, unknown>)}
    >
      {children}
    </motion.button>
  );
}

/**
 * Scroll-linked hairline liquid-chrome progress cue at the very top of the viewport.
 */
export function ScrollProgressRail({ progress }: { progress: number }) {
  return (
    <div
      className="pointer-events-none fixed left-0 right-0 top-0 z-50 h-[2px] bg-white/[0.03]"
      aria-hidden="true"
    >
      <div
        className="h-full origin-left will-change-transform"
        style={{
          transform: `scaleX(${Math.max(0.02, Math.min(1, progress))})`,
          background:
            'linear-gradient(90deg, rgba(148,163,184,0.35) 0%, rgba(226,232,240,0.92) 60%, rgba(255,255,255,1) 100%)',
          boxShadow: '0 0 12px rgba(226,232,240,0.45)',
        }}
      />
    </div>
  );
}
