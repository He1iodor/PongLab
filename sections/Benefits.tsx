"use client";

import { Calendar, BarChart3, Target } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import StrokeReveal from "@/components/StrokeReveal";

const groups = [
  {
    number: "01",
    title: "Запись и доступ",
    icon: Calendar,
    features: ["Онлайн-бронирование", "Автоматический доступ"],
  },
  {
    number: "02",
    title: "Тренировка с роботом",
    icon: Target,
    features: ["Умный робот для тренировок", "Индивидуальные режимы подачи", "Автоматический сбор мячей"],
  },
  {
    number: "03",
    title: "Игра и прогресс",
    icon: BarChart3,
    features: ["Парная игра и спарринги", "Турниры выходного дня", "Личная статистика", "Поддержка тренера"],
  },
];

export default function Benefits() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section id="features" className="relative overflow-hidden px-5 py-20 sm:px-8 sm:py-28 xl:px-12">
      <div className="benefits-backdrop absolute inset-0" aria-hidden="true" />
      <div className="relative z-10 mx-auto max-w-[1280px]">
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 1, y: 22 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.62, ease: "easeOut" }}
          className="mb-10 flex flex-col gap-5 sm:mb-14 sm:flex-row sm:items-end sm:justify-between"
        >
          <div className="max-w-[740px]">
            <div className="section-eyebrow">
              <span className="h-1.5 w-1.5 rounded-full bg-[#f0df87]" />
              Возможности PongLab
            </div>
            <h2 className="mt-6 text-balance text-3xl font-bold tracking-[-0.055em] text-white sm:text-5xl lg:text-6xl">
            <span className="sr-only">Всё для тренировки — в одном ритме</span>
            <StrokeReveal text="Всё для тренировки — в одном ритме" className="stroke-reveal--block" />
          </h2>
          </div>
          <p className="max-w-[320px] text-sm leading-7 text-white/48 sm:pb-1">
            Подберите тариф под свои цели и уровень подготовки.
          </p>
        </motion.div>

        <div className="grid gap-4 lg:grid-cols-3 lg:gap-5">
          {groups.map((group, index) => {
            const Icon = group.icon;

            return (
              <motion.article
                key={group.number}
                initial={prefersReducedMotion ? false : { opacity: 1, y: 30 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.25 }}
                transition={{
                  duration: prefersReducedMotion ? 0 : 0.62,
                  delay: prefersReducedMotion ? 0 : index * 0.1,
                  ease: "easeOut",
                }}
                whileHover={prefersReducedMotion ? undefined : { y: -6 }}
                className="feature-group-card group relative min-h-[310px] overflow-hidden rounded-[26px] border border-white/[0.09] bg-[#191a16]/80 p-6 backdrop-blur-xl sm:p-8"
              >
                <div className="feature-group-glow absolute -right-20 -top-20 h-64 w-64 rounded-full opacity-0 blur-[85px] transition-opacity duration-500 group-hover:opacity-100" aria-hidden="true" />
                <div className="relative z-10 flex items-center justify-between">
                  <span className="text-[11px] font-bold tracking-[0.2em] text-white/38">{group.number}</span>
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.045] text-[#f0df87] transition-colors duration-300 group-hover:border-[#d7c268]/35 group-hover:bg-[#d7c268]/15">
                    <Icon size={20} strokeWidth={1.6} />
                  </span>
                </div>
                <h3 className="relative z-10 mt-8 text-xl font-semibold tracking-[-0.035em] text-white sm:text-2xl">{group.title}</h3>
                <ul className="relative z-10 mt-6 space-y-3">
                  {group.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-3 text-sm leading-6 text-white/62">
                      <span className="feature-bullet mt-[0.55rem] h-1.5 w-1.5 shrink-0 rounded-full bg-[#d7c268]" aria-hidden="true" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
                <div className="feature-group-watermark absolute -bottom-12 -right-3 select-none text-[10rem] font-black leading-none tracking-[-0.11em] text-white/[0.025]" aria-hidden="true">
                  {group.number}
                </div>
              </motion.article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
