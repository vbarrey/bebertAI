"use client";

import { useEffect, useRef } from "react";
import { animate, motion, type AnimationPlaybackControls, useInView, useMotionValue, useReducedMotion, useSpring, type TargetAndTransition, type Transition } from "motion/react";

import { bebertVariant, nextBlink, type BebertExpression } from "./variant";

// Ink is currentColor, the slit and the sheet the page background: light and dark themes without a prop.
const SIGNAL = "#FFC93C";
const PAPER = "var(--background)";

type Arm = { d: string; hand: [number, number]; r: number };
// A stroke with round caps: a dot when its length is nil, so round eyes, laughing arcs and flat eyes morph into
// each other, and the slit into the smile.
type Stroke = { d: string; width: number };

const arm = (d: string, cx: number, cy: number, r = 4.5): Arm => ({ d, hand: [cx, cy], r });
const dot = (x: number, y: number, r: number): Stroke => ({ d: `M${x} ${y} Q${x} ${y} ${x + 0.01} ${y}`, width: 2 * r });
const line = (d: string, width: number): Stroke => ({ d, width });

const LEFT_DOWN = arm("M34 70 Q23 72 21 83", 21, 86);
const RIGHT_DOWN = arm("M88 70 Q99 72 100 83", 100, 86);
const RIGHT_UP = arm("M88 66 Q100 60 102 48", 102, 44);
const SLIT = line("M51.5 75 Q58 75 64.5 75", 5);
const SMILE = line("M50 73 Q58 80 66 73", 3.5);
const ROUND_EYES = [dot(53, 38, 5.5), dot(69, 38, 5.5)];

const POSES: Record<BebertExpression, { left: Arm; right: Arm; eyes: Stroke[]; mouth: Stroke }> = {
  idle: { left: LEFT_DOWN, right: RIGHT_DOWN, eyes: ROUND_EYES, mouth: SLIT },
  waving: { left: LEFT_DOWN, right: RIGHT_UP, eyes: ROUND_EYES, mouth: SMILE },
  thinking: { left: LEFT_DOWN, right: RIGHT_DOWN, eyes: [dot(57, 34, 5), dot(73, 34, 5)], mouth: SLIT },
  // The hand behind the sheet it holds.
  reading: { left: LEFT_DOWN, right: arm("M88 74 Q94 77 95 80", 95, 80, 0), eyes: [dot(58, 42, 5), dot(74, 42, 5)], mouth: SLIT },
  // Placing a card among the blocks it lays out, at its right.
  layout: { left: LEFT_DOWN, right: arm("M88 68 Q97 63 99 58", 100, 56), eyes: [dot(59, 40, 5), dot(75, 40, 5)], mouth: SLIT },
  // A longer search: the hand on the head, gears turning above it.
  deep: { left: LEFT_DOWN, right: arm("M88 66 Q100 62 97 52", 96, 50), eyes: [dot(57, 34, 5), dot(73, 34, 5)], mouth: SLIT },
  happy: {
    left: arm("M34 66 Q22 60 20 48", 20, 44),
    right: RIGHT_UP,
    eyes: [line("M48 41 Q53 33 58 41", 4.5), line("M64 41 Q69 33 74 41", 4.5)],
    mouth: SMILE,
  },
  shrug: {
    left: arm("M34 69 Q23 67 19 59", 18, 55),
    right: arm("M88 69 Q99 67 103 59", 104, 55),
    eyes: [line("M48 39 Q53 39 58 39", 4.5), line("M64 39 Q69 39 74 39", 4.5)],
    mouth: SLIT,
  },
};

/** A gear of `teeth` square-ish teeth between the radii `inner` and `outer`, centred on (cx, cy). */
function gearPath(cx: number, cy: number, outer: number, inner: number, teeth: number): string {
  const step = (2 * Math.PI) / teeth;
  const point = (radius: number, angle: number) => `${(cx + radius * Math.cos(angle)).toFixed(2)} ${(cy + radius * Math.sin(angle)).toFixed(2)}`;
  const corners = Array.from({ length: teeth }, (_, index) => {
    const start = index * step;
    return [point(inner, start), point(outer, start + step * 0.1), point(outer, start + step * 0.4), point(inner, start + step * 0.5)].join(" L ");
  });
  return `M ${corners.join(" L ")} Z`;
}

const SPRING: Transition = { type: "spring", stiffness: 260, damping: 18 };
const STILL: Transition = { duration: 0 };
const loop = (duration: number, delay = 0): Transition => ({ duration, delay, repeat: Infinity, ease: "easeInOut" });

