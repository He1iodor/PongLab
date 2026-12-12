"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowDown, ArrowUpRight } from "lucide-react";
import { motion, useMotionValue, useReducedMotion, useScroll, useSpring, useTransform } from "framer-motion";
import { useRef, useState, type PointerEvent } from "react";
import Counter from "@/components/Counter";
import FloatingParticles from "@/components/FloatingParticles";
import HowItWorksModal from "@/components/HowItWorksModal";

const headlineLines = [
  { text: "Тренируйся", accent: false },
  { text: "умнее.", accent: false },
  { text: "Играй сильнее.", accent: true },
];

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
  const pointerY = useMotionValue(0);
  const smoothPointerX = useSpring(pointerX, { stiffness: 90, damping: 22, mass: 0.45 });
  const smoothPointerY = useSpring(pointerY, { stiffness: 90, damping: 22, mass: 0.45 });
  const robotX = useTransform(smoothPointerX, [-1, 1], [-14, 14]);
  const robotYFromPointer = useTransform(smoothPointerY, [-1, 1], [-10, 10]);
  const robotRotation = useTransform(smoothPointerX, [-1, 1], [2.5, -2.5]);
  const glowX = useTransform(smoothPointerX, [-1, 1], [-90, 90]);
  const glowY = useTransform(smoothPointerY, [-1, 1], [-55, 55]);
  const { scrollYProgress } = useScroll({
    target: heroRef,
    offset: ["start start", "end start"],
  });
  const robotParallaxY = useTransform(scrollYProgress, [0, 1], [0, 72]);

  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    if (prefersReducedMotion || event.pointerType !== "mouse") return;

    const bounds = event.currentTarget.getBoundingClientRect();
    pointerX.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1);
    pointerY.set(((event.clientY - bounds.top) / bounds.height) * 2 - 1);
  };

  const resetPointer = () => {
    pointerX.set(0);
    pointerY.set(0);
  };

  return (
    <>
      <section
        ref={heroRef}
        onPointerMove={handlePointerMove}
        onPointerLeave={resetPointer}
        className="landing-hero relative isolate flex min-h-[min(100svh,980px)] items-center overflow-hidden bg-[#080910] pb-14 pt-28 text-white sm:pt-32"
      >
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          <div className="hero-grid absolute inset-0" />
          <FloatingParticles />
          <motion.div
            className="hero-pointer-glow absolute left-[20%] top-[20%] h-[28rem] w-[28rem] rounded-full"
            style={{ x: prefersReducedMotion ? 0 : glowX, y: prefersReducedMotion ? 0 : glowY }}
          />
          <div className="hero-edge-fade absolute inset-0" />
        </div>

        <div className="relative z-10 mx-auto grid w-full max-w-[1440px] grid-cols-1 items-center gap-8 px-5 sm:px-8 lg:grid-cols-[minmax(0,0.96fr)_minmax(25rem,1.04fr)] lg:gap-6 xl:px-12">
          <div className="relative z-20 mx-auto w-full max-w-[720px] lg:mx-0">
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 1, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.55, delay: prefersReducedMotion ? 0 : 0.12 }}
              className="mb-6 inline-flex items-center gap-3 rounded-full border border-white/10 bg-white/[0.045] px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-white/65 backdrop-blur-xl sm:text-xs"
            >
              <span className="hero-live-dot h-1.5 w-1.5 rounded-full bg-[#a98aff]" />
              Настольный теннис с роботом-тренажёром
            </motion.div>

            <h1 className="hero-heading text-[clamp(2.75rem,6.1vw,5.9rem)] font-black leading-[0.91] tracking-[-0.075em]">
              <span className="sr-only">Тренируйся умнее. Играй сильнее.</span>
              <span aria-hidden="true" className="block">
                {headlineLines.map((line, lineIndex) => (
                  <span
                    key={line.text}
                    className={`block overflow-hidden whitespace-nowrap pb-[0.08em] ${line.accent ? "hero-heading-accent" : "text-white"}`}
                  >
                    {Array.from(line.text).map((letter, letterIndex) => (
                      <motion.span
                        key={`${lineIndex}-${letterIndex}`}
                        initial={prefersReducedMotion ? false : { opacity: 1, y: "28%", rotateX: -16, filter: "blur(1.5px)" }}
                        animate={{ opacity: 1, y: "0%", rotateX: 0, filter: "blur(0px)" }}
                        transition={{
                          duration: prefersReducedMotion ? 0 : 0.48,
                          delay: prefersReducedMotion ? 0 : 0.16 + lineIndex * 0.2 + letterIndex * 0.028,
                          ease: "easeOut",
                        }}
                        className="inline-block"
                      >
                        {letter === " " ? "\u00a0" : letter}
                      </motion.span>
                    ))}
                  </span>
                ))}
              </span>
            </h1>

            <motion.p
              initial={prefersReducedMotion ? false : { opacity: 1, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.6, delay: prefersReducedMotion ? 0 : 0.88 }}
              className="mt-5 max-w-[590px] text-sm leading-7 text-white/65 sm:mt-7 sm:text-base sm:leading-8 lg:text-lg"
            >
              Персональные тренировки с роботизированной подачей, аналитикой и тысячами качественных повторений.
            </motion.p>

            <div className="mt-8 flex flex-wrap items-center gap-3 sm:mt-9 sm:gap-4">
              <motion.div
                initial={prefersReducedMotion ? false : { opacity: 1, y: 18, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: prefersReducedMotion ? 0 : 0.6, delay: prefersReducedMotion ? 0 : 1.65 }}
              >
                <Link
                  href="/booking"
                  className="group inline-flex min-h-14 items-center justify-center gap-4 rounded-full bg-[#8b5cf6] px-6 text-sm font-bold text-white shadow-[0_12px_42px_rgba(115,72,225,.28)] transition duration-300 hover:-translate-y-0.5 hover:bg-[#9d78ff] hover:shadow-[0_16px_50px_rgba(115,72,225,.42)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#b99dff] sm:px-7"
                >
                  Записаться
                  <ArrowUpRight size={17} className="transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </Link>
              </motion.div>

              <motion.button
                type="button"
                onClick={() => setHowItWorksOpen(true)}
                initial={prefersReducedMotion ? false : { opacity: 0, y: 18, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: prefersReducedMotion ? 0 : 0.6, delay: prefersReducedMotion ? 0 : 1.78 }}
                className="group inline-flex min-h-14 items-center justify-center gap-3 rounded-full border border-white/15 bg-white/[0.045] px-6 text-sm font-semibold text-white/80 backdrop-blur-xl transition duration-300 hover:border-white/30 hover:bg-white/[0.09] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#b99dff] sm:px-7"
              >
                Узнать больше
                <ArrowDown size={15} className="transition-transform duration-300 group-hover:translate-y-0.5" />
              </motion.button>
            </div>

            <div className="mt-8 grid max-w-[560px] grid-cols-3 gap-2 sm:mt-10 sm:gap-3">
              {stats.map((stat, index) => (
                <motion.div
                  key={stat.label}
                initial={prefersReducedMotion ? false : { opacity: 1, scale: 0.72, rotate: index === 1 ? 4 : -4, y: 18 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0, y: 0 }}
                  transition={{
                    type: "spring",
                    stiffness: 250,
                    damping: 18,
                    delay: prefersReducedMotion ? 0 : 1.08 + index * 0.14,
                  }}
                  whileHover={prefersReducedMotion ? undefined : { y: -4, scale: 1.025 }}
                  className="hero-stat-card relative overflow-hidden rounded-2xl border border-white/[0.09] bg-white/[0.045] px-3 py-4 text-center backdrop-blur-xl sm:rounded-[22px] sm:px-5 sm:py-5"
                >
                  <div className="relative z-10 text-xl font-black tracking-[-0.055em] text-white sm:text-2xl lg:text-3xl">
                    {stat.end ? <><Counter end={stat.end} />+</> : stat.value}
                  </div>
                  <div className="relative z-10 mt-1 text-[10px] font-medium text-white/48 sm:mt-2 sm:text-xs">
                    {stat.label}
                  </div>
                </motion.div>
              ))}
            </div>
          </div>

          <div className="hero-visual relative mx-auto flex aspect-square w-full max-w-[34rem] items-center justify-center lg:max-w-[42rem]">
            <div className="hero-visual-aura absolute inset-[13%] rounded-full" aria-hidden="true" />
            <div className="hero-orbit hero-orbit--outer absolute inset-[3%] rounded-full" aria-hidden="true" />
            <div className="hero-orbit hero-orbit--inner orbit-spin absolute inset-[11%] rounded-full" aria-hidden="true">
              <div className="orbit-core absolute inset-0 rounded-full" />
              <div className="orbit-trail absolute inset-0 rounded-full" />
            </div>
            <div className="hero-orbit-cross absolute inset-[20%] rounded-full" aria-hidden="true" />

            <motion.div style={{ y: prefersReducedMotion ? 0 : robotParallaxY }} className="relative z-10 w-[88%]">
              <motion.div
                style={{
                  x: prefersReducedMotion ? 0 : robotX,
                  y: prefersReducedMotion ? 0 : robotYFromPointer,
                  rotateY: prefersReducedMotion ? 0 : robotRotation,
                }}
              >
                <motion.div
                  initial={prefersReducedMotion ? false : { opacity: 1, y: 36, scale: 0.94, filter: "blur(3px)" }}
                  animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
                  transition={{ duration: prefersReducedMotion ? 0 : 0.95, delay: prefersReducedMotion ? 0 : 0.28, ease: "easeOut" }}
                  className="hero-robot-float"
                >
                  <Image
                    src="/bot.png"
                    alt=""
                    width={720}
                    height={732}
                    priority
                    sizes="(min-width: 1280px) 40vw, (min-width: 1024px) 46vw, 82vw"
                    className="relative z-10 h-auto w-full drop-shadow-[0_24px_70px_rgba(43,111,255,.24)]"
                  />
                </motion.div>
              </motion.div>
            </motion.div>

            <div className="hero-visual-caption absolute bottom-[8%] left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/10 bg-[#0b0c16]/75 px-4 py-2 text-[9px] font-semibold uppercase tracking-[0.22em] text-white/55 backdrop-blur-xl sm:text-[10px]">
              Робот-тренажёр PongLab
            </div>
          </div>
        </div>

        <div className="pointer-events-none absolute bottom-0 left-1/2 h-px w-[min(92%,1200px)] -translate-x-1/2 bg-gradient-to-r from-transparent via-white/15 to-transparent" />
      </section>

      <HowItWorksModal open={howItWorksOpen} onClose={() => setHowItWorksOpen(false)} />
    </>
  );
}
