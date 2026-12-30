import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import styles from "./Bebert.module.css";
import { bebertVariant, type BebertExpression } from "./variant";

// Ink is currentColor, the slit and the sheet the page background: light and dark themes without a prop.
const SIGNAL = "#FFC93C";
const PAPER = "var(--background)";

const EXPRESSIONS: BebertExpression[] = ["idle", "waving", "thinking", "reading", "happy", "shrug"];

function arm(d: string, cx: number, cy: number) {
  return (
    <>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={5} strokeLinecap="round" />
      <circle cx={cx} cy={cy} r={4.5} fill="currentColor" />
    </>
  );
}

const leftDown = arm("M34 70 Q23 72 21 83", 21, 86);
const rightDown = arm("M88 70 Q99 72 100 83", 100, 86);
const rightUp = arm("M88 66 Q100 60 102 48", 102, 44);

function roundEyes(x: number, y: number, r: number, className?: string) {
  return (
    <g className={className} fill={SIGNAL}>
      <circle cx={x} cy={y} r={r} />
      <circle cx={x + 16} cy={y} r={r} />
    </g>
  );
}

const slit = <rect x={49} y={72.5} width={18} height={5} rx={2.5} fill={PAPER} />;
const smile = <path d="M50 73 Q58 80 66 73" fill="none" stroke={PAPER} strokeWidth={3.5} strokeLinecap="round" />;

// Arms and props, behind the body: only drawn with the arms.
const LIMBS: Record<BebertExpression, ReactNode> = {
  idle: <>{leftDown}{rightDown}</>,
  waving: (
    <>
      {leftDown}
      <g className={styles.wave}>{rightUp}</g>
      <path className={styles.sparks} d="M107 36 L111 32 M110 43 L116 42" fill="none" stroke={SIGNAL} strokeWidth={3} strokeLinecap="round" />
    </>
  ),
  thinking: (
    <>
      {leftDown}
      {rightDown}
      <g className={styles.bubbles} fill="currentColor">
        <circle cx={92} cy={20} r={2.5} />
        <circle cx={100} cy={14} r={3} />
        <circle cx={109} cy={7} r={3.5} />
      </g>
    </>
  ),
  reading: (
    <>
      {leftDown}
      <path d="M88 74 Q94 77 95 80" fill="none" stroke="currentColor" strokeWidth={5} strokeLinecap="round" />
      <rect x={93} y={66} width={20} height={26} rx={3} fill={PAPER} stroke="currentColor" strokeWidth={3} />
      <path d="M98 74 H108 M98 79 H108 M98 84 H104" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </>
  ),
  happy: <>{arm("M34 66 Q22 60 20 48", 20, 44)}{rightUp}</>,
  shrug: (
    <g className={styles.shrug}>
      {arm("M34 69 Q23 67 19 59", 18, 55)}
      {arm("M88 69 Q99 67 103 59", 104, 55)}
    </g>
  ),
};

// Eyes and mouth, over the head and the body.
const FACES: Record<BebertExpression, ReactNode> = {
  idle: <>{roundEyes(53, 38, 5.5, styles.blink)}{slit}</>,
  waving: <>{roundEyes(53, 38, 5.5, styles.blink)}{smile}</>,
  thinking: <>{roundEyes(57, 34, 5, styles.drift)}{slit}</>,
  reading: <>{roundEyes(58, 42, 5, styles.scan)}{slit}</>,
  happy: (
    <>
      <path d="M48 41 Q53 33 58 41 M64 41 Q69 33 74 41" fill="none" stroke={SIGNAL} strokeWidth={4.5} strokeLinecap="round" />
      {smile}
    </>
  ),
  shrug: (
    <>
      <path className={styles.shrug} d="M48 39 H58 M64 39 H74" fill="none" stroke={SIGNAL} strokeWidth={4.5} strokeLinecap="round" />
      {slit}
    </>
  ),
};

type Props = {
  expression?: BebertExpression;
  size?: number;
  animated?: boolean;
  className?: string;
  title?: string;
};

/**
 * Bebert, the robot of the logo, with his expressions. Every pose is drawn and the shown one fades in: a change of
 * expression is a cross-fade. Without arms under 48 px, only the eyes and the body under 20 px.
 */
export function Bebert({ expression = "idle", size = 64, animated = true, className, title }: Props) {
  const variant = bebertVariant(size);
  const poses = (parts: Record<BebertExpression, ReactNode>) =>
    EXPRESSIONS.map((name) => (
      <g key={name} className={cn(styles.pose, name === expression && styles.on)}>
        {parts[name]}
      </g>
    ));

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={cn(styles.root, animated && styles.animated, className)}
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}
    >
      {variant === "tiny" ? (
        <>
          <circle cx={40} cy={44} r={20} fill={SIGNAL} />
          <circle cx={82} cy={44} r={20} fill={SIGNAL} />
          <rect x={22} y={76} width={78} height={30} rx={12} fill="currentColor" />
        </>
      ) : (
        <g className={cn(styles.figure, styles[expression])}>
          {variant === "full" && poses(LIMBS)}
          {variant === "full" ? (
            <>
              <path d="M50 92 V101 M66 92 V101" fill="none" stroke="currentColor" strokeWidth={5} strokeLinecap="round" />
              <rect x={43} y={100} width={12} height={6} rx={3} fill="currentColor" />
              <rect x={62} y={100} width={12} height={6} rx={3} fill="currentColor" />
            </>
          ) : (
            <path d="M50 92 V104 M66 92 V104" fill="none" stroke="currentColor" strokeWidth={6} strokeLinecap="round" />
          )}
          <path d="M40 24 H72 A14 14 0 0 1 72 52 H36 V28 A4 4 0 0 1 40 24 Z" fill="none" stroke="currentColor" strokeWidth={6} strokeLinejoin="round" />
          <path d="M39 58 H72 A17 17 0 0 1 72 92 H39 A6 6 0 0 1 33 86 V64 A6 6 0 0 1 39 58 Z" fill="currentColor" />
          {poses(FACES)}
        </g>
      )}
    </svg>
  );
}
