"use client";

import {
  animate,
  motion,
  useInView,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "framer-motion";
import { useEffect, useRef } from "react";

interface CounterProps {
  end: number;
}

export default function Counter({
  end,
}: CounterProps) {
  const counterRef = useRef<HTMLSpanElement | null>(null);
  const isInView = useInView(counterRef, { once: true, amount: 0.35 });
  const prefersReducedMotion = useReducedMotion() ?? false;
  const count = useMotionValue(0);
  const roundedCount = useTransform(count, (value) => Math.round(value));

  useEffect(() => {
    if (!isInView) return;

    if (prefersReducedMotion) {
      count.set(end);
      return;
    }

    const controls = animate(count, end, {
      duration: 1.8,
      delay: 0.12,
      ease: [0.22, 1, 0.36, 1],
    });

    return () => controls.stop();
  }, [count, end, isInView, prefersReducedMotion]);

  return (
    <motion.span ref={counterRef}>
      {roundedCount}
    </motion.span>
  );
}
