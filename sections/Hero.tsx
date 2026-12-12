"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
import { useRef, useState, type PointerEvent } from "react";
import Counter from "@/components/Counter";
import FloatingParticles from "@/components/FloatingParticles";
import HowItWorksModal from "@/components/HowItWorksModal";

const stats = [
  { end: 1000, label: "тренировок" },
  { end: 1500, label: "ударов" },
  { value: "24/7", label: "доступ" },
];

export default function Hero() {
  const heroRef = useRef<HTMLElement | null>(null);
  const [howItWorksOpen, setHowItWorksOpen] = useState(false);
  const prefersReducedMotion = useReducedMotion() ?? false;
  const pointerX = useMotionValue(0);
  const smoothPointerX = useSpring(pointerX, {
    stiffness: 80,
    damping: 22,
    mass: 0.45,
  });
  const imageX = useTransform(smoothPointerX, [-1, 1], [-9, 9]);
  const imageRotate = useTransform(smoothPointerX, [-1, 1], [0.35, -0.35]);
  const { scrollYProgress } = useScroll({
    target: heroRef,
    offset: ["start start", "end start"],
  });
  const imageY = useTransform(scrollYProgress, [0, 1], [0, 34]);
  const robotX = useTransform(smoothPointerX, [-1, 1], [7, -7]);
  const robotY = useTransform(scrollYProgress, [0, 1], [0, -18]);

  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    if (prefersReducedMotion || event.pointerType !== "mouse") return;

    const bounds = event.currentTarget.getBoundingClientRect();
    pointerX.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1);
  };

  const resetPointer = () => pointerX.set(0);

  return (
    <>
      <section
        ref={heroRef}
        onPointerMove={handlePointerMove}
        onPointerLeave={resetPointer}
        className="studio-hero"
        aria-labelledby="studio-hero-title"
      >
        <div className="studio-hero__atmosphere" aria-hidden="true" />
        <div className="studio-hero__stars" aria-hidden="true">
          <FloatingParticles />
        </div>

        <div className="studio-hero__layout">
          <div className="studio-hero__copy">
            <div className="studio-hero__eyebrow studio-enter studio-enter--1">
              <span className="studio-hero__eyebrow-dot" aria-hidden="true" />
              Настольный теннис с роботом-тренажёром
            </div>

            <h1 id="studio-hero-title" className="studio-hero__title">
              <span className="studio-hero__title-line studio-hero__title-line--1">Тренируйся</span>
              <span className="studio-hero__title-line studio-hero__title-line--2">умнее.</span>
              <span className="studio-hero__title-line studio-hero__title-line--3 studio-hero__title-accent">Играй сильнее.</span>
            </h1>

            <p className="studio-hero__description studio-enter studio-enter--3">
              Персональные тренировки с роботизированной подачей, аналитикой и тысячами качественных повторений.
            </p>

            <div className="studio-hero__actions studio-enter studio-enter--4">
              <Link href="/booking" className="studio-button studio-button--primary">
                <span>Записаться</span>
                <ArrowUpRight size={18} strokeWidth={1.8} aria-hidden="true" />
              </Link>
              <button
                type="button"
                onClick={() => setHowItWorksOpen(true)}
                className="studio-button studio-button--quiet"
              >
                <span>Узнать больше</span>
                <ArrowDownRight size={18} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          </div>

          <motion.figure
            className="studio-hero__visual"
            initial={prefersReducedMotion ? false : { opacity: 1, scale: 0.985 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: prefersReducedMotion ? 0 : 1.05, ease: [0.22, 1, 0.36, 1], delay: prefersReducedMotion ? 0 : 0.12 }}
            aria-label="Визуализация студии PongLab с теннисным столом и роботом-тренажёром"
          >
            <motion.div
              className="studio-hero__image-motion"
              style={{
                x: prefersReducedMotion ? 0 : imageX,
                y: prefersReducedMotion ? 0 : imageY,
                rotateY: prefersReducedMotion ? 0 : imageRotate,
              }}
            >
              <Image
                src="/why-ponglab/ponglab-studio-hero.png"
                alt="Теннисный стол и робот-тренажёр в тёмной студии"
                fill
                priority
                sizes="(max-width: 760px) 100vw, 58vw"
                className="studio-hero__image"
              />
            </motion.div>
            <div className="studio-hero__image-shade" aria-hidden="true" />
            <div className="studio-hero__orbit-system" aria-hidden="true">
              <div className="studio-hero__orbit-halo" />
              <div className="studio-hero__orbit studio-hero__orbit--outer" />
              <div className="studio-hero__orbit studio-hero__orbit--inner" />
            </div>
            <motion.div
              className="studio-hero__robot-enter"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 58, scale: 0.88, filter: "blur(10px)" }}
              animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
              transition={{ duration: prefersReducedMotion ? 0 : 1.2, ease: [0.16, 1, 0.3, 1], delay: prefersReducedMotion ? 0 : 0.28 }}
              style={{ x: prefersReducedMotion ? 0 : robotX, y: prefersReducedMotion ? 0 : robotY }}
            >
              <div className="studio-hero__robot-float">
                <Image
                  src="/bot.png"
                  alt="Робот-тренажёр PongLab"
                  width={520}
                  height={520}
                  priority
                  className="studio-hero__robot-image"
                />
              </div>
            </motion.div>
            <div className="studio-hero__visual-topline" aria-hidden="true" />
            <figcaption className="studio-hero__visual-caption">
              <span className="studio-hero__visual-index">PL / 01</span>
              <span>Робот-тренажёр PongLab</span>
            </figcaption>
          </motion.figure>

          <div className="studio-hero__stats" aria-label="Возможности PongLab">
            {stats.map((stat, index) => (
              <motion.div
                className="studio-hero__stat"
                key={stat.label}
                initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.76, y: 18, rotateX: 12 }}
                animate={{ opacity: 1, scale: 1, y: 0, rotateX: 0 }}
                transition={prefersReducedMotion
                  ? { duration: 0 }
                  : { type: "spring", stiffness: 260, damping: 18, mass: 0.72, delay: 0.82 + index * 0.12 }}
                style={{ transformPerspective: 650, transformOrigin: "center bottom" }}
              >
                <span className="studio-hero__stat-index">0{index + 1}</span>
                <span className="studio-hero__stat-value">
                  {typeof stat.end === "number" ? <Counter end={stat.end} /> : stat.value}
                  {typeof stat.end === "number" ? "+" : ""}
                </span>
                <span className="studio-hero__stat-label">{stat.label}</span>
              </motion.div>
            ))}
          </div>

          <div className="studio-hero__scroll-mark" aria-hidden="true">
            <span />
            <ArrowDownRight size={16} strokeWidth={1.4} />
          </div>
        </div>
      </section>

      <HowItWorksModal
        open={howItWorksOpen}
        onClose={() => setHowItWorksOpen(false)}
      />
    </>
  );
}
