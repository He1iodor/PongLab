"use client";

import { motion, useReducedMotion } from "framer-motion";
import StrokeReveal from "@/components/StrokeReveal";

export default function AnalyticsPreview() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section id="analytics" className="relative overflow-hidden px-5 py-20 sm:px-8 sm:py-28 xl:px-12">
      <div className="section-glow section-glow--blue absolute -right-40 top-[15%] h-[34rem] w-[34rem] rounded-full" aria-hidden="true" />
      <div className="relative mx-auto grid max-w-[1280px] items-center gap-12 lg:grid-cols-[0.86fr_1.14fr] lg:gap-16">
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 1, x: -24 }}
          whileInView={{ opacity: 1, x: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.65, ease: "easeOut" }}
          className="relative z-10"
        >
          <div className="section-eyebrow">
            <span className="h-1.5 w-1.5 rounded-full bg-[#f0df87]" />
            После тренировки
          </div>
          <h2 className="mt-6 text-balance text-3xl font-bold tracking-[-0.055em] text-white sm:text-5xl lg:text-6xl">
            <span className="sr-only">Личная статистика</span>
            <StrokeReveal text="Личная статистика" className="stroke-reveal--block" />
          </h2>
          <p className="mt-5 max-w-[460px] text-sm leading-7 text-white/55 sm:text-lg sm:leading-8">
            Анализируйте статистику и результаты каждой тренировки.
          </p>
        </motion.div>

        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 1, y: 30, scale: 0.97 }}
          whileInView={{ opacity: 1, y: 0, scale: 1 }}
          viewport={{ once: true, amount: 0.28 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.75, delay: prefersReducedMotion ? 0 : 0.12, ease: "easeOut" }}
          className="analytics-panel relative overflow-hidden rounded-[30px] border border-white/10 bg-[#181812]/85 p-4 shadow-[0_30px_100px_rgba(0,0,0,.24)] backdrop-blur-2xl sm:rounded-[36px] sm:p-7"
        >
          <div className="analytics-panel-glow absolute -right-20 -top-32 h-80 w-80 rounded-full" aria-hidden="true" />
          <div className="relative z-10 flex items-center justify-between border-b border-white/[0.08] pb-4 sm:pb-5">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/38">PongLab</div>
              <div className="mt-1 text-sm font-medium text-white/80 sm:text-base">Личная статистика</div>
            </div>
            <span className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[10px] font-medium text-white/45 sm:text-xs">
              После тренировки
            </span>
          </div>

          <div className="analytics-graph relative mt-5 overflow-hidden rounded-[22px] border border-white/[0.06] bg-[#0b0b08]/75 p-3 sm:mt-7 sm:p-5">
            <svg viewBox="0 0 760 300" className="relative z-10 h-auto w-full" role="img" aria-label="Декоративная иллюстрация анализа тренировки">
              <defs>
                <linearGradient id="ponglab-line" x1="0" x2="1" y1="0" y2="0">
                  <stop offset="0%" stopColor="#d7c268" />
                  <stop offset="52%" stopColor="#f0df87" />
                  <stop offset="100%" stopColor="#a78f43" />
                </linearGradient>
                <linearGradient id="ponglab-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#d7c268" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#d7c268" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d="M0 238 C55 226 66 182 117 194 S194 239 242 174 S322 207 365 146 S440 180 494 115 S574 141 620 96 S698 90 760 42 L760 300 L0 300 Z" fill="url(#ponglab-fill)" />
              <motion.path
                d="M0 238 C55 226 66 182 117 194 S194 239 242 174 S322 207 365 146 S440 180 494 115 S574 141 620 96 S698 90 760 42"
                fill="none"
                stroke="url(#ponglab-line)"
                strokeLinecap="round"
                strokeWidth="4"
                initial={prefersReducedMotion ? false : { pathLength: 0, opacity: 0.45 }}
                whileInView={{ pathLength: 1, opacity: 1 }}
                viewport={{ once: true, amount: 0.65 }}
                transition={{ duration: prefersReducedMotion ? 0 : 1.7, delay: prefersReducedMotion ? 0 : 0.25, ease: "easeOut" }}
              />
              <motion.circle
                cx="620"
                cy="96"
                r="8"
                fill="#fff0aa"
                initial={prefersReducedMotion ? false : { scale: 0.7, opacity: 0.7 }}
                whileInView={{ scale: 1, opacity: 1 }}
                viewport={{ once: true, amount: 0.65 }}
                transition={{ duration: prefersReducedMotion ? 0 : 0.45, delay: prefersReducedMotion ? 0 : 1.05, type: "spring", stiffness: 260, damping: 17 }}
                style={{ transformBox: "fill-box", transformOrigin: "center" }}
              />
              <circle cx="620" cy="96" r="17" fill="#f0df87" fillOpacity="0.13" />
            </svg>
          </div>

          <div className="relative z-10 mt-4 flex flex-wrap items-center justify-between gap-3 px-1 text-[10px] font-medium text-white/38 sm:mt-5 sm:px-2 sm:text-xs">
            <span>Техника</span>
            <span>Скорость реакции</span>
            <span>Качество выполнения</span>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
