"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";

export default function CTA() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section className="studio-section studio-cta">
      <div className="studio-container">
        <motion.div
          className="studio-cta__panel"
          initial={prefersReducedMotion ? false : { opacity: 0, y: 24, scale: 0.99 }}
          whileInView={{ opacity: 1, y: 0, scale: 1 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.72, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="studio-cta__texture" aria-hidden="true" />
          <div className="studio-cta__light" aria-hidden="true" />
          <div className="studio-cta__content">
            <div className="studio-eyebrow">
              <span className="studio-eyebrow__index">04</span>
              Следующий шаг
            </div>
            <h2>Забронируйте время</h2>
            <p>Выберите свободный слот в календаре и подтвердите тренировку.</p>
          </div>
          <Link href="/booking" className="studio-button studio-button--primary studio-cta__button">
            <span>Записаться</span>
            <ArrowUpRight size={18} strokeWidth={1.8} aria-hidden="true" />
          </Link>
          <span className="studio-cta__edge" aria-hidden="true" />
        </motion.div>
      </div>
    </section>
  );
}
