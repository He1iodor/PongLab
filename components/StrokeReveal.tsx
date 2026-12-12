/* Adapted from React Bits Stroke Text: https://reactbits.dev/text-animations/stroke-text */
"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

type StrokeRevealProps = {
  text: string;
  className?: string;
  delay?: number;
  fillColor?: string;
  strokeColor?: string;
};

export default function StrokeReveal({
  text,
  className = "",
  delay = 0,
  fillColor = "#F0EEE5",
  strokeColor = "#D7C268",
}: StrokeRevealProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setActive(true);
      return;
    }

    if (typeof IntersectionObserver === "undefined") {
      setActive(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setActive(true);
          observer.disconnect();
        }
      },
      { threshold: 0.2, rootMargin: "0px 0px -6% 0px" },
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const style = {
    "--stroke-fill": fillColor,
    "--stroke-outline": strokeColor,
    "--stroke-delay": `${delay}s`,
  } as CSSProperties;

  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-stroke-text={text}
      className={["stroke-reveal", active && "is-active", className].filter(Boolean).join(" ")}
      style={style}
    >
      {text}
    </span>
  );
}
