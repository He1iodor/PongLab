"use client";

import Link from "next/link";
import AnimatedButtonContent from "@/components/AnimatedButtonContent";
import { motion, useReducedMotion } from "framer-motion";
import StrokeReveal from "@/components/StrokeReveal";

export default function CTA() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section className="relative overflow-hidden px-5 pb-12 pt-16 sm:px-8 sm:pb-16 sm:pt-20 xl:px-12">
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 1, y: 28, scale: 0.985 }}
        whileInView={{ opacity: 1, y: 0, scale: 1 }}
        viewport={{ once: true, amount: 0.28 }}
        transition={{ duration: prefersReducedMotion ? 0 : 0.7, ease: "easeOut" }}
        className="cta-card relative mx-auto max-w-[1280px] overflow-hidden rounded-[30px] border border-white/10 px-6 py-10 sm:rounded-[40px] sm:px-12 sm:py-14 lg:px-16 lg:py-[4.5rem]"
      >
        <div className="cta-orb cta-orb--one pointer-events-none absolute -right-20 -top-40 h-[28rem] w-[28rem] rounded-full" aria-hidden="true" />
        <div className="cta-orb cta-orb--two pointer-events-none absolute -bottom-56 left-[28%] h-[26rem] w-[26rem] rounded-full" aria-hidden="true" />

        <div className="relative z-10 flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-[740px]">
            <div className="section-eyebrow">
              <span className="h-1.5 w-1.5 rounded-full bg-[#f0df87]" />
              Следующий шаг
            </div>
            <h2 className="mt-6 text-balance text-3xl font-bold tracking-[-0.055em] text-white sm:text-5xl lg:text-6xl">
            <span className="sr-only">Забронируйте время</span>
            <StrokeReveal text="Забронируйте время" className="stroke-reveal--block" />
          </h2>
            <p className="mt-5 max-w-[540px] text-sm leading-7 text-white/58 sm:text-lg sm:leading-8">
              Выберите свободный слот в календаре и подтвердите тренировку.
            </p>
          </div>

          <Link href="/booking" className="ponglab-button inline-flex min-h-14 shrink-0 items-center justify-center text-sm font-bold">
            <AnimatedButtonContent>Записаться</AnimatedButtonContent>
          </Link>
        </div>
      </motion.div>
    </section>
  );
}
