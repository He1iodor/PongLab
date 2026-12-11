"use client";

import Image from "next/image";
import Link from "next/link";
import Counter from "@/components/Counter";
import FloatingParticles from "@/components/FloatingParticles";
import HowItWorksModal from "@/components/HowItWorksModal";
import { useState, useEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";

const headingLines = [
  { text: "Тренируйся", accent: false },
  { text: "умнее.", accent: false },
  { text: "Играй сильнее.", accent: true },
];

export default function Hero() {
  const mouse = useRef({ x: 0, y: 0 });
  const [howItWorksOpen, setHowItWorksOpen] = useState(false);
  const glowRef = useRef<HTMLDivElement | null>(null);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    let x = 0;
    let y = 0;
    let animationFrame = 0;

    const animate = () => {
      x += (mouse.current.x - x) * 0.12;
      y += (mouse.current.y - y) * 0.12;

      if (glowRef.current) {
        glowRef.current.style.transform =
          `translate3d(${x - 150}px, ${y - 150}px, 0)`;
      }

      animationFrame = requestAnimationFrame(animate);
    };

    animationFrame = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(animationFrame);
  }, []);

  const reveal = (delay: number) => ({
    initial: prefersReducedMotion
      ? false
      : {
          opacity: 0,
          y: 18,
          filter: "blur(4px)",
        },
    animate: {
      opacity: 1,
      y: 0,
      filter: "blur(0px)",
    },
    transition: {
      duration: prefersReducedMotion ? 0 : 0.65,
      delay: prefersReducedMotion ? 0 : delay,
      ease: "easeOut" as const,
    },
  });

  return (
    <>
      <section
        onMouseMove={(e) => {
          mouse.current.x = e.clientX;
          mouse.current.y = e.clientY;
        }}
        className="
          relative flex min-h-[100svh] w-full
          items-center justify-center
          overflow-hidden
          bg-[#090B18] text-white
          px-0
          pt-[clamp(5.5rem,11vh,8rem)]
          pb-[clamp(1.25rem,4vh,3rem)]
        "
      >
        {/* BACKGROUND PARTICLES */}
        <div className="pointer-events-none absolute inset-0">
          <FloatingParticles />
        </div>

        {/* MOUSE GLOW */}
        <div
          ref={glowRef}
          className="
            pointer-events-none absolute z-20
            h-[320px] w-[320px]
            rounded-full
            bg-[#8F5BFF]
            opacity-25 blur-[120px]
          "
        />

        {/* CONTENT */}
        <div className="relative z-30 mx-auto w-full max-w-[1400px] px-4 sm:px-6">
          <div
            className="
              grid grid-cols-1
              items-center
              gap-[clamp(1rem,3vh,2.5rem)]
              lg:grid-cols-2
              lg:gap-8
            "
          >
            {/* LEFT */}
            <div className="mx-auto w-full max-w-[700px] lg:mx-0">
              {/* MOVING LETTERS — EFFECT 11 */}
              <h1
                aria-label="Тренируйся умнее. Играй сильнее."
                className="
                  moving-letters-heading
                  mt-2 sm:mt-4 lg:mt-6
                  text-[clamp(2.25rem,5.8vw,6rem)]
                  font-black
                  leading-[0.98]
                  tracking-[-0.035em]
                "
              >
                {headingLines.map((line, lineIndex) => (
                  <span
                    key={line.text}
                    className={`moving-letters-row ${
                      line.accent ? "text-[#8F5BFF]" : ""
                    }`}
                    aria-hidden="true"
                  >
                    <span
                      className="moving-letters-line"
                      style={{
                        animationDelay: prefersReducedMotion
                          ? "0s"
                          : `${0.05 + lineIndex * 0.58}s`,
                      }}
                    />

                    {Array.from(line.text).map((letter, letterIndex) => (
                      <span
                        key={`${lineIndex}-${letterIndex}`}
                        className="moving-letters-letter"
                        style={{
                          animationDelay: prefersReducedMotion
                            ? "0s"
                            : `${0.28 + lineIndex * 0.58 + letterIndex * 0.03}s`,
                        }}
                      >
                        {letter === " " ? "\u00A0" : letter}
                      </span>
                    ))}
                  </span>
                ))}
              </h1>

              {/* DESCRIPTION */}
              <motion.p
                {...reveal(2.35)}
                className="
                  mt-[clamp(0.75rem,2vh,1.5rem)]
                  max-w-[620px]
                  text-[clamp(0.875rem,1.3vw,1.125rem)]
                  leading-relaxed
                  text-white/70
                "
              >
                Персональные тренировки с роботизированной подачей,
                аналитикой и тысячами качественных повторений.
              </motion.p>

              {/* BUTTONS — ABOVE STATS, APPEAR LAST */}
              <motion.div
                initial={
                  prefersReducedMotion
                    ? false
                    : {
                        opacity: 0,
                        y: 35,
                        scale: 0.92,
                      }
                }
                animate={{
                  opacity: 1,
                  y: 0,
                  scale: 1,
                }}
                transition={{
                  duration: prefersReducedMotion ? 0 : 0.8,
                  delay: prefersReducedMotion ? 0 : 3.65,
                  ease: [0.22, 1, 0.36, 1],
                }}
                className="
                  mt-[clamp(1.25rem,3vh,2rem)]
                  flex flex-wrap items-center
                  gap-6 sm:gap-12
                "
              >
                <Link
                  href="/booking"
                  className="
                    inline-flex
                    items-center
                    justify-center
                    rounded-2xl
                    px-6 py-3 sm:px-8 sm:py-4
                    text-sm sm:text-base
                    font-semibold
                    bg-[#6B30CE]
                    hover:scale-105
                    transition
                  "
                >
                  Записаться
                </Link>

                <button
                  type="button"
                  onClick={() => setHowItWorksOpen(true)}
                  className="
                    rounded-2xl
                    border border-white/10
                    bg-white/5
                    px-6 py-3 sm:px-8 sm:py-4
                    text-sm sm:text-base
                    backdrop-blur-xl
                    hover:bg-white/10
                    transition
                  "
                >
                  Узнать больше
                </button>
              </motion.div>

              {/* STATS */}
              <div
                className="
                  mt-[clamp(1rem,2.5vh,1.5rem)]
                  grid grid-cols-3
                  gap-2 sm:gap-4 lg:gap-5
                "
              >
                {/* STAT 1 */}
                <div
                  className="stats-jack relative min-w-0 rounded-2xl p-[1px] group"
                  style={{
                    animationDelay: prefersReducedMotion ? "0s" : "2.75s",
                  }}
                >
                  <div
                    className="
                      absolute inset-0
                      rounded-2xl
                      bg-gradient-to-r
                      from-[#8F5BFF]/0
                      via-[#8F5BFF]
                      to-[#6B30CE]/0
                      opacity-0
                      group-hover:opacity-100
                      blur-md
                      transition duration-500
                    "
                  />

                  <div
                    className="
                      relative h-full
                      rounded-2xl
                      border border-white/10
                      bg-white/5
                      p-2 sm:p-4
                      text-center
                    "
                  >
                    <div className="text-xl sm:text-2xl md:text-3xl font-black">
                      <Counter end={1000} />+
                    </div>

                    <div className="mt-1 sm:mt-2 text-[10px] sm:text-sm text-white/60">
                      тренировок
                    </div>
                  </div>
                </div>

                {/* STAT 2 */}
                <div
                  className="stats-jack relative min-w-0 rounded-2xl p-[1px] group"
                  style={{
                    animationDelay: prefersReducedMotion ? "0s" : "2.95s",
                  }}
                >
                  <div
                    className="
                      absolute inset-0
                      rounded-2xl
                      bg-gradient-to-r
                      from-[#8F5BFF]/0
                      via-[#8F5BFF]
                      to-[#6B30CE]/0
                      opacity-0
                      group-hover:opacity-100
                      blur-md
                      transition duration-500
                    "
                  />

                  <div
                    className="
                      relative h-full
                      rounded-2xl
                      border border-white/10
                      bg-white/5
                      p-2 sm:p-4
                      text-center
                    "
                  >
                    <div className="text-xl sm:text-2xl md:text-3xl font-black">
                      <Counter end={1500} />+
                    </div>

                    <div className="mt-1 sm:mt-2 text-[10px] sm:text-sm text-white/60">
                      ударов
                    </div>
                  </div>
                </div>

                {/* STAT 3 */}
                <div
                  className="stats-jack relative min-w-0 rounded-2xl p-[1px] group"
                  style={{
                    animationDelay: prefersReducedMotion ? "0s" : "3.15s",
                  }}
                >
                  <div
                    className="
                      absolute inset-0
                      rounded-2xl
                      bg-gradient-to-r
                      from-[#8F5BFF]/0
                      via-[#8F5BFF]
                      to-[#6B30CE]/0
                      opacity-0
                      group-hover:opacity-100
                      blur-md
                      transition duration-500
                    "
                  />

                  <div
                    className="
                      relative h-full
                      rounded-2xl
                      border border-white/10
                      bg-white/5
                      p-2 sm:p-4
                      text-center
                    "
                  >
                    <div className="text-xl sm:text-2xl md:text-3xl font-black">
                      24/7
                    </div>

                    <div className="mt-1 sm:mt-2 text-[10px] sm:text-sm text-white/60">
                      доступ
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* RIGHT — ROBOT */}
            <motion.div
              initial={
                prefersReducedMotion
                  ? false
                  : {
                      opacity: 0,
                      y: 50,
                      scale: 0.92,
                      filter: "blur(12px)",
                    }
              }
              animate={{
                opacity: 1,
                y: 0,
                scale: 1,
                filter: "blur(0px)",
              }}
              transition={{
                duration: prefersReducedMotion ? 0 : 1.1,
                delay: prefersReducedMotion ? 0 : 0.5,
                ease: "easeOut",
              }}
              className="
                hidden w-full
                items-center justify-center
                lg:flex lg:justify-end
              "
            >
              <div
                className="
                  relative
                  flex w-full
                  items-center justify-center
                  lg:ml-8
                  lg:mt-4
                "
              >
                {/* ORBIT */}
                <div
                  className="
                    orbit-spin
                    absolute
                    h-[clamp(190px,42vw,560px)]
                    w-[clamp(190px,42vw,560px)]
                    rounded-full
                  "
                >
                  <div className="orbit-core absolute inset-0 rounded-full" />
                </div>

                {/* ROBOT GLOW */}
                <div
                  className="
                    absolute
                    h-[clamp(180px,38vw,500px)]
                    w-[clamp(180px,38vw,500px)]
                    rounded-full
                    bg-[radial-gradient(circle,rgba(143,91,255,0.15),transparent_65%)]
                    blur-2xl
                  "
                />

                {/* ANIMATED ROBOT */}
                <motion.div
                  animate={
                    prefersReducedMotion
                      ? undefined
                      : { y: [0, -10, 0] }
                  }
                  transition={{
                    duration: 5,
                    repeat: Infinity,
                    ease: "easeInOut",
                  }}
                  className="
                    relative z-10
                    flex items-center justify-center
                  "
                >
                  <Image
                    src="/bot.png"
                    alt="Robot Training"
                    width={520}
                    height={520}
                    priority
                    className="
                      relative
                      h-auto
                      w-auto
                      max-w-full
                      max-h-[min(70svh,600px)]
                      drop-shadow-[0_0_120px_rgba(107,48,206,.6)]
                    "
                  />
                </motion.div>
              </div>
            </motion.div>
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
