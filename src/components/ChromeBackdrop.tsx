import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';

interface NodePoint {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
}

interface ChromeBackdropProps {
  scrollOffsetRef: React.MutableRefObject<number>;
}

/**
 * Ambient liquid-chrome obsidian backdrop.
 * Combines sparse asymmetric metallic lobes, off-center frosted arcs,
 * diagonal caustic light sweeps, a cursor-lagged radial aura, low-density
 * pointer-parting canvas nodes, and anti-banding SVG grain.
 */
export function ChromeBackdrop({ scrollOffsetRef }: ChromeBackdropProps) {
  const prefersReduced = useReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const auraRef = useRef<HTMLDivElement | null>(null);
  const lobeARef = useRef<HTMLDivElement | null>(null);
  const lobeBRef = useRef<HTMLDivElement | null>(null);
  const lobeCRef = useRef<HTMLDivElement | null>(null);
  const arcsRef = useRef<SVGSVGElement | null>(null);
  const sweepRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    // Sparse, calm node population
    const nodeCount = width < 768 ? 18 : 34;
    const nodes: NodePoint[] = Array.from({ length: nodeCount }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.22,
      vy: (Math.random() - 0.5) * 0.2,
      r: 0.9 + Math.random() * 1.4,
      alpha: 0.14 + Math.random() * 0.24,
    }));

    const pointer = {
      x: width * 0.5,
      y: height * 0.35,
      tx: width * 0.5,
      ty: height * 0.35,
      active: false,
    };

    const handleMove = (e: PointerEvent) => {
      pointer.tx = e.clientX;
      pointer.ty = e.clientY;
      pointer.active = true;
    };

    const handleLeave = () => {
      pointer.active = false;
    };

    window.addEventListener('resize', resize, { passive: true });
    if (!prefersReduced) {
      window.addEventListener('pointermove', handleMove, { passive: true });
      window.addEventListener('pointerleave', handleLeave, { passive: true });
    }

    let rafId = 0;

    const drawStatic = () => {
      ctx.clearRect(0, 0, width, height);
      for (const n of nodes) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(214, 224, 238, ${n.alpha * 0.8})`;
        ctx.fill();
      }
    };

    if (prefersReduced) {
      drawStatic();
      return () => {
        window.removeEventListener('resize', resize);
      };
    }

    const tick = () => {
      // Smooth cursor lag for aura & parallax
      pointer.x += (pointer.tx - pointer.x) * 0.065;
      pointer.y += (pointer.ty - pointer.y) * 0.065;

      const nx = (pointer.x / Math.max(width, 1) - 0.5) * 2;
      const ny = (pointer.y / Math.max(height, 1) - 0.5) * 2;
      const sy = scrollOffsetRef.current;

      // Cursor-lagged radial aura
      if (auraRef.current) {
        auraRef.current.style.transform = `translate3d(${pointer.x - 380}px, ${pointer.y - 380}px, 0)`;
      }

      // Slow asymmetric parallax for liquid-chrome lobes & arcs
      if (lobeARef.current) {
        lobeARef.current.style.transform = `translate3d(${nx * -22}px, ${ny * -14 - sy * 0.08}px, 0) rotate(-14deg)`;
      }
      if (lobeBRef.current) {
        lobeBRef.current.style.transform = `translate3d(${nx * 28}px, ${ny * 18 - sy * 0.14}px, 0) rotate(22deg)`;
      }
      if (lobeCRef.current) {
        lobeCRef.current.style.transform = `translate3d(${nx * -16}px, ${ny * 20 - sy * 0.05}px, 0)`;
      }
      if (arcsRef.current) {
        arcsRef.current.style.transform = `translate3d(${nx * 14}px, ${ny * 10 - sy * 0.06}px, 0)`;
      }
      if (sweepRef.current) {
        sweepRef.current.style.transform = `translate3d(${nx * 18}px, ${-sy * 0.04}px, 0) rotate(-12deg)`;
      }

      // Render sparse drifting nodes that gently part around the pointer
      ctx.clearRect(0, 0, width, height);
      const repelRadius = 155;

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        n.x += n.vx;
        n.y += n.vy;

        if (pointer.active) {
          const dx = n.x - pointer.tx;
          const dy = n.y - pointer.ty;
          const dist = Math.hypot(dx, dy);
          if (dist < repelRadius && dist > 0.1) {
            const force = ((repelRadius - dist) / repelRadius) * 0.42;
            n.x += (dx / dist) * force;
            n.y += (dy / dist) * force;
          }
        }

        if (n.x < -20) n.x = width + 20;
        if (n.x > width + 20) n.x = -20;
        if (n.y < -20) n.y = height + 20;
        if (n.y > height + 20) n.y = -20;

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(220, 228, 240, ${n.alpha})`;
        ctx.fill();

        // Extremely faint proximity hairlines
        for (let j = i + 1; j < nodes.length; j++) {
          const m = nodes[j];
          const d = Math.hypot(n.x - m.x, n.y - m.y);
          if (d < 138) {
            const lineAlpha = (1 - d / 138) * 0.065;
            ctx.beginPath();
            ctx.moveTo(n.x, n.y);
            ctx.lineTo(m.x, m.y);
            ctx.strokeStyle = `rgba(203, 213, 225, ${lineAlpha})`;
            ctx.lineWidth = 0.7;
            ctx.stroke();
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerleave', handleLeave);
    };
  }, [prefersReduced, scrollOffsetRef]);

  return (
    <div
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden obsidian-canvas"
      aria-hidden="true"
    >
      {/* Subtle architectural coordinate grid */}
      <div className="absolute inset-0 obsidian-grid" />

      {/* Oversized asymmetric liquid-chrome metallic lobe A (top-left) */}
      <div
        ref={lobeARef}
        className="absolute -left-[18vw] -top-[22vh] h-[68vh] w-[58vw] rounded-[46%_54%_62%_38%/48%_42%_58%_52%] blur-[92px] will-change-transform"
        style={{
          background:
            'radial-gradient(ellipse at 38% 42%, rgba(214,224,238,0.14) 0%, rgba(112,126,148,0.08) 38%, rgba(20,24,36,0.02) 70%, transparent 100%)',
        }}
      />

      {/* Oversized asymmetric liquid-chrome metallic lobe B (mid-right) */}
      <div
        ref={lobeBRef}
        className="absolute -right-[16vw] top-[18vh] h-[64vh] w-[52vw] rounded-[60%_40%_44%_56%/54%_60%_40%_46%] blur-[108px] will-change-transform"
        style={{
          background:
            'conic-gradient(from 195deg at 52% 48%, rgba(182,196,216,0.11), rgba(92,106,128,0.03), rgba(154,168,196,0.09), rgba(22,26,38,0.02), rgba(182,196,216,0.11))',
        }}
      />

      {/* Sparse lower-left obsidian metallic lobe C for glass refraction */}
      <div
        ref={lobeCRef}
        className="absolute -bottom-[24vh] left-[18vw] h-[54vh] w-[46vw] rounded-[42%_58%_50%_50%/60%_40%_60%_40%] blur-[100px] will-change-transform"
        style={{
          background:
            'radial-gradient(circle at 46% 52%, rgba(190,202,222,0.095) 0%, rgba(110,120,145,0.04) 44%, transparent 74%)',
        }}
      />

      {/* Diagonal faint caustic light band with whisper-subtle dispersion */}
      <div
        ref={sweepRef}
        className="absolute -left-[25vw] top-[10vh] h-[85vh] w-[150vw] caustic-sweep will-change-transform"
      />

      {/* Off-center frosted liquid-chrome arcs tucked behind the card deck */}
      <svg
        ref={arcsRef}
        className="absolute inset-0 h-full w-full will-change-transform"
        viewBox="0 0 1440 900"
        fill="none"
        preserveAspectRatio="xMidYMid slice"
      >
        <defs>
          <linearGradient id="arcChrome1" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="rgba(241,245,249,0)" />
            <stop offset="32%" stopColor="rgba(226,232,240,0.16)" />
            <stop offset="56%" stopColor="rgba(148,163,184,0.07)" />
            <stop offset="100%" stopColor="rgba(226,232,240,0)" />
          </linearGradient>
          <linearGradient id="arcChrome2" x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="rgba(241,245,249,0)" />
            <stop offset="48%" stopColor="rgba(203,213,225,0.12)" />
            <stop offset="76%" stopColor="rgba(186,198,220,0.05)" />
            <stop offset="100%" stopColor="rgba(226,232,240,0)" />
          </linearGradient>
          <linearGradient id="arcChromeRibbon" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="rgba(180,194,214,0)" />
            <stop offset="50%" stopColor="rgba(218,226,238,0.055)" />
            <stop offset="100%" stopColor="rgba(180,194,214,0)" />
          </linearGradient>
        </defs>

        {/* Primary asymmetric outer arc */}
        <path
          d="M -120 680 C 260 440, 620 140, 1220 -60"
          stroke="url(#arcChrome1)"
          strokeWidth="1.25"
        />
        {/* Frosted thick ribbon arc behind right column */}
        <ellipse
          cx="1190"
          cy="290"
          rx="420"
          ry="210"
          transform="rotate(-24 1190 290)"
          stroke="url(#arcChromeRibbon)"
          strokeWidth="28"
        />
        <ellipse
          cx="1190"
          cy="290"
          rx="420"
          ry="210"
          transform="rotate(-24 1190 290)"
          stroke="url(#arcChrome2)"
          strokeWidth="1"
        />
        {/* Secondary lower off-center arc */}
        <path
          d="M 180 980 C 560 760, 1020 620, 1580 510"
          stroke="url(#arcChrome2)"
          strokeWidth="1"
        />
      </svg>

      {/* Cursor-lagged radial aura */}
      {!prefersReduced && (
        <div
          ref={auraRef}
          className="absolute left-0 top-0 h-[760px] w-[760px] rounded-full will-change-transform"
          style={{
            background:
              'radial-gradient(circle, rgba(214,224,238,0.072) 0%, rgba(132,148,176,0.028) 38%, transparent 68%)',
          }}
        />
      )}

      {/* Low-density drifting nodes canvas */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />

      {/* Anti-banding subtle noise grain */}
      <div className="noise-grain absolute inset-0" />
    </div>
  );
}
