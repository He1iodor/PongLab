"use client";

import { motion, useReducedMotion } from "framer-motion";
import StrokeReveal from "@/components/StrokeReveal";
import { ArrowDownRight, BarChart3, CircleDot } from "lucide-react";

const steps = [
  {
    number: "01",
    title: "Робот подает мячи",
    text: "Автоматическая подача с регулируемой скоростью, вращением и траекторией.",
    icon: CircleDot,
  },
  {
    number: "02",
    title: "AI анализирует удары",
    text: "Система отслеживает технику, скорость реакции и качество выполнения.",
    icon: ArrowDownRight,
  },
  {
    number: "03",
    title: "Получай рекомендации",
    text: "После тренировки получаешь персональную аналитику и план улучшений.",
    icon: BarChart3,
  },
];

export default function HowItWorks() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section id="how-it-works" className="relative overflow-hidden px-5 py-24 sm:px-8 sm:py-32 xl:px-12">
      <div className="section-glow section-glow--violet absolute left-1/2 top-[35%] h-[34rem] w-[55rem] -translate-x-1/2 rounded-full" aria-hidden="true" />
      <div className="section-line absolute left-1/2 top-0 h-20 w-px -translate-x-1/2" aria-hidden="true" />

      <div className="relative z-10 mx-auto max-w-[1280px]">
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 1, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.65, ease: "easeOut" }}
          className="mx-auto max-w-[820px] text-center"
        >
          <div className="section-eyebrow">
            <span className="h-1.5 w-1.5 rounded-full bg-[#f0df87]" />
            Как это работает
          </div>

          <h2 className="mt-6 text-balance text-3xl font-bold tracking-[-0.055em] text-white sm:text-5xl lg:text-6xl">
            <span className="sr-only">Тренировка нового поколения</span>
            <StrokeReveal text="Тренировка нового поколения" className="stroke-reveal--block" />
          </h2>
          <p className="mx-auto mt-5 max-w-[680px] text-pretty text-sm leading-7 text-white/55 sm:mt-6 sm:text-lg sm:leading-8">
            Робот, аналитика и искусственный интеллект работают вместе, чтобы ускорить твой прогресс.
          </p>
        </motion.div>

        <div className="relative mt-14 grid gap-4 md:mt-20 md:grid-cols-3 md:gap-5">
          <div className="how-it-works-connector absolute left-[16%] right-[16%] top-[2.4rem] hidden h-px md:block" aria-hidden="true" />

          {steps.map((step, index) => {
            const Icon = step.icon;

            return (
              <motion.article
                key={step.number}
                initial={prefersReducedMotion ? false : { opacity: 1, y: 38, rotateX: -5 }}
                whileInView={{ opacity: 1, y: 0, rotateX: 0 }}
                viewport={{ once: true, amount: 0.25 }}
                transition={{
                  duration: prefersReducedMotion ? 0 : 0.68,
                  delay: prefersReducedMotion ? 0 : index * 0.12,
                  ease: "easeOut",
                }}
                whileHover={prefersReducedMotion ? undefined : { y: -7, transition: { duration: 0.25 } }}
                className="how-step-card group relative min-h-[280px] overflow-hidden rounded-[26px] border border-white/[0.09] bg-[#191a16]/80 p-6 backdrop-blur-xl sm:p-8"
              >
                <div className="how-step-card-shine pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-500 group-hover:opacity-100" aria-hidden="true" />
                <div className="relative z-10 flex items-start justify-between">
                  <span className="text-[11px] font-bold tracking-[0.2em] text-[#f0df87]">{step.number}</span>
                  <span className="how-step-icon flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.045] text-white/75 transition duration-300 group-hover:border-[#d7c268]/35 group-hover:bg-[#d7c268]/15 group-hover:text-white">
                    <Icon size={19} strokeWidth={1.7} />
                  </span>
                </div>

                <div className="relative z-10 mt-12 sm:mt-16">
                  <h3 className="text-xl font-semibold tracking-[-0.035em] text-white sm:text-2xl">{step.title}</h3>
                  <p className="mt-3 max-w-[350px] text-sm leading-7 text-white/52">{step.text}</p>
                </div>

                <div className="how-step-card-number absolute -bottom-12 -right-2 select-none text-[10rem] font-black leading-none tracking-[-0.1em] text-white/[0.025]" aria-hidden="true">
                  {step.number}
                </div>
              </motion.article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