// Eyes move this far at most, in viewBox units: they stay in the head.
const GAZE = { x: 3, y: 2 };
const random = (min: number, max: number) => min + Math.random() * (max - min);

type Props = {
  expression?: BebertExpression;
  size?: number;
  animated?: boolean;
  className?: string;
  title?: string;
  // The eyes follow the mouse, or look at a point of the viewport (client px).
  lookAt?: "pointer" | { x: number; y: number } | null;
};

/**
 * Bebert, the robot of the logo, with his expressions. A change of expression springs every part from where it is to
 * its new pose, even mid-move. Without arms under 48 px, only the eyes and the body under 20 px.
 */
export function Bebert({ expression = "idle", size = 64, animated = true, className, title, lookAt = null }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const reduced = useReducedMotion();
  const live = animated && !reduced;
  const inView = useInView(ref);
  const variant = bebertVariant(size);
  const pose = POSES[expression];
  const move = live ? SPRING : STILL;

  const blink = useMotionValue(1);
  const gazeX = useSpring(0, { stiffness: 120, damping: 16 });
  const gazeY = useSpring(0, { stiffness: 120, damping: 16 });
  const blinks = expression !== "happy" && expression !== "shrug";
  // Primitives only for the effect: an object literal from the caller would rerun it on every render.
  const followsPointer = lookAt === "pointer";
  const lookX = typeof lookAt === "object" ? lookAt?.x : undefined;
  const lookY = typeof lookAt === "object" ? lookAt?.y : undefined;

  // Blinks at random, now and then twice. Effects only: the first render is the same on the server and the client.
  useEffect(() => {
    if (!live || !inView || !blinks || variant === "tiny") return;

    // Cleaned up mid-blink, the loop must not arm another timer nobody clears.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let blinking: AnimationPlaybackControls | undefined;
    const once = () => (blinking = animate(blink, [1, 0.1, 1], { duration: 0.18 }));
    const schedule = () => {
      const { delay, double } = nextBlink();

      timer = setTimeout(async () => {
        await once();
        if (double && !cancelled) await once();
        if (!cancelled) schedule();
      }, delay);
    };

    schedule();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      blinking?.stop();
      blink.set(1);
    };
  }, [live, inView, blinks, variant, blink]);

  // Where the eyes look: the pointer, a point, or, idle, somewhere now and then.
  useEffect(() => {
    const look = (x: number, y: number) => {
      gazeX.set(x);
      gazeY.set(y);
    };

    if (!live || !inView || variant === "tiny") {
      look(0, 0);
      return;
    }

    const toward = (clientX: number, clientY: number) => {
      const box = ref.current!.getBoundingClientRect();
      const dx = clientX - (box.left + (box.width * 61) / 120);
      const dy = clientY - (box.top + (box.height * 38) / 120);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, distance / 200);

      look((GAZE.x * dx * reach) / distance, (GAZE.y * dy * reach) / distance);
    };

    if (followsPointer) {
      const onMove = (event: PointerEvent) => !document.hidden && toward(event.clientX, event.clientY);
      const reset = () => look(0, 0);
      const onVisibility = () => document.hidden && reset();

      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", reset);
      document.addEventListener("visibilitychange", onVisibility);

      return () => {
        window.removeEventListener("pointermove", onMove);
        document.documentElement.removeEventListener("pointerleave", reset);
        document.removeEventListener("visibilitychange", onVisibility);
        reset();
      };
    }

    if (lookX !== undefined && lookY !== undefined) {
      toward(lookX, lookY);
      return () => look(0, 0);
    }

    if (expression !== "idle") {
      look(0, 0);
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    const wander = (away: boolean) => {
      timer = setTimeout(() => {
        look(away ? random(-GAZE.x, GAZE.x) : 0, away ? random(-GAZE.y, GAZE.y) : 0);
        wander(!away);
      }, away ? random(4000, 9000) : random(900, 1600));
    };

    wander(true);

    return () => {
      clearTimeout(timer);
      look(0, 0);
    };
  }, [live, inView, variant, followsPointer, lookX, lookY, expression, gazeX, gazeY]);

  // The whole robot, never tilted: crouches, jumps and lands, happy; sinks a little, shrugging. From and back to rest.
  const body: TargetAndTransition = !live
    ? { y: 0, scaleY: 1, transition: STILL }
    : expression === "happy"
      ? {
          // null: from where it is, mid-move.
          y: [null, 3, -9, 1, 0],
          scaleY: [null, 0.86, 1.06, 0.93, 1],
          transition: { duration: 0.9, times: [0, 0.22, 0.5, 0.78, 1], ease: "easeOut", repeat: 1, repeatDelay: 0.4 },
        }
      : expression === "shrug"
        ? { y: 0, scaleY: [null, 0.93, 1.02, 1], transition: { scaleY: { duration: 0.7 }, default: SPRING } }
        : { y: 0, scaleY: 1, transition: SPRING };

  const eyesLoop: TargetAndTransition = !live
    ? { x: 0, y: 0, transition: STILL }
    : expression === "reading"
      ? { x: [null, -5, 1, 1, 0], y: 0, transition: { x: loop(2.4), default: SPRING } }
      : expression === "thinking"
        ? { x: [null, -2, 0], y: [null, 2, 0], transition: loop(3) }
        : expression === "layout"
          ? { x: [null, 2, 0], y: [null, 1, 0], transition: loop(1.6) }
        : expression === "deep"
          ? { x: [null, 2, -1, 0], y: [null, -2, -1, 0], transition: loop(2) }
        : { x: 0, y: 0, transition: SPRING };

  const fade = live ? { duration: 0.25 } : STILL;

  return (
    <svg
      ref={ref}
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={className}
      style={{ flexShrink: 0, overflow: "visible" }}
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}
    >
      {variant === "tiny" ? (
        <>
          <circle cx={40} cy={44} r={20} fill={SIGNAL} />
          <circle cx={82} cy={44} r={20} fill={SIGNAL} />
          <rect x={22} y={76} width={78} height={30} rx={12} fill="currentColor" />
        </>
      ) : (
        <motion.g initial={{ y: 0, scaleY: 1 }} animate={body} style={{ originY: 1 }}>
          {variant === "full" && (
            <>
              {[pose.left, pose.right].map((limb, index) => (
                <motion.g
                  key={index}
                  initial={{ rotate: 0, y: 0 }}
                  // The right arm waves from the shoulder; both pop up as the shoulders shrug.
                  animate={{
                    rotate: live && index === 1 && expression === "waving" ? [null, -12, 8, 0] : 0,
                    y: live && expression === "shrug" ? [null, -3, 0] : 0,
                    transition: {
                      rotate: live && expression === "waving" ? loop(1.4) : move,
                      y: live ? { duration: 0.6 } : STILL,
                    },
                  }}
                  style={{ originX: 0, originY: 1 }}
                >
                  <motion.path
                    initial={false}
                    animate={{ d: limb.d }}
                    transition={move}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={5}
                    strokeLinecap="round"
                  />
                  <motion.circle
                    initial={false}
                    animate={{ cx: limb.hand[0], cy: limb.hand[1], r: limb.r }}
                    // A spring would take the radius under 0, which is invalid.
                    transition={live ? { default: SPRING, r: { duration: 0.2 } } : STILL}
                    fill="currentColor"
                  />
                </motion.g>
              ))}

              <motion.path
                initial={false}
                animate={{ opacity: expression === "waving" ? 1 : 0 }}
                transition={fade}
                d="M107 36 L111 32 M110 43 L116 42"
                fill="none"
                stroke={SIGNAL}
                strokeWidth={3}
                strokeLinecap="round"
              />

              <motion.g
                initial={false}
                animate={{ opacity: expression === "thinking" ? 1 : 0 }}
                transition={fade}
                fill="currentColor"
              >
                {[[92, 20, 2.5], [100, 14, 3], [109, 7, 3.5]].map(([cx, cy, r], index) => (
                  <motion.circle
                    key={cx}
                    cx={cx}
                    cy={cy}
                    r={r}
                    initial={{ opacity: 1 }}
                    animate={{ opacity: live && expression === "thinking" ? [null, 0.25, 1] : 1 }}
                    transition={live ? loop(1.8, index * 0.3) : STILL}
                  />
                ))}
              </motion.g>

              <motion.g
                initial={false}
                animate={{ opacity: expression === "reading" ? 1 : 0, scale: expression === "reading" ? 1 : 0.6 }}
                transition={live ? { opacity: fade, default: SPRING } : STILL}
              >
                <rect x={93} y={66} width={20} height={26} rx={3} fill={PAPER} stroke="currentColor" strokeWidth={3} />
                <path d="M98 74 H108 M98 79 H108 M98 84 H104" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
              </motion.g>

              {/* Two gears above the head, turning against each other; the small one yellow. */}
              <motion.g
                initial={false}
                animate={{ opacity: expression === "deep" ? 1 : 0, scale: expression === "deep" ? 1 : 0.6 }}
                transition={live ? { opacity: fade, default: SPRING } : STILL}
              >
                {[
                  { cx: 104, cy: 24, outer: 14, inner: 10.5, teeth: 9, fill: "currentColor", turn: 360, duration: 5 },
                  { cx: 90, cy: 7, outer: 9, inner: 6.5, teeth: 6, fill: SIGNAL, turn: -540, duration: 5 },
                ].map((gear) => (
                  <motion.g
                    key={gear.cx}
                    initial={{ rotate: 0 }}
                    animate={live && expression === "deep" ? { rotate: gear.turn } : { rotate: 0 }}
                    transition={live && expression === "deep" ? { duration: gear.duration, repeat: Infinity, ease: "linear" } : STILL}
                    style={{ transformBox: "fill-box", transformOrigin: "center" }}
                  >
                    <path d={gearPath(gear.cx, gear.cy, gear.outer, gear.inner, gear.teeth)} fill={gear.fill} />
                    <circle cx={gear.cx} cy={gear.cy} r={gear.inner * 0.35} fill={PAPER} />
                  </motion.g>
                ))}
              </motion.g>

              {/* Two blocks laid out, the yellow card coming down into its place over and over. */}
              <motion.g
                initial={false}
                animate={{ opacity: expression === "layout" ? 1 : 0, scale: expression === "layout" ? 1 : 0.6 }}
                transition={live ? { opacity: fade, default: SPRING } : STILL}
              >
                <rect x={93} y={72} width={22} height={9} rx={2.5} fill={PAPER} stroke="currentColor" strokeWidth={2.5} />
                <rect x={93} y={84} width={22} height={9} rx={2.5} fill={PAPER} stroke="currentColor" strokeWidth={2.5} />
                <motion.rect
                  x={93}
                  y={59}
                  width={22}
                  height={9}
                  rx={2.5}
                  fill={SIGNAL}
                  initial={{ y: 0, opacity: 1 }}
                  animate={live && expression === "layout" ? { y: [-7, 0, 0], opacity: [0, 1, 1] } : { y: 0, opacity: 1 }}
                  transition={live && expression === "layout" ? { duration: 1.6, times: [0, 0.35, 1], repeat: Infinity, ease: "easeOut" } : STILL}
                />
              </motion.g>
            </>
          )}

          {variant === "full" ? (
            <>
              <path d="M50 92 V101 M66 92 V101" fill="none" stroke="currentColor" strokeWidth={5} strokeLinecap="round" />
              <rect x={43} y={100} width={12} height={6} rx={3} fill="currentColor" />
              <rect x={62} y={100} width={12} height={6} rx={3} fill="currentColor" />
              <path d="M40 24 H72 A14 14 0 0 1 72 52 H36 V28 A4 4 0 0 1 40 24 Z" fill="none" stroke="currentColor" strokeWidth={6} strokeLinejoin="round" />
              <path d="M39 58 H72 A17 17 0 0 1 72 92 H39 A6 6 0 0 1 33 86 V64 A6 6 0 0 1 39 58 Z" fill="currentColor" />
            </>
          ) : (
            // The favicon drawing of the mockup: head filled, thicker legs, no slit.
            <>
              <path d="M50 86 V100 M66 86 V100" fill="none" stroke="currentColor" strokeWidth={9} strokeLinecap="round" />
              <path d="M40 22 H72 A15 15 0 0 1 72 52 H34 V28 A6 6 0 0 1 40 22 Z" fill="currentColor" />
              <path d="M40 56 H72 A15 15 0 0 1 72 86 H40 A6 6 0 0 1 34 80 V62 A6 6 0 0 1 40 56 Z" fill="currentColor" />
            </>
          )}

          {/* Without arms, bigger eyes (r 7 for 5.5), keeping their expression. */}
          <g transform={variant === "armless" ? "translate(61 37) scale(1.25) translate(-61 -38)" : undefined}>
            <motion.g style={{ x: gazeX, y: gazeY }}>
              <motion.g initial={{ x: 0, y: 0 }} animate={eyesLoop}>
                <motion.g style={{ scaleY: blink }}>
                  {pose.eyes.map((eye, index) => (
                    <motion.path
                      key={index}
                      initial={false}
                      animate={{ d: eye.d, strokeWidth: eye.width }}
                      transition={move}
                      fill="none"
                      stroke={SIGNAL}
                      strokeLinecap="round"
                    />
                  ))}
                </motion.g>
              </motion.g>
            </motion.g>
          </g>

          {variant === "full" && (
            <motion.path
              initial={false}
              animate={{ d: pose.mouth.d, strokeWidth: pose.mouth.width }}
              transition={move}
              fill="none"
              stroke={PAPER}
              strokeLinecap="round"
            />
          )}
        </motion.g>
      )}
    </svg>
  );
}
